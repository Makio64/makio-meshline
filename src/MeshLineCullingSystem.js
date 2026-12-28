import {
	abs,
	atomicAdd,
	atomicStore,
	bool,
	dot,
	Fn,
	If,
	instanceIndex,
	Loop,
	min,
	storage,
	uint,
	uniformArray,
} from 'three/tsl'
import {
	Frustum,
	IndirectStorageBufferAttribute,
	Matrix4,
	NormalBlending,
	ReadbackBuffer,
	StorageBufferAttribute,
	Vector4,
} from 'three/webgpu'

const DEFAULT_CHUNK_SIZE = 128
const DEFAULT_MAX_CHUNKS = 65_536
const DEFAULT_MAX_INDICES = 16_777_216
const DEFAULT_MIN_CHUNKS = 128
const DEFAULT_MIN_INDICES = 1_000_000
const INDIRECT_WORDS = 5
const UINT32_MAX = 0xffffffff
// Large chunks are compacted by one workgroup each: adjacent lanes copy
// adjacent indices, so reads and writes coalesce. Small chunks copy inside the
// cull thread instead, because launching a workgroup for every mostly-culled
// small chunk costs more than the short serial copy it replaces. On a
// 400K-point path (Apple GPU), 384-index chunks compacted as fast or up to ~2x
// faster cooperatively, while 96-index chunks ran 3-5x slower that way;
// discrete GPUs penalise the uncoalesced serial copy more.
const COPY_WORKGROUP_SIZE = 64
const CULL_WORKGROUP_SIZE = 64
const COOPERATIVE_COPY_MIN_INDICES = 256
const UNIFORM_BYTE_LENGTH = 112
const BUFFER_USAGE_COPY_DST = 0x0008
const BUFFER_USAGE_UNIFORM = 0x0040
const BUFFER_USAGE_STORAGE = 0x0080
const SHADER_STAGE_COMPUTE = 0x0004
const ATTR_TYPE_INDEX = 2
const ATTR_TYPE_STORAGE = 3
const ATTR_TYPE_INDIRECT = 4

const CULL_WGSL = /* wgsl */`
struct CullUniforms {
	counts: vec4<u32>,
	planes: array<vec4<f32>, 6>,
}

@group(0) @binding(0) var<uniform> u: CullUniforms;
@group(0) @binding(1) var<storage, read_write> indirect: array<atomic<u32>>;
@group(0) @binding(2) var<storage, read> bounds: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> chunks: array<vec4<u32>>;
@group(0) @binding(4) var<storage, read_write> visibility: array<u32>;
@group(0) @binding(5) var<storage, read> sourceIndices: array<u32>;
@group(0) @binding(6) var<storage, read_write> outputIndices: array<u32>;
@group(0) @binding(7) var<storage, read_write> offsets: array<u32>;

fn isChunkVisible(idx: u32) -> bool {
	let b = idx << 1u;
	let center = bounds[b];
	let extent = bounds[b + 1u];
	for (var p = 0u; p < 6u; p = p + 1u) {
		let plane = u.planes[p];
		if (!(dot(plane, center) + dot(abs(plane.xyz), extent.xyz) + extent.w >= 0.0)) {
			return false;
		}
	}
	return true;
}

var<workgroup> wgCounts: array<u32, ${CULL_WORKGROUP_SIZE}>;
var<workgroup> wgBase: u32;

@compute @workgroup_size(1)
fn reset() {
	atomicStore(&indirect[0], 0u);
	atomicStore(&indirect[1], u.counts.z);
	atomicStore(&indirect[2], 0u);
	atomicStore(&indirect[3], 0u);
	atomicStore(&indirect[4], 0u);
}

@compute @workgroup_size(${CULL_WORKGROUP_SIZE})
fn cull_inline(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
	let idx = gid.x;
	let lane = lid.x;
	let inBounds = idx < u.counts.x;
	var visible = false;
	var count = 0u;
	var srcStart = 0u;
	if (inBounds) {
		visible = isChunkVisible(idx);
		visibility[idx] = select(0u, 1u, visible);
		if (visible) {
			let chunk = chunks[idx];
			srcStart = chunk.x;
			count = min(chunk.y, u.counts.y - srcStart);
		}
	}
	wgCounts[lane] = count;
	workgroupBarrier();
	for (var offset = 1u; offset < ${CULL_WORKGROUP_SIZE}u; offset = offset << 1u) {
		var addVal = 0u;
		if (lane >= offset) {
			addVal = wgCounts[lane - offset];
		}
		workgroupBarrier();
		wgCounts[lane] = wgCounts[lane] + addVal;
		workgroupBarrier();
	}
	let inclusive = wgCounts[lane];
	let localOffset = inclusive - count;
	if (lane == ${CULL_WORKGROUP_SIZE - 1}u) {
		if (inclusive > 0u) {
			wgBase = atomicAdd(&indirect[0], inclusive);
		} else {
			wgBase = 0u;
		}
	}
	workgroupBarrier();
	if (visible) {
		let outStart = wgBase + localOffset;
		for (var i = 0u; i < count; i = i + 1u) {
			outputIndices[outStart + i] = sourceIndices[srcStart + i];
		}
	}
}

@compute @workgroup_size(${CULL_WORKGROUP_SIZE})
fn cull_reserve(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
	let idx = gid.x;
	let lane = lid.x;
	let inBounds = idx < u.counts.x;
	var visible = false;
	var count = 0u;
	if (inBounds) {
		visible = isChunkVisible(idx);
		visibility[idx] = select(0u, 1u, visible);
		if (visible) {
			let chunk = chunks[idx];
			count = min(chunk.y, u.counts.y - chunk.x);
		}
	}
	wgCounts[lane] = count;
	workgroupBarrier();
	for (var offset = 1u; offset < ${CULL_WORKGROUP_SIZE}u; offset = offset << 1u) {
		var addVal = 0u;
		if (lane >= offset) {
			addVal = wgCounts[lane - offset];
		}
		workgroupBarrier();
		wgCounts[lane] = wgCounts[lane] + addVal;
		workgroupBarrier();
	}
	let inclusive = wgCounts[lane];
	let localOffset = inclusive - count;
	if (lane == ${CULL_WORKGROUP_SIZE - 1}u) {
		if (inclusive > 0u) {
			wgBase = atomicAdd(&indirect[0], inclusive);
		} else {
			wgBase = 0u;
		}
	}
	workgroupBarrier();
	if (inBounds) {
		offsets[idx] = select(0xffffffffu, wgBase + localOffset, visible);
	}
}

@compute @workgroup_size(${COPY_WORKGROUP_SIZE})
fn copy_coop(@builtin(global_invocation_id) gid: vec3<u32>) {
	let chunkIndex = gid.x >> 6u;
	if (chunkIndex >= u.counts.x) { return; }
	let outStart = offsets[chunkIndex];
	if (outStart == 0xffffffffu) { return; }
	let chunk = chunks[chunkIndex];
	let srcStart = chunk.x;
	let count = min(chunk.y, u.counts.y - srcStart);
	let lane = gid.x & 63u;
	for (var i = lane; i < count; i = i + ${COPY_WORKGROUP_SIZE}u) {
		outputIndices[outStart + i] = sourceIndices[srcStart + i];
	}
}
`

const cullDeviceCache = new WeakMap()
const CULL_LAYOUT_TYPES = [
	'uniform',
	'storage',
	'read-only-storage',
	'read-only-storage',
	'storage',
	'read-only-storage',
	'storage',
	'storage',
]

const ensureCullDeviceState = device => {
	let state = cullDeviceCache.get( device )
	if ( state ) return state
	const bindGroupLayout = device.createBindGroupLayout( {
		label: 'meshline-cull-bgl',
		entries: CULL_LAYOUT_TYPES.map( ( type, binding ) => ( {
			binding,
			visibility: SHADER_STAGE_COMPUTE,
			buffer: { type },
		} ) ),
	} )
	const pipelineLayout = device.createPipelineLayout( {
		label: 'meshline-cull-layout',
		bindGroupLayouts: [bindGroupLayout],
	} )
	const module = device.createShaderModule( {
		label: 'meshline-cull-shader',
		code: CULL_WGSL,
	} )
	const dummyOffsetBuffer = device.createBuffer( {
		label: 'meshline-cull-dummy-offset',
		size: 4,
		usage: BUFFER_USAGE_STORAGE,
	} )
	state = {
		bindGroupLayout,
		pipelineLayout,
		module,
		dummyOffsetBuffer,
		pipelines: null,
		promise: null,
	}
	cullDeviceCache.set( device, state )
	return state
}

const warmCullDevicePipelines = device => {
	if ( !isObject( device ) || typeof device.createShaderModule !== 'function' ) return null
	const state = ensureCullDeviceState( device )
	if ( state.pipelines ) return Promise.resolve( state.pipelines )
	if ( state.promise ) return state.promise
	if ( typeof device.createComputePipelineAsync !== 'function' ) return null
	const { pipelineLayout, module } = state
	const compile = entryPoint => device.createComputePipelineAsync( {
		label: `meshline-${entryPoint}`,
		layout: pipelineLayout,
		compute: { module, entryPoint },
	} )
	state.promise = Promise.all( [
		compile( 'reset' ),
		compile( 'cull_inline' ),
		compile( 'cull_reserve' ),
		compile( 'copy_coop' ),
	] ).then( ( [reset, cullInline, cullReserve, copyCoop] ) => {
		state.pipelines ??= { reset, cullInline, cullReserve, copyCoop }
		return state.pipelines
	} ).catch( () => {
		state.promise = null
		return null
	} )
	return state.promise
}

const getCullDevicePipelinesSync = device => {
	const state = ensureCullDeviceState( device )
	if ( state.pipelines ) return state.pipelines
	const { pipelineLayout, module } = state
	const compile = entryPoint => device.createComputePipeline( {
		label: `meshline-${entryPoint}`,
		layout: pipelineLayout,
		compute: { module, entryPoint },
	} )
	state.pipelines = {
		reset: compile( 'reset' ),
		cullInline: compile( 'cull_inline' ),
		cullReserve: compile( 'cull_reserve' ),
		copyCoop: compile( 'copy_coop' ),
	}
	return state.pipelines
}

const getCullDevicePipelinesAsync = async device => {
	const warmed = warmCullDevicePipelines( device )
	const pipelines = warmed ? await warmed : null
	return pipelines ?? getCullDevicePipelinesSync( device )
}

const systems = new WeakMap()
const attachedLines = new WeakMap()
const sceneHookLink = Symbol( 'MeshLineCullingSystem.sceneHookLink' )
const passthroughSnapshot = Object.freeze( { passthrough: true } )

const isObject = value => value !== null && ( typeof value === 'object' || typeof value === 'function' )

// Restoring the source index or disposing compute nodes never frees a storage
// or indirect buffer. Three r186 frees one only through the renderer's attribute
// map, which also keeps renderer.info.memory in step; r187+ also on
// attribute.dispose().
const releaseStorageAttribute = ( renderer, attribute ) => {
	try {
		renderer?._attributes?.delete?.( attribute )
	} catch {
		// Already released, or its device is gone.
	}
	attribute.dispose?.()
}

const finitePositiveInteger = ( value, fallback ) => {
	const number = Number( value )
	return Number.isSafeInteger( number ) && number > 0 ? number : fallback
}

const finiteNonNegativeInteger = ( value, fallback ) => {
	const number = Number( value )
	return Number.isSafeInteger( number ) && number >= 0 ? number : fallback
}

const normalizeMode = mode => String( mode ?? 'auto' ).toLowerCase() === 'webgpu' ? 'webgpu' : 'auto'
const normalizeFallback = fallback => String( fallback ?? 'draw-all' ).toLowerCase() === 'cpu' ? 'cpu' : 'draw-all'

const getIndex = geometry => typeof geometry?.getIndex === 'function' ? geometry.getIndex() : geometry?.index ?? null
const getIndirect = geometry => typeof geometry?.getIndirect === 'function' ? geometry.getIndirect() : geometry?.indirect ?? null

const setIndex = ( geometry, index ) => {
	if ( typeof geometry?.setIndex === 'function' ) geometry.setIndex( index )
	else if ( geometry ) geometry.index = index
}

const setIndirect = ( geometry, indirect, offset = 0 ) => {
	if ( typeof geometry?.setIndirect === 'function' ) geometry.setIndirect( indirect, offset )
	else if ( geometry ) {
		geometry.indirect = indirect
		geometry.indirectOffset = offset
	}
}

const unlinkOwnedHook = ( current, owned, replacement ) => {
	if ( current === owned ) return replacement
	const visited = new Set()
	let hook = current
	while ( typeof hook === 'function' && !visited.has( hook ) ) {
		visited.add( hook )
		const link = hook[sceneHookLink]
		if ( !link ) break
		if ( link.previous === owned ) {
			link.previous = replacement
			break
		}
		hook = link.previous
	}
	return current
}

const getInstanceCount = object => {
	if ( object?.geometry?.isInstancedBufferGeometry === true ) return object.geometry.instanceCount
	return object?.count === undefined ? 1 : object.count
}

const isFullDrawRange = ( geometry, indexCount ) => {
	const range = geometry?.drawRange
	if ( !range ) return true
	if ( range.start !== 0 ) return false
	return range.count === Infinity || range.count >= indexCount
}

const isOpaqueMaterial = material => {
	if ( !material || Array.isArray( material ) ) return false
	if ( material.transparent === true || Number( material.transmission ?? 0 ) > 0 ) return false
	if ( material.depthTest === false || material.depthWrite === false || material.wireframe === true ) return false
	return material.blending === undefined || material.blending === NormalBlending
}

const readBoundsEntry = entry => {
	if ( entry?.isBox3 === true || ( entry?.min && entry?.max ) ) {
		return [entry.min.x, entry.min.y, entry.min.z, entry.max.x, entry.max.y, entry.max.z]
	}
	if ( entry && typeof entry.length === 'number' && entry.length >= 6 ) {
		return [entry[0], entry[1], entry[2], entry[3], entry[4], entry[5]]
	}
	return null
}

const readPadding = ( value, target ) => {
	if ( value == null ) {
		target[0] = target[1] = target[2] = 0
		return target
	}
	if ( Number.isFinite( Number( value ) ) ) {
		const scalar = Math.max( 0, Number( value ) )
		target[0] = target[1] = target[2] = scalar
		return target
	}
	if ( value?.isVector3 === true || ( value && 'x' in value && 'y' in value && 'z' in value ) ) {
		const x = Number( value.x ), y = Number( value.y ), z = Number( value.z )
		if ( ![x, y, z].every( Number.isFinite ) ) return null
		target[0] = Math.max( 0, x )
		target[1] = Math.max( 0, y )
		target[2] = Math.max( 0, z )
		return target
	}
	if ( value && typeof value.length === 'number' && value.length >= 3 ) {
		const x = Number( value[0] ), y = Number( value[1] ), z = Number( value[2] )
		if ( ![x, y, z].every( Number.isFinite ) ) return null
		target[0] = Math.max( 0, x )
		target[1] = Math.max( 0, y )
		target[2] = Math.max( 0, z )
		return target
	}
	return null
}

const paddingEquals = ( left, right ) => !!left && !!right && left[0] === right[0] && left[1] === right[1] && left[2] === right[2]

const getExplicitBoundsEntry = ( bounds, context, chunkCount ) => {
	if ( typeof bounds === 'function' ) return readBoundsEntry( bounds( context ) )
	if ( ArrayBuffer.isView( bounds ) || ( Array.isArray( bounds ) && typeof bounds[0] === 'number' ) ) {
		if ( bounds.length < chunkCount * 6 ) return null
		const offset = context.chunkIndex * 6
		return readBoundsEntry( bounds.subarray ? bounds.subarray( offset, offset + 6 ) : bounds.slice( offset, offset + 6 ) )
	}
	if ( Array.isArray( bounds ) ) return readBoundsEntry( bounds[context.chunkIndex] )
	return null
}

const createIndexCopy = index => {
	const array = index?.array
	const count = index?.count
	if ( !array || !Number.isSafeInteger( count ) || count <= 0 || array.length < count ) return null
	if ( array instanceof Uint32Array || array instanceof Uint16Array || array instanceof Uint8Array ) {
		return new Uint32Array( array.subarray( 0, count ) )
	}
	const copy = new Uint32Array( count )
	for ( let i = 0; i < count; i++ ) {
		const value = Number( array[i] )
		if ( !Number.isInteger( value ) || value < 0 || value > UINT32_MAX ) return null
		copy[i] = value
	}
	return copy
}

const appendChunkedRange = ( chunks, start, count, maxIndices ) => {
	if ( !Number.isSafeInteger( start ) || !Number.isSafeInteger( count ) || start < 0 || count < 0 || count % 3 !== 0 ) return false
	for ( let offset = 0; offset < count; offset += maxIndices ) {
		const chunkCount = Math.min( maxIndices, count - offset )
		chunks.push( [start + offset, chunkCount] )
	}
	return true
}

const createChunkRanges = ( geometry, indexCount, chunkTriangles ) => {
	const maxIndices = chunkTriangles * 3
	const chunks = []
	const surfaceRanges = geometry?._lineRanges

	if ( Array.isArray( surfaceRanges ) && surfaceRanges.length > 0 ) {
		let covered = 0
		for ( const range of surfaceRanges ) {
			if ( !appendChunkedRange( chunks, range.indexStart, range.indexCount, maxIndices ) ) return null
			covered += range.indexCount
		}
		if ( covered === indexCount ) return chunks
		chunks.length = 0
	}

	const lines = geometry?._lines
	if ( Array.isArray( lines ) && lines.length > 0 && geometry?.isMeshLine === true ) {
		// The billboard builder records what it actually emitted per line, which
		// stays correct when a line carries optional bevel-join bridges. Fall back
		// to the plain body-quad formula for geometries built before that existed.
		const emitted = geometry?._lineIndexCounts
		let indexStart = 0
		for ( let lineIndex = 0; lineIndex < lines.length; lineIndex++ ) {
			const line = lines[lineIndex]
			const pointCount = Number( line?.length ?? 0 ) / 3
			const recorded = Array.isArray( emitted ) ? emitted[lineIndex] : undefined
			const count = Number.isSafeInteger( recorded ) ? recorded : Math.max( 0, pointCount - 1 ) * 6
			if ( !Number.isSafeInteger( count ) || !appendChunkedRange( chunks, indexStart, count, maxIndices ) ) return null
			indexStart += count
		}
		if ( indexStart === indexCount ) return chunks
		chunks.length = 0
	}

	if ( !appendChunkedRange( chunks, 0, indexCount, maxIndices ) ) return null
	return chunks
}

const hasDeformationHooks = source => !!source && !!(
	source.gpuPositionNode ||
	source.positionFn ||
	source.previousFn ||
	source.nextFn ||
	source.widthFn ||
	source.normalFn ||
	source.vertexFn
)

const hasUnboundedVertexDeformation = object => {
	const geometry = object?.geometry
	const material = object?.material
	if ( hasDeformationHooks( geometry?.options ) || hasDeformationHooks( object?._options ) ) return true
	if ( hasDeformationHooks( material?.options ) || hasDeformationHooks( material ) ) return true
	if ( material?.positionNode || material?.displacementNode || material?.displacementMap ) return true
	if ( material?.vertexNode && material.isMeshLineNodeMaterial !== true ) return true
	if ( object?.isSkinnedMesh === true || object?.isBatchedMesh === true ) return true
	return Array.isArray( geometry?.morphAttributes?.position ) && geometry.morphAttributes.position.length > 0
}

const hasBundleAncestor = object => {
	for ( let parent = object?.parent; parent; parent = parent.parent ) {
		if ( parent.isBundleGroup === true ) return true
	}
	return false
}

const getWorldPadding = ( object, hasExplicitBounds, explicitWorldPadding ) => {
	if ( hasExplicitBounds || explicitWorldPadding != null ) {
		const padding = Number( explicitWorldPadding ?? 0 )
		return Number.isFinite( padding ) && padding >= 0 ? padding : null
	}
	const geometry = object?.geometry
	if ( geometry?.isMeshLine !== true ) return 0
	const material = object?.material
	if ( geometry.options?.sizeAttenuation === false || object?._options?.sizeAttenuation === false || material?.sizeAttenuation === false ) return null
	if ( typeof geometry.getBoundingPadding !== 'function' ) return null
	const geometryPadding = Number( geometry.getBoundingPadding() )
	if ( !Number.isFinite( geometryPadding ) || geometryPadding < 0 ) return null
	if ( material?.isMeshLineNodeMaterial !== true ) return geometryPadding
	const lineWidth = Number( material.lineWidth?.value ?? material.options?.lineWidth ?? 0 )
	const miterLimit = Number( material.miterLimit ?? material.options?.miterLimit ?? 4 )
	const maxWidth = Number( geometry._maxWidthMultiplier ?? 1 )
	if (
		!Number.isFinite( lineWidth ) ||
		!Number.isFinite( miterLimit ) ||
		!Number.isFinite( maxWidth ) ||
		lineWidth < 0 || miterLimit < 0 || maxWidth < 0
	) return null
	const materialPadding = lineWidth * Math.max( 1, miterLimit ) * 0.5 * Math.max( 1, maxWidth )
	return Number.isFinite( materialPadding ) ? Math.max( geometryPadding, materialPadding ) : null
}

const writeChunkBounds = ( target, chunks, indexArray, position, object, boundsOption, localPadding, worldPadding ) => {
	const chunkCount = chunks.length
	const posCount = position.count
	const directArray = !position.isInterleavedBufferAttribute && position.itemSize >= 3 && position.array ? position.array : null
	const stride = position.itemSize

	for ( let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex++ ) {
		const [indexStart, indexCount] = chunks[chunkIndex]
		let minX = Infinity, minY = Infinity, minZ = Infinity
		let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity

		if ( boundsOption != null ) {
			const entry = getExplicitBoundsEntry( boundsOption, {
				chunkIndex,
				indexStart,
				indexCount,
				geometry: object.geometry,
				object,
			}, chunkCount )
			if ( !entry ) return false
			minX = entry[0]
			minY = entry[1]
			minZ = entry[2]
			maxX = entry[3]
			maxY = entry[4]
			maxZ = entry[5]
		} else if ( directArray && position._meshLineQuadReplicaVersion === position.version && ( posCount & 3 ) === 0 ) {
			let prevBase0 = -1
			let prevBase1 = -1
			let prevBase2 = -1
			let prevBase3 = -1
			const end = indexStart + indexCount
			for ( let i = indexStart; i < end; i++ ) {
				const vertex = indexArray[i]
				if ( vertex >= posCount ) return false
				const baseVertex = vertex - ( vertex & 3 )
				if ( baseVertex === prevBase0 || baseVertex === prevBase1 || baseVertex === prevBase2 || baseVertex === prevBase3 ) continue
				prevBase3 = prevBase2
				prevBase2 = prevBase1
				prevBase1 = prevBase0
				prevBase0 = baseVertex
				const vOffset = baseVertex * stride
				const x = directArray[vOffset]
				const y = directArray[vOffset + 1]
				const z = directArray[vOffset + 2]
				if ( !( x - x === 0 && y - y === 0 && z - z === 0 ) ) return false
				if ( x < minX ) minX = x
				if ( y < minY ) minY = y
				if ( z < minZ ) minZ = z
				if ( x > maxX ) maxX = x
				if ( y > maxY ) maxY = y
				if ( z > maxZ ) maxZ = z
			}
		} else if ( directArray ) {
			let prevVertex0 = -1
			let prevVertex1 = -1
			let prevVertex2 = -1
			let prevVertex3 = -1
			const end = indexStart + indexCount
			for ( let i = indexStart; i < end; i++ ) {
				const vertex = indexArray[i]
				if ( vertex === prevVertex0 || vertex === prevVertex1 || vertex === prevVertex2 || vertex === prevVertex3 ) continue
				if ( vertex >= posCount ) return false
				prevVertex3 = prevVertex2
				prevVertex2 = prevVertex1
				prevVertex1 = prevVertex0
				prevVertex0 = vertex
				const vOffset = vertex * stride
				const x = directArray[vOffset]
				const y = directArray[vOffset + 1]
				const z = directArray[vOffset + 2]
				if ( !( x - x === 0 && y - y === 0 && z - z === 0 ) ) return false
				if ( x < minX ) minX = x
				if ( y < minY ) minY = y
				if ( z < minZ ) minZ = z
				if ( x > maxX ) maxX = x
				if ( y > maxY ) maxY = y
				if ( z > maxZ ) maxZ = z
			}
		} else {
			let prevVertex0 = -1
			let prevVertex1 = -1
			let prevVertex2 = -1
			let prevVertex3 = -1
			const end = indexStart + indexCount
			for ( let i = indexStart; i < end; i++ ) {
				const vertex = indexArray[i]
				if ( vertex === prevVertex0 || vertex === prevVertex1 || vertex === prevVertex2 || vertex === prevVertex3 ) continue
				if ( vertex >= posCount ) return false
				prevVertex3 = prevVertex2
				prevVertex2 = prevVertex1
				prevVertex1 = prevVertex0
				prevVertex0 = vertex
				const x = position.getX( vertex )
				const y = position.getY( vertex )
				const z = position.getZ( vertex )
				if ( !Number.isFinite( x ) || !Number.isFinite( y ) || !Number.isFinite( z ) ) return false
				if ( x < minX ) minX = x
				if ( y < minY ) minY = y
				if ( z < minZ ) minZ = z
				if ( x > maxX ) maxX = x
				if ( y > maxY ) maxY = y
				if ( z > maxZ ) maxZ = z
			}
		}

		if (
			!Number.isFinite( minX ) || !Number.isFinite( minY ) || !Number.isFinite( minZ ) ||
			!Number.isFinite( maxX ) || !Number.isFinite( maxY ) || !Number.isFinite( maxZ ) ||
			minX > maxX || minY > maxY || minZ > maxZ
		) return false

		minX -= localPadding[0]
		minY -= localPadding[1]
		minZ -= localPadding[2]
		maxX += localPadding[0]
		maxY += localPadding[1]
		maxZ += localPadding[2]

		const offset = chunkIndex * 8
		target[offset] = ( minX + maxX ) * 0.5
		target[offset + 1] = ( minY + maxY ) * 0.5
		target[offset + 2] = ( minZ + maxZ ) * 0.5
		target[offset + 3] = 1
		target[offset + 4] = ( maxX - minX ) * 0.5
		target[offset + 5] = ( maxY - minY ) * 0.5
		target[offset + 6] = ( maxZ - minZ ) * 0.5
		target[offset + 7] = worldPadding
		for ( let i = offset; i < offset + 8; i++ ) {
			if ( !Number.isFinite( target[i] ) ) return false
		}
	}
	return true
}

const createChunkInfo = chunks => {
	const info = new Uint32Array( chunks.length * 4 )
	for ( let i = 0; i < chunks.length; i++ ) {
		info[i * 4] = chunks[i][0]
		info[i * 4 + 1] = chunks[i][1]
	}
	return info
}

const matrixEquals = ( left, right ) => !!left?.equals && left.equals( right )
const matrixIsFinite = matrix => {
	const elements = matrix?.elements
	if ( !elements || elements.length < 16 ) return false
	for ( let i = 0; i < 16; i++ ) {
		const v = elements[i]
		if ( !( typeof v === 'number' && v - v === 0 ) ) return false
	}
	return true
}
const planeIsFinite = plane => !!plane &&
	Number.isFinite( plane.normal.x ) &&
	Number.isFinite( plane.normal.y ) &&
	Number.isFinite( plane.normal.z ) &&
	Number.isFinite( plane.constant )

class MeshLineCullingHandle {
	constructor( system, line, options ) {
		this.system = system
		this.line = line
		this.options = { ...options }
		this.removed = false
		this.reason = 'not initialized'
		this.lastError = null
		this.chunkCount = 0
		this.indexCount = 0
		this.warmedUp = false
		this.prepared = false
		this._resources = null
		this._renderSnapshots = []
		this._snapshotPool = []
		this._paddingScratch = [0, 0, 0]
		this._hooksInstalled = false
		this._originalBeforeRender = null
		this._originalAfterRender = null
		this._originalFrustumCulled = line?.frustumCulled
		this._preparedMatrixWorld = new Matrix4()
		this._warmBackend = null
		this._warmDevice = null
		this._cpuFallback = false
		this._cullingRevision = 0
		this._readback = null
		this.refresh()
	}

	get enabled() {
		return !this.removed && this._resources !== null && this.system.isNativeWebGPU
	}

	get active() {
		return this.enabled && this.warmedUp && this.prepared
	}

	get status() {
		return {
			enabled: this.enabled,
			active: this.active,
			warmedUp: this.warmedUp,
			chunkCount: this.chunkCount,
			indexCount: this.indexCount,
			reason: this.reason,
			lastError: this.lastError,
		}
	}

	_installObjectHooks() {
		if ( !this.line || this._hooksInstalled ) return
		const handle = this
		this._originalBeforeRender = this.line.onBeforeRender
		this._originalAfterRender = this.line.onAfterRender
		this._beforeRenderHook = function ( renderer, scene, camera, geometry, material, group ) {
			let result
			if ( typeof handle._originalBeforeRender === 'function' ) result = handle._originalBeforeRender.call( this, renderer, scene, camera, geometry, material, group )
			handle._beforeRender( renderer, scene, camera )
			return result
		}
		this._afterRenderHook = function ( renderer, scene, camera, geometry, material, group ) {
			handle._afterRender()
			if ( typeof handle._originalAfterRender === 'function' ) return handle._originalAfterRender.call( this, renderer, scene, camera, geometry, material, group )
		}
		this.line.onBeforeRender = this._beforeRenderHook
		this.line.onAfterRender = this._afterRenderHook
		this._hooksInstalled = true
	}

	refresh() {
		if ( this.removed ) return false
		try {
			this._restoreAllSnapshots()
			this._restoreOwnedGeometryState()
			this._disposeResources()
			this._resources = null
			this._readback = null
			this.prepared = false
			this.warmedUp = false
			this.chunkCount = 0
			this.indexCount = 0
			this._cpuFallback = false

			if ( typeof this.line?.ensureBuilt === 'function' ) this.line.ensureBuilt()
			if ( !this.system.isNativeWebGPU ) return this._fail( this.system.backendReason )
			const geometry = this.line?.geometry
			const index = getIndex( geometry )
			const position = geometry?.getAttribute?.( 'position' )
			const instanceCount = Number( getInstanceCount( this.line ) )
			if ( !geometry || !index || !position ) return this._fail( 'an indexed position geometry is required' )
			if ( hasBundleAncestor( this.line ) ) return this._fail( 'render bundles are not supported safely' )
			if ( index.count % 3 !== 0 ) return this._fail( 'the source index count must be triangle-aligned' )
			if ( !Number.isSafeInteger( instanceCount ) || instanceCount <= 0 || instanceCount > UINT32_MAX ) return this._fail( 'invalid instance count' )
			if ( !isFullDrawRange( geometry, index.count ) ) return this._fail( 'partial drawRange is not supported' )
			if ( Array.isArray( geometry.groups ) && geometry.groups.length > 0 ) return this._fail( 'geometry groups are not supported' )
			if ( getIndirect( geometry ) !== null ) return this._fail( 'an existing indirect draw cannot be composed safely' )
			if ( !isOpaqueMaterial( this.line.material ) ) return this._fail( 'only opaque depth-writing materials are supported' )
			if ( index.count > this.system.options.maxIndices ) return this._fail( 'index capacity exceeded' )
			if ( instanceCount > 1 && this.options.bounds == null ) return this._fail( 'instanced deformation requires explicit aggregate chunk bounds' )
			if ( this.options.bounds == null && hasUnboundedVertexDeformation( this.line ) ) return this._fail( 'vertex deformation requires explicit chunk bounds' )

			const source = createIndexCopy( index )
			if ( !source ) return this._fail( 'the source index is invalid' )
			const chunks = createChunkRanges( geometry, index.count, this.options.chunkSize )
			if ( !chunks || chunks.length === 0 ) return this._fail( 'no drawable chunks were produced' )
			if ( chunks.length > this.system.options.maxChunks ) return this._fail( 'chunk capacity exceeded' )
			if (
				this.system.options.mode === 'auto' &&
				( index.count < this.system.options.minIndices || chunks.length < this.system.options.minChunks )
			) return this._fail( 'geometry is below the automatic GPU-culling threshold; using CPU culling', null, true )

			const worldPadding = getWorldPadding( this.line, this.options.bounds != null, this.options.worldPadding )
			if ( worldPadding === null ) return this._fail( 'camera-sized or unknown-width lines require explicit bounds' )
			const localPadding = readPadding( this.options.boundsPadding, [0, 0, 0] )
			if ( localPadding === null ) return this._fail( 'bounds padding is invalid' )
			const bounds = new Float32Array( chunks.length * 8 )
			if ( !writeChunkBounds(
				bounds,
				chunks,
				source,
				position,
				this.line,
				this.options.bounds,
				localPadding,
				worldPadding
			) ) return this._fail( 'chunk bounds are invalid' )

			let largestChunk = 0
			for ( let i = 0; i < chunks.length; i++ ) {
				const count = chunks[i][1]
				if ( count > largestChunk ) largestChunk = count
			}
			const cooperativeCopy = largestChunk >= COOPERATIVE_COPY_MIN_INDICES

			const sourceAttribute = new StorageBufferAttribute( source, 1, Uint32Array )
			const outputAttribute = new StorageBufferAttribute( source.slice(), 1, Uint32Array )
			const chunkAttribute = new StorageBufferAttribute( createChunkInfo( chunks ), 4, Uint32Array )
			const boundsAttribute = new StorageBufferAttribute( bounds, 4 )
			const visibilityAttribute = new StorageBufferAttribute( new Uint32Array( chunks.length ), 1, Uint32Array )
			const offsetAttribute = new StorageBufferAttribute( new Uint32Array( chunks.length ), 1, Uint32Array )
			const indirectArray = new Uint32Array( [index.count, instanceCount, 0, 0, 0] )
			const indirectAttribute = new IndirectStorageBufferAttribute( indirectArray, 1 )
			const planes = Array.from( { length: 6 }, () => new Vector4() )
			const uniformStaging = new ArrayBuffer( UNIFORM_BYTE_LENGTH )
			const uniformCounts = new Uint32Array( uniformStaging, 0, 4 )
			const uniformPlanes = new Float32Array( uniformStaging, 16, 24 )
			uniformCounts[0] = chunks.length
			uniformCounts[1] = index.count
			uniformCounts[2] = instanceCount

			this.geometry = geometry
			this.originalIndex = index
			this.originalIndirect = getIndirect( geometry )
			this.originalIndirectOffset = geometry.indirectOffset ?? 0
			this.positionAttribute = position
			this.instanceCount = instanceCount
			this.indexVersion = index.version
			this.positionVersion = position.version
			this.chunkCount = chunks.length
			this.indexCount = index.count
			const resources = {
				bounds,
				boundsAttribute,
				chunkAttribute,
				chunks,
				cooperativeCopy,
				indirectAttribute,
				localPadding,
				offsetAttribute,
				outputAttribute,
				planes,
				sourceAttribute,
				uniformCounts,
				uniformPlanes,
				uniformStaging,
				visibilityAttribute,
				worldPadding,
				_bindGroup: null,
				_boundBuffers: null,
				_tslNodes: null,
				_uniformBuffer: null,
				_uniformDevice: null,
			}
			Object.defineProperties( resources, {
				resetNode: {
					configurable: true,
					get: () => this._ensureComputeNodes().resetNode,
				},
				cullNode: {
					configurable: true,
					get: () => this._ensureComputeNodes().cullNode,
				},
				copyNode: {
					configurable: true,
					get: () => this._ensureComputeNodes().copyNode,
				},
			} )
			this._resources = resources
			warmCullDevicePipelines( this.system.renderer?.backend?.device )
			this._installObjectHooks()
			this._enforceFrustumPolicy()
			this.reason = this.system.isNativeWebGPU ? 'waiting for INDEX|STORAGE warm-up' : this.system.backendReason
			this.lastError = null
			return true
		} catch ( error ) {
			return this._fail( 'refresh failed', error )
		}
	}

	_ensureComputeNodes() {
		const resources = this._resources
		if ( resources._tslNodes ) return resources._tslNodes
		const { cooperativeCopy } = resources
		const sourceBuffer = storage( resources.sourceAttribute, 'uint', this.indexCount ).toReadOnly()
		const outputBuffer = storage( resources.outputAttribute, 'uint', this.indexCount )
		const chunkBuffer = storage( resources.chunkAttribute, 'uvec4', this.chunkCount ).toReadOnly()
		const boundsBuffer = storage( resources.boundsAttribute, 'vec4', this.chunkCount * 2 ).toReadOnly()
		const visibilityBuffer = storage( resources.visibilityAttribute, 'uint', this.chunkCount )
		const offsetBuffer = cooperativeCopy ? storage( resources.offsetAttribute, 'uint', this.chunkCount ) : null
		const indirectBuffer = storage( resources.indirectAttribute, 'uint', INDIRECT_WORDS ).toAtomic()
		const planeBuffer = uniformArray( resources.planes, 'vec4' )
		const instanceCount = this.instanceCount

		const resetNode = Fn( () => {
			If( instanceIndex.equal( uint( 0 ) ), () => {
				atomicStore( indirectBuffer.element( uint( 0 ) ), uint( 0 ) )
				atomicStore( indirectBuffer.element( uint( 1 ) ), uint( instanceCount ) )
				atomicStore( indirectBuffer.element( uint( 2 ) ), uint( 0 ) )
				atomicStore( indirectBuffer.element( uint( 3 ) ), uint( 0 ) )
				atomicStore( indirectBuffer.element( uint( 4 ) ), uint( 0 ) )
			} )
		} )().compute( 1 )

		const chunkIndexCount = chunk => min( chunk.y, uint( this.indexCount ).sub( chunk.x ) )

		// Pass 1, one thread per chunk: test the AABB and reserve the chunk's
		// output range. For large chunks the copy is left to pass 2, where it
		// coalesces instead of each thread walking its own far-off range.
		const cullNode = Fn( () => {
			If( instanceIndex.lessThan( uint( this.chunkCount ) ), () => {
				const boundsIndex = instanceIndex.shiftLeft( uint( 1 ) ).toVar()
				const center = boundsBuffer.element( boundsIndex )
				const extent = boundsBuffer.element( boundsIndex.add( uint( 1 ) ) )
				const visible = bool( true ).toVar()

				for ( let planeIndex = 0; planeIndex < 6; planeIndex++ ) {
					const plane = planeBuffer.element( uint( planeIndex ) )
					const distance = dot( plane, center )
					const radius = dot( abs( plane.xyz ), extent.xyz ).add( extent.w )
					visible.assign( visible.and( distance.add( radius ).greaterThanEqual( 0 ) ) )
				}

				visibilityBuffer.element( instanceIndex ).assign( visible.select( uint( 1 ), uint( 0 ) ) )
				if ( cooperativeCopy ) offsetBuffer.element( instanceIndex ).assign( uint( UINT32_MAX ) )

				If( visible, () => {
					const chunk = chunkBuffer.element( instanceIndex )
					const count = chunkIndexCount( chunk )
					const outputStart = atomicAdd( indirectBuffer.element( uint( 0 ) ), count )
					if ( cooperativeCopy ) {
						offsetBuffer.element( instanceIndex ).assign( outputStart )
						return
					}
					const sourceStart = chunk.x
					Loop( { start: uint( 0 ), end: count, type: 'uint', condition: '<' }, ( { i } ) => {
						outputBuffer.element( outputStart.add( i ) ).assign( sourceBuffer.element( sourceStart.add( i ) ) )
					} )
				} )
			} )
		} )().compute( this.chunkCount )

		let copyNode = null
		if ( cooperativeCopy ) {
			const offsetReadBuffer = storage( resources.offsetAttribute, 'uint', this.chunkCount ).toReadOnly()

			// Pass 2, one workgroup per chunk: lanes stride through the reserved range
			// together, so every step reads and writes one contiguous block.
			copyNode = Fn( () => {
				const chunkIndex = instanceIndex.shiftRight( uint( 6 ) ).toVar()
				If( chunkIndex.lessThan( uint( this.chunkCount ) ), () => {
					const outputStart = offsetReadBuffer.element( chunkIndex ).toVar()
					If( outputStart.notEqual( uint( UINT32_MAX ) ), () => {
						const chunk = chunkBuffer.element( chunkIndex )
						const sourceStart = chunk.x.toVar()
						const lane = instanceIndex.bitAnd( uint( COPY_WORKGROUP_SIZE - 1 ) )
						Loop( {
							start: lane,
							end: chunkIndexCount( chunk ),
							type: 'uint',
							condition: '<',
							update: COPY_WORKGROUP_SIZE,
						}, ( { i } ) => {
							outputBuffer.element( outputStart.add( i ) ).assign( sourceBuffer.element( sourceStart.add( i ) ) )
						} )
					} )
				} )
			} )().compute( this.chunkCount * COPY_WORKGROUP_SIZE, [COPY_WORKGROUP_SIZE] )
		}

		resources._tslNodes = { resetNode, cullNode, copyNode }
		return resources._tslNodes
	}

	_prepareRawBindGroup( renderer, deviceState ) {
		const resources = this._resources
		const backend = renderer.backend
		const device = backend.device
		const attributes = renderer._attributes

		attributes.update( resources.indirectAttribute, ATTR_TYPE_INDIRECT )
		attributes.update( resources.outputAttribute, ATTR_TYPE_INDEX )
		attributes.update( resources.boundsAttribute, ATTR_TYPE_STORAGE )
		attributes.update( resources.chunkAttribute, ATTR_TYPE_STORAGE )
		attributes.update( resources.visibilityAttribute, ATTR_TYPE_STORAGE )
		attributes.update( resources.sourceAttribute, ATTR_TYPE_STORAGE )
		if ( resources.cooperativeCopy ) attributes.update( resources.offsetAttribute, ATTR_TYPE_STORAGE )

		const indirectBuf = backend.get( resources.indirectAttribute )?.buffer
		const boundsBuf = backend.get( resources.boundsAttribute )?.buffer
		const chunkBuf = backend.get( resources.chunkAttribute )?.buffer
		const visibilityBuf = backend.get( resources.visibilityAttribute )?.buffer
		const sourceBuf = backend.get( resources.sourceAttribute )?.buffer
		const outputBuf = backend.get( resources.outputAttribute )?.buffer
		const offsetBuf = resources.cooperativeCopy
			? backend.get( resources.offsetAttribute )?.buffer
			: deviceState.dummyOffsetBuffer
		if ( !indirectBuf || !boundsBuf || !chunkBuf || !visibilityBuf || !sourceBuf || !outputBuf || !offsetBuf ) {
			return null
		}

		if ( resources._uniformDevice !== device || !resources._uniformBuffer ) {
			resources._uniformBuffer?.destroy?.()
			resources._uniformBuffer = device.createBuffer( {
				label: 'meshline-cull-uniforms',
				size: UNIFORM_BYTE_LENGTH,
				usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
			} )
			resources._uniformDevice = device
			resources._bindGroup = null
		}

		const uniformPlanes = resources.uniformPlanes
		const planes = resources.planes
		for ( let i = 0; i < 6; i++ ) {
			const plane = planes[i]
			const base = i * 4
			uniformPlanes[base] = plane.x
			uniformPlanes[base + 1] = plane.y
			uniformPlanes[base + 2] = plane.z
			uniformPlanes[base + 3] = plane.w
		}
		device.queue.writeBuffer( resources._uniformBuffer, 0, resources.uniformStaging )

		const prev = resources._boundBuffers
		if (
			!resources._bindGroup ||
			!prev ||
			prev[0] !== resources._uniformBuffer ||
			prev[1] !== indirectBuf ||
			prev[2] !== boundsBuf ||
			prev[3] !== chunkBuf ||
			prev[4] !== visibilityBuf ||
			prev[5] !== sourceBuf ||
			prev[6] !== outputBuf ||
			prev[7] !== offsetBuf
		) {
			const nextBuffers = [
				resources._uniformBuffer,
				indirectBuf,
				boundsBuf,
				chunkBuf,
				visibilityBuf,
				sourceBuf,
				outputBuf,
				offsetBuf,
			]
			resources._bindGroup = device.createBindGroup( {
				label: 'meshline-cull-bg',
				layout: deviceState.bindGroupLayout,
				entries: nextBuffers.map( ( buffer, binding ) => ( {
					binding,
					resource: { buffer },
				} ) ),
			} )
			resources._boundBuffers = nextBuffers
		}

		return resources._bindGroup
	}

	/**
	 * Explicitly read the current prepared chunk visibility from the GPU.
	 * Normal updates never call this synchronization path.
	 */
	readCullingSnapshot() {
		const resources = this._resources
		const camera = this.system?._preparedCamera ?? null
		const revision = this._cullingRevision
		if (
			!this.active ||
			!resources ||
			!camera ||
			!this._hasCurrentDevice() ||
			!this._isPreparedFor( camera ) ||
			typeof this.system?.renderer?.getArrayBufferAsync !== 'function'
		) return Promise.resolve( null )

		if ( this._readback?.resources === resources && this._readback.revision === revision ) {
			return this._readback.promise
		}

		const context = {
			resources,
			revision,
			camera,
			chunkCount: this.chunkCount,
			indexCount: this.indexCount,
		}
		const readback = { resources, revision, promise: null }
		readback.promise = this._readCullingSnapshot( context ).catch( error => {
			if ( this._readback === readback ) this._readback = null
			if (
				this.removed ||
				this._resources !== resources ||
				this._cullingRevision !== revision ||
				!this._hasCurrentDevice()
			) return null
			throw error
		} )
		this._readback = readback
		return readback.promise
	}

	async _readCullingSnapshot( context ) {
		const { resources, revision, camera, chunkCount, indexCount } = context
		const readByteLength = chunkCount * Uint32Array.BYTES_PER_ELEMENT
		let readbackTarget = null
		if ( typeof ReadbackBuffer === 'function' && this.system.isNativeWebGPU ) {
			const maxByteLength = resources.visibilityAttribute?.array?.byteLength ?? readByteLength
			if ( !resources._visibilityReadback || resources._visibilityReadback.maxByteLength < maxByteLength ) {
				resources._visibilityReadback?.dispose?.()
				resources._visibilityReadback = new ReadbackBuffer( maxByteLength )
				resources._visibilityReadback.name = 'MeshLineCulling.visibility'
			}
			if ( !resources._visibilityReadback._mapped ) {
				readbackTarget = resources._visibilityReadback
			}
		}
		try {
			const result = readbackTarget
				? await this.system.renderer.getArrayBufferAsync( resources.visibilityAttribute, readbackTarget, 0, readByteLength )
				: await this.system.renderer.getArrayBufferAsync( resources.visibilityAttribute )
			const data = result?.isReadbackBuffer ? result.buffer : result
			const byteLength = Number( data?.byteLength ?? 0 )
			if ( !Number.isSafeInteger( byteLength ) || byteLength < readByteLength ) {
				throw new Error( '[MeshLineCullingSystem] visibility readback is shorter than the chunk list' )
			}
			const visibility = ArrayBuffer.isView( data )
				? new Uint32Array( data.buffer, data.byteOffset, chunkCount )
				: new Uint32Array( data, 0, chunkCount )
			const visibleChunks = []
			const culledChunks = []
			let visibleIndexCount = 0
			let culledIndexCount = 0

			for ( let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex++ ) {
				const flag = visibility[chunkIndex]
				if ( flag !== 0 && flag !== 1 ) {
					throw new Error( `[MeshLineCullingSystem] invalid visibility flag ${flag} for chunk ${chunkIndex}` )
				}
				const [indexStart, chunkIndexCount] = resources.chunks[chunkIndex]
				const chunk = { chunkIndex, indexStart, indexCount: chunkIndexCount }
				if ( flag === 1 ) {
					visibleChunks.push( chunk )
					visibleIndexCount += chunkIndexCount
				} else {
					culledChunks.push( chunk )
					culledIndexCount += chunkIndexCount
				}
			}

			return {
				camera,
				revision,
				chunkCount,
				indexCount,
				visibleChunkCount: visibleChunks.length,
				culledChunkCount: culledChunks.length,
				visibleIndexCount,
				culledIndexCount,
				visibleChunks,
				culledChunks,
			}
		} finally {
			if ( readbackTarget?._mapped ) readbackTarget.release()
		}
	}

	_fail( reason, error = null, cpuFallback = false ) {
		this._disposeResources()
		this.reason = reason
		this.lastError = error ?? null
		this.prepared = false
		this._resources = null
		this._cpuFallback = cpuFallback
		this._enforceFrustumPolicy()
		return false
	}

	_enforceFrustumPolicy() {
		if ( !this.line ) return
		if ( this.enabled || ( !this._cpuFallback && this.system.options.fallback === 'draw-all' ) ) this.line.frustumCulled = false
		else if ( this._cpuFallback ) this.line.frustumCulled = this._originalFrustumCulled
	}

	_restoreOwnedGeometryState() {
		const geometry = this.geometry
		if ( !geometry ) return
		const currentIndex = getIndex( geometry )
		const currentIndirect = getIndirect( geometry )
		if ( currentIndex === this._resources?.outputAttribute ) setIndex( geometry, this.originalIndex )
		if ( currentIndirect === this._resources?.indirectAttribute ) setIndirect( geometry, this.originalIndirect, this.originalIndirectOffset )
	}

	_restoreAllSnapshots() {
		while ( this._renderSnapshots.length > 0 ) this._restoreSnapshot( this._renderSnapshots.pop() )
	}

	_restoreSnapshot( snapshot ) {
		if ( !snapshot?.geometry ) return
		setIndex( snapshot.geometry, snapshot.index )
		setIndirect( snapshot.geometry, snapshot.indirect, snapshot.indirectOffset )
	}

	_beforeRender( renderer, scene, camera ) {
		if ( this.removed ) return
		try {
			if ( renderer !== this.system.renderer || scene !== this.system.scene ) {
				this._renderSnapshots.push( passthroughSnapshot )
				return
			}
			const geometry = this.line?.geometry
			const depth = this._renderSnapshots.length
			const snapshot = this._snapshotPool[depth] ?? ( this._snapshotPool[depth] = {} )
			snapshot.geometry = geometry
			snapshot.index = getIndex( geometry )
			snapshot.indirect = getIndirect( geometry )
			snapshot.indirectOffset = geometry?.indirectOffset ?? 0
			snapshot.warming = false
			snapshot.passthrough = false
			this._renderSnapshots.push( snapshot )
			this._enforceFrustumPolicy()
			if ( !this.enabled || geometry !== this.geometry ) return
			const ownsIndexState = snapshot.index === this.originalIndex || snapshot.index === this._resources.outputAttribute
			const ownsIndirectState = snapshot.indirect === this.originalIndirect || snapshot.indirect === this._resources.indirectAttribute
			if ( !ownsIndexState || !ownsIndirectState ) return

			if ( !this._hasCurrentDevice() ) this._resetWarmup( 'renderer device changed; warm-up required' )
			if ( !this.warmedUp ) {
				// The source attribute may have been edited in place after refresh().
				// Synchronize its CPU copy before the first INDEX|STORAGE warm-up draw.
				if ( !this._syncDynamicData() ) return
				const warmed = warmCullDevicePipelines( renderer?.backend?.device )
				const compilingAsync = Array.isArray( renderer?._compilationPromises )
				if ( compilingAsync ) {
					if ( warmed ) renderer._compilationPromises.push( warmed )
					if ( typeof renderer?._attributes?.update === 'function' ) {
						// AttributeType.INDEX = 2, AttributeType.INDIRECT = 4
						renderer._attributes.update( this._resources.outputAttribute, ATTR_TYPE_INDEX )
						renderer._attributes.update( this._resources.indirectAttribute, ATTR_TYPE_INDIRECT )
						snapshot.warming = true
					}
					return
				}
				setIndex( geometry, this._resources.outputAttribute )
				setIndirect( geometry, null, 0 )
				snapshot.warming = true
				return
			}

			const cullCamera = this.system.cullCamera?.isCamera === true ? this.system.cullCamera : camera
			if ( this.system._isSafeRenderPass() && scene?.overrideMaterial == null && this._isPreparedFor( cullCamera ) ) {
				setIndex( geometry, this._resources.outputAttribute )
				setIndirect( geometry, this._resources.indirectAttribute, 0 )
			} else {
				setIndex( geometry, this.originalIndex )
				setIndirect( geometry, this.originalIndirect, this.originalIndirectOffset )
			}
		} catch ( error ) {
			this.reason = 'render selection failed; drawing all'
			this.lastError = error
			const snapshot = this._renderSnapshots[this._renderSnapshots.length - 1]
			if ( snapshot ) this._restoreSnapshot( snapshot )
		}
	}

	_afterRender() {
		const snapshot = this._renderSnapshots.pop()
		if ( !snapshot || snapshot.passthrough ) return
		try {
			if ( snapshot.warming ) {
				this.warmedUp = true
				this._warmBackend = this.system.renderer?.backend ?? null
				this._warmDevice = this.system.renderer?.backend?.device ?? null
				this.reason = 'ready for compute update'
			}
		} finally {
			this._restoreSnapshot( snapshot )
		}
	}

	_hasCurrentDevice() {
		if ( !this.warmedUp ) return true
		const backend = this.system.renderer?.backend ?? null
		const device = backend?.device ?? null
		return backend === this._warmBackend && device === this._warmDevice
	}

	_resetWarmup( reason ) {
		this.warmedUp = false
		this.prepared = false
		this.reason = reason
		this._warmBackend = null
		this._warmDevice = null
	}

	_syncDynamicData() {
		if ( !this._resources || this.line?.geometry !== this.geometry ) return this._stale( 'geometry identity changed; call refresh()' )
		if ( hasBundleAncestor( this.line ) ) return this._transient( 'render bundles are not supported safely' )
		const currentIndex = getIndex( this.geometry )
		const currentIndirect = getIndirect( this.geometry )
		if ( currentIndex !== this.originalIndex && currentIndex !== this._resources.outputAttribute ) return this._stale( 'index identity changed; call refresh()' )
		if ( currentIndirect !== this.originalIndirect && currentIndirect !== this._resources.indirectAttribute ) return this._stale( 'indirect draw changed; call refresh()' )
		if ( getInstanceCount( this.line ) !== this.instanceCount ) return this._stale( 'instance count changed; call refresh()' )
		if ( !isOpaqueMaterial( this.line.material ) ) return this._transient( 'only opaque depth-writing materials are culled' )
		if ( this.options.bounds == null && hasUnboundedVertexDeformation( this.line ) ) return this._transient( 'vertex deformation requires explicit chunk bounds' )

		const position = this.geometry.getAttribute?.( 'position' )
		if ( !position ) return this._stale( 'position attribute is missing; call refresh()' )
		if ( this.originalIndex.count !== this.indexCount ) return this._stale( 'index capacity changed; call refresh()' )
		if ( position.count !== this.positionAttribute.count ) return this._stale( 'position capacity changed; call refresh()' )

		let sourceChanged = false
		if ( this.originalIndex.version !== this.indexVersion ) {
			const source = createIndexCopy( this.originalIndex )
			if ( !source || source.length !== this.indexCount ) return this._stale( 'updated source index is invalid; call refresh()' )
			this._resources.sourceAttribute.array.set( source )
			this._resources.outputAttribute.array.set( source )
			this._resources.sourceAttribute.needsUpdate = true
			this._resources.outputAttribute.needsUpdate = true
			this.indexVersion = this.originalIndex.version
			sourceChanged = true
		}

		const worldPadding = getWorldPadding( this.line, this.options.bounds != null, this.options.worldPadding )
		if ( worldPadding === null ) return this._transient( 'camera-sized or unknown-width lines require explicit bounds' )
		const localPadding = readPadding( this.options.boundsPadding, this._paddingScratch )
		if ( localPadding === null ) return this._transient( 'bounds padding is invalid; drawing all' )
		const positionChanged = position !== this.positionAttribute || position.version !== this.positionVersion
		const paddingChanged = worldPadding !== this._resources.worldPadding
		const localPaddingChanged = !paddingEquals( localPadding, this._resources.localPadding )
		if ( positionChanged || sourceChanged || paddingChanged || localPaddingChanged || this.options.dynamicBounds === true ) {
			const source = this._resources.sourceAttribute.array
			if ( !writeChunkBounds(
				this._resources.bounds,
				this._resources.chunks,
				source,
				position,
				this.line,
				this.options.bounds,
				localPadding,
				worldPadding
			) ) return this._transient( 'updated chunk bounds are invalid; drawing all' )
			this._resources.boundsAttribute.needsUpdate = true
			this._resources.worldPadding = worldPadding
			this._resources.localPadding[0] = localPadding[0]
			this._resources.localPadding[1] = localPadding[1]
			this._resources.localPadding[2] = localPadding[2]
			this.positionAttribute = position
			this.positionVersion = position.version
			this.prepared = false
		}

		this.line.updateWorldMatrix?.( true, false )
		return true
	}

	_stale( reason ) {
		this.reason = reason
		this.prepared = false
		return false
	}

	_transient( reason ) {
		this.reason = reason
		this.prepared = false
		return false
	}

	_updateLocalPlanes( worldPlanes ) {
		const elements = this.line.matrixWorld.elements
		const e0 = elements[0], e1 = elements[1], e2 = elements[2], e3 = elements[3]
		const e4 = elements[4], e5 = elements[5], e6 = elements[6], e7 = elements[7]
		const e8 = elements[8], e9 = elements[9], e10 = elements[10], e11 = elements[11]
		const e12 = elements[12], e13 = elements[13], e14 = elements[14], e15 = elements[15]
		const planes = this._resources.planes
		for ( let i = 0; i < 6; i++ ) {
			const plane = worldPlanes[i]
			const normal = plane.normal
			const x = normal.x, y = normal.y, z = normal.z, w = plane.constant
			const localX = e0 * x + e1 * y + e2 * z + e3 * w
			const localY = e4 * x + e5 * y + e6 * z + e7 * w
			const localZ = e8 * x + e9 * y + e10 * z + e11 * w
			const localW = e12 * x + e13 * y + e14 * z + e15 * w
			if ( !( localX - localX === 0 && localY - localY === 0 && localZ - localZ === 0 && localW - localW === 0 ) ) return false
			planes[i].set( localX, localY, localZ, localW )
		}
		this._preparedMatrixWorld.copy( this.line.matrixWorld )
		return true
	}

	_markPrepared() {
		this.prepared = true
		this._cullingRevision++
		this.reason = 'GPU culling active'
	}

	_isPreparedFor( camera ) {
		const geometry = this.line?.geometry
		const position = geometry?.getAttribute?.( 'position' )
		const worldPadding = getWorldPadding( this.line, this.options.bounds != null, this.options.worldPadding )
		const localPadding = readPadding( this.options.boundsPadding, this._paddingScratch )
		return this.prepared &&
			this.system._isPreparedCamera( camera ) &&
			geometry === this.geometry &&
			matrixEquals( this.line.matrixWorld, this._preparedMatrixWorld ) &&
			position === this.positionAttribute &&
			this.positionAttribute?.version === this.positionVersion &&
			this.originalIndex?.version === this.indexVersion &&
			getInstanceCount( this.line ) === this.instanceCount &&
			isFullDrawRange( geometry, this.indexCount ) &&
			( !Array.isArray( geometry?.groups ) || geometry.groups.length === 0 ) &&
			!hasBundleAncestor( this.line ) &&
			( this.options.bounds != null || !hasUnboundedVertexDeformation( this.line ) ) &&
			worldPadding !== null && worldPadding === this._resources?.worldPadding &&
			localPadding !== null && paddingEquals( localPadding, this._resources?.localPadding ) &&
			isOpaqueMaterial( this.line.material )
	}

	_disposeResources() {
		const resources = this._resources
		if ( !resources ) return
		if ( resources._tslNodes ) {
			resources._tslNodes.resetNode?.dispose?.()
			resources._tslNodes.cullNode?.dispose?.()
			resources._tslNodes.copyNode?.dispose?.()
			resources._tslNodes = null
		}
		resources._uniformBuffer?.destroy?.()
		resources._uniformBuffer = null
		resources._uniformDevice = null
		resources._bindGroup = null
		resources._boundBuffers = null
		resources._visibilityReadback?.dispose?.()
		resources._visibilityReadback = null
		for ( const resource of Object.values( resources ) ) {
			if ( resource?.isStorageBufferAttribute === true ) releaseStorageAttribute( this.system?.renderer, resource )
		}
	}

	remove() {
		if ( this.removed ) return
		this.removed = true
		this._restoreAllSnapshots()
		this._restoreOwnedGeometryState()
		this._disposeResources()
		if ( this.line && this._hooksInstalled ) {
			if ( this.line.onBeforeRender === this._beforeRenderHook ) this.line.onBeforeRender = this._originalBeforeRender
			if ( this.line.onAfterRender === this._afterRenderHook ) this.line.onAfterRender = this._originalAfterRender
		}
		if ( this.line ) this.line.frustumCulled = this._originalFrustumCulled
		this._resources = null
		this._readback = null
		this.prepared = false
		attachedLines.delete( this.line )
		this.system?._handles.delete( this )
	}
}

/**
 * Native-WebGPU chunk culling for opaque indexed MeshLine billboard and
 * surface geometries. The public API intentionally fails open: unsupported
 * backends, invalid bounds, stale topology, extra cameras, and capacity limits
 * render the complete source index instead of suppressing geometry.
 *
 * `chunkSize` is measured in triangles. The first render/compile of each line
 * draws a full CPU copy once so Three allocates the compacted buffer with both
 * INDEX and STORAGE usage before compute writes it.
 */
export class MeshLineCullingSystem {
	static attach( renderer, scene, options = {} ) {
		if ( isObject( renderer ) && isObject( scene ) ) {
			let byScene = systems.get( renderer )
			if ( !byScene ) {
				byScene = new WeakMap()
				systems.set( renderer, byScene )
			}
			const existing = byScene.get( scene )
			if ( existing && !existing.disposed ) {
				if ( 'cullCamera' in options ) existing.cullCamera = options.cullCamera?.isCamera === true ? options.cullCamera : null
				return existing
			}
			const system = new MeshLineCullingSystem( renderer, scene, options )
			byScene.set( scene, system )
			return system
		}
		return new MeshLineCullingSystem( renderer, scene, options )
	}

	static preparePipelines( rendererOrDevice ) {
		const device = rendererOrDevice?.backend?.device ?? rendererOrDevice
		return warmCullDevicePipelines( device )
	}

	constructor( renderer, scene, options = {} ) {
		this.renderer = renderer
		this.scene = scene
		this.cullCamera = options.cullCamera?.isCamera === true ? options.cullCamera : null
		this.options = {
			mode: normalizeMode( options.mode ),
			autoUpdate: options.autoUpdate !== false,
			fallback: normalizeFallback( options.fallback ),
			chunkSize: finitePositiveInteger( options.chunkSize, DEFAULT_CHUNK_SIZE ),
			maxChunks: finitePositiveInteger( options.maxChunks, DEFAULT_MAX_CHUNKS ),
			maxIndices: finitePositiveInteger( options.maxIndices, DEFAULT_MAX_INDICES ),
			minChunks: finiteNonNegativeInteger( options.minChunks, DEFAULT_MIN_CHUNKS ),
			minIndices: finiteNonNegativeInteger( options.minIndices, DEFAULT_MIN_INDICES ),
		}
		this.disposed = false
		this.lastError = null
		this._handles = new Set()
		this._frustum = new Frustum()
		this._projectionView = new Matrix4()
		this._preparedProjection = new Matrix4()
		this._preparedView = new Matrix4()
		this._preparedCamera = null
		this._preparedCoordinateSystem = null
		this._preparedReversedDepth = null
		this._computeNodes = []
		this._preparedHandles = []
		this._originalSceneBeforeRender = scene?.onBeforeRender
		this._originalSceneAfterRender = scene?.onAfterRender
		this._sceneRenderDepth = 0
		this._depthResetQueued = false
		this._depthResetTask = () => {
			this._sceneRenderDepth = 0
			this._depthResetQueued = false
		}
		warmCullDevicePipelines( renderer?.backend?.device )
		this._installSceneHooks()
	}

	get isNativeWebGPU() {
		return !!(
			this.renderer?.isWebGPURenderer === true &&
			this.renderer?.backend?.isWebGPUBackend === true &&
			typeof this.renderer?.compute === 'function'
		)
	}

	get backendReason() {
		if ( this.isNativeWebGPU ) return 'native WebGPU available'
		return this.options.mode === 'webgpu'
			? 'native WebGPU was requested but is unavailable; drawing all'
			: 'native WebGPU is unavailable; using the configured fallback'
	}

	get size() {
		return this._handles.size
	}

	_installSceneHooks() {
		if ( !this.scene ) return
		const system = this
		this._sceneBeforeRenderLink = { previous: this._originalSceneBeforeRender }
		this._sceneAfterRenderLink = { previous: this._originalSceneAfterRender }
		this._sceneBeforeRenderHook = function ( renderer, scene, camera, renderTarget ) {
			const previous = system._sceneBeforeRenderLink.previous
			if ( renderer !== system.renderer ) {
				if ( typeof previous === 'function' ) return previous.call( this, renderer, scene, camera, renderTarget )
				return
			}
			system._sceneRenderDepth++
			system._queueDepthReset()
			try {
				let result
				if ( typeof previous === 'function' ) result = previous.call( this, renderer, scene, camera, renderTarget )
				if ( system._sceneRenderDepth === 1 ) {
					const cullCamera = system.cullCamera?.isCamera === true ? system.cullCamera : camera
					if ( system.options.autoUpdate ) system._updateSync( cullCamera )
					else system._enforceFallbackPolicies()
				} else {
					system._enforceFallbackPolicies()
				}
				return result
			} catch ( error ) {
				system._sceneRenderDepth = Math.max( 0, system._sceneRenderDepth - 1 )
				throw error
			}
		}
		this._sceneAfterRenderHook = function ( renderer, scene, camera, renderTarget ) {
			const previous = system._sceneAfterRenderLink.previous
			if ( renderer !== system.renderer ) {
				if ( typeof previous === 'function' ) return previous.call( this, renderer, scene, camera, renderTarget )
				return
			}
			try {
				if ( system._sceneRenderDepth === 1 ) system._restoreLeakedSnapshots()
				if ( typeof previous === 'function' ) return previous.call( this, renderer, scene, camera, renderTarget )
			} finally {
				system._sceneRenderDepth = Math.max( 0, system._sceneRenderDepth - 1 )
			}
		}
		this._sceneBeforeRenderHook[sceneHookLink] = this._sceneBeforeRenderLink
		this._sceneAfterRenderHook[sceneHookLink] = this._sceneAfterRenderLink
		this.scene.onBeforeRender = this._sceneBeforeRenderHook
		this.scene.onAfterRender = this._sceneAfterRenderHook
	}

	_queueDepthReset() {
		if ( this._depthResetQueued ) return
		this._depthResetQueued = true
		queueMicrotask( this._depthResetTask )
	}

	_isSafeRenderPass() {
		return this._sceneRenderDepth <= 1
	}

	add( line, options = {} ) {
		if ( this.disposed || !isObject( line ) ) return null
		const existing = attachedLines.get( line )
		if ( existing && !existing.removed ) return existing
		const handle = new MeshLineCullingHandle( this, line, {
			...options,
			chunkSize: finitePositiveInteger( options.chunkSize, this.options.chunkSize ),
		} )
		this._handles.add( handle )
		attachedLines.set( line, handle )
		return handle
	}

	remove( lineOrHandle ) {
		const handle = lineOrHandle instanceof MeshLineCullingHandle ? lineOrHandle : attachedLines.get( lineOrHandle )
		if ( handle?.system === this ) handle.remove()
	}

	async warmupAsync( camera = this.cullCamera ) {
		if ( this.disposed ) return false
		try {
			if ( typeof this.renderer?.init === 'function' && this.renderer?._initialized === false ) {
				await this.renderer.init()
			}
			const cullWarmup = warmCullDevicePipelines( this.renderer?.backend?.device )
			if ( typeof this.renderer?.compileAsync === 'function' && this.scene && camera?.isCamera ) {
				await Promise.all( [
					this.renderer.compileAsync( this.scene, camera ),
					cullWarmup,
				] )
			} else if ( cullWarmup ) {
				await cullWarmup
			}
			for ( const handle of this._handles ) {
				if ( typeof handle.line?.ensureBuilt === 'function' ) handle.line.ensureBuilt()
				if ( !handle.enabled || handle.warmedUp ) continue
				if ( !handle._syncDynamicData() ) continue
				if ( typeof this.renderer?._attributes?.update === 'function' ) {
					this.renderer._attributes.update( handle._resources.outputAttribute, ATTR_TYPE_INDEX )
					this.renderer._attributes.update( handle._resources.indirectAttribute, ATTR_TYPE_INDIRECT )
					handle.warmedUp = true
					handle._warmBackend = this.renderer?.backend ?? null
					handle._warmDevice = this.renderer?.backend?.device ?? null
					handle.reason = 'ready for compute update'
				}
			}
			return true
		} catch ( error ) {
			this._failOpen( 'renderer warm-up failed', error )
			return false
		}
	}

	async update( camera = this.cullCamera ) {
		if ( this.disposed ) return false
		try {
			if ( typeof this.renderer?.init === 'function' ) await this.renderer.init()
			return this._updateSync( camera )
		} catch ( error ) {
			this._failOpen( 'renderer initialization failed', error )
			return false
		}
	}

	async updateAsync( camera = this.cullCamera ) {
		if ( this.disposed ) return false
		try {
			if ( typeof this.renderer?.init === 'function' && this.renderer?._initialized === false ) {
				await this.renderer.init()
			}
			if ( this._canUseRawCompute() ) {
				const pass = this._prepareUpdatePass( camera, true )
				if ( typeof pass === 'boolean' ) return pass
				const pipelines = await getCullDevicePipelinesAsync( this.renderer.backend.device )
				if ( this._dispatchRawCompute( pass.preparedHandles, pipelines ) ) {
					return this._commitPreparedPass( camera, pass.preparedHandles )
				}
				const fallbackNodes = this._collectComputeNodes( pass.preparedHandles )
				if ( typeof this.renderer?.computeAsync === 'function' ) {
					await this.renderer.computeAsync( fallbackNodes )
				} else {
					this.renderer.compute( fallbackNodes )
				}
				return this._commitPreparedPass( camera, pass.preparedHandles )
			}
			if ( typeof this.renderer?.computeAsync !== 'function' ) {
				return this._updateSync( camera )
			}
			const pass = this._prepareUpdatePass( camera )
			if ( typeof pass === 'boolean' ) return pass
			await this.renderer.computeAsync( pass.computeNodes )
			return this._commitPreparedPass( camera, pass.preparedHandles )
		} catch ( error ) {
			this._failOpen( 'compute dispatch failed', error )
			return false
		}
	}

	_canUseRawCompute() {
		const renderer = this.renderer
		const backend = renderer?.backend
		const device = backend?.device
		return !!(
			this.isNativeWebGPU &&
			renderer?._initialized !== false &&
			!backend?.trackTimestamp &&
			typeof device?.createShaderModule === 'function' &&
			typeof device?.createComputePipeline === 'function' &&
			typeof device?.createBindGroupLayout === 'function' &&
			typeof device?.createPipelineLayout === 'function' &&
			typeof device?.createBindGroup === 'function' &&
			typeof device?.createBuffer === 'function' &&
			typeof device?.createCommandEncoder === 'function' &&
			typeof device?.queue?.writeBuffer === 'function' &&
			typeof device?.queue?.submit === 'function' &&
			typeof backend?.get === 'function' &&
			typeof renderer?._attributes?.update === 'function'
		)
	}

	_collectComputeNodes( preparedHandles ) {
		const computeNodes = this._computeNodes
		computeNodes.length = 0
		for ( const handle of preparedHandles ) {
			computeNodes.push( handle._resources.resetNode, handle._resources.cullNode )
			if ( handle._resources.copyNode ) computeNodes.push( handle._resources.copyNode )
		}
		return computeNodes
	}

	_dispatchRawCompute( preparedHandles, pipelines ) {
		const renderer = this.renderer
		const device = renderer.backend.device
		const deviceState = ensureCullDeviceState( device )
		const bindGroups = []
		for ( let i = 0; i < preparedHandles.length; i++ ) {
			const bindGroup = preparedHandles[i]._prepareRawBindGroup( renderer, deviceState )
			if ( !bindGroup ) return false
			bindGroups.push( bindGroup )
		}

		const encoder = device.createCommandEncoder( { label: 'meshline-cull-encoder' } )
		const pass = encoder.beginComputePass( { label: 'meshline-cull-pass' } )
		let currentPipeline = null
		const setPipeline = pipeline => {
			if ( currentPipeline === pipeline ) return
			pass.setPipeline( pipeline )
			currentPipeline = pipeline
		}

		for ( let i = 0; i < preparedHandles.length; i++ ) {
			const handle = preparedHandles[i]
			const { cooperativeCopy } = handle._resources
			const cullGroups = Math.ceil( handle.chunkCount / CULL_WORKGROUP_SIZE )
			pass.setBindGroup( 0, bindGroups[i] )
			setPipeline( pipelines.reset )
			pass.dispatchWorkgroups( 1 )
			if ( cooperativeCopy ) {
				setPipeline( pipelines.cullReserve )
				pass.dispatchWorkgroups( cullGroups )
				setPipeline( pipelines.copyCoop )
				pass.dispatchWorkgroups( handle.chunkCount )
			} else {
				setPipeline( pipelines.cullInline )
				pass.dispatchWorkgroups( cullGroups )
			}
		}

		pass.end()
		device.queue.submit( [encoder.finish()] )

		const info = renderer.info
		if ( info ) {
			if ( typeof info.calls === 'number' ) info.calls++
			if ( info.compute ) {
				if ( typeof info.compute.calls === 'number' ) info.compute.calls++
				if ( typeof info.compute.frameCalls === 'number' ) info.compute.frameCalls++
			}
		}
		return true
	}

	_prepareUpdatePass( camera, rawOnly = false ) {
		if ( this.disposed ) return false
		this._enforceFallbackPolicies()
		if ( !this.isNativeWebGPU ) {
			this._preparedCamera = null
			return false
		}
		if ( !camera?.isCamera || camera.isArrayCamera === true ) {
			this._preparedCamera = null
			for ( const handle of this._handles ) handle._transient( 'unsupported or array camera; drawing all' )
			return false
		}

		camera.updateWorldMatrix?.( true, false )
		if ( camera.far !== undefined && !Number.isFinite( camera.far ) ) return this._failOpen( 'camera far plane is not finite' )
		if ( !matrixIsFinite( camera.projectionMatrix ) || !matrixIsFinite( camera.matrixWorldInverse ) ) return this._failOpen( 'camera matrices are not finite' )
		this._projectionView.multiplyMatrices( camera.projectionMatrix, camera.matrixWorldInverse )
		this._frustum.setFromProjectionMatrix( this._projectionView, camera.coordinateSystem, camera.reversedDepth )
		if ( !this._frustum.planes.every( planeIsFinite ) ) return this._failOpen( 'frustum planes are not finite' )
		const computeNodes = this._computeNodes
		const preparedHandles = this._preparedHandles
		computeNodes.length = 0
		preparedHandles.length = 0
		let retainedPrepared = false

		for ( const handle of this._handles ) {
			if ( !handle.enabled || !handle.warmedUp || !handle._hasCurrentDevice() ) continue
			if ( !handle._syncDynamicData() ) continue
			if ( handle._isPreparedFor( camera ) ) {
				retainedPrepared = true
				continue
			}
			if ( !handle._updateLocalPlanes( this._frustum.planes ) ) {
				handle._transient( 'local frustum planes are not finite; drawing all' )
				continue
			}
			if ( !rawOnly ) {
				computeNodes.push( handle._resources.resetNode, handle._resources.cullNode )
				if ( handle._resources.copyNode ) computeNodes.push( handle._resources.copyNode )
			}
			preparedHandles.push( handle )
		}

		if ( preparedHandles.length === 0 ) {
			return retainedPrepared
		}

		return { computeNodes, preparedHandles }
	}

	_commitPreparedPass( camera, preparedHandles ) {
		this._preparedCamera = camera
		this._preparedProjection.copy( camera.projectionMatrix )
		this._preparedView.copy( camera.matrixWorldInverse )
		this._preparedCoordinateSystem = camera.coordinateSystem
		this._preparedReversedDepth = camera.reversedDepth
		for ( const handle of preparedHandles ) handle._markPrepared()
		this.lastError = null
		return true
	}

	_updateSync( camera ) {
		try {
			const useRaw = this._canUseRawCompute()
			const pass = this._prepareUpdatePass( camera, useRaw )
			if ( typeof pass === 'boolean' ) return pass

			if ( useRaw ) {
				const pipelines = getCullDevicePipelinesSync( this.renderer.backend.device )
				if ( this._dispatchRawCompute( pass.preparedHandles, pipelines ) ) {
					return this._commitPreparedPass( camera, pass.preparedHandles )
				}
				this._collectComputeNodes( pass.preparedHandles )
			}

			const result = this.renderer.compute( pass.computeNodes )
			if ( result?.catch ) {
				result.catch( error => this._failOpen( 'asynchronous compute dispatch failed', error ) )
				this._preparedCamera = null
				return false
			}
			return this._commitPreparedPass( camera, pass.preparedHandles )
		} catch ( error ) {
			this._failOpen( 'compute dispatch failed', error )
			return false
		}
	}

	_isPreparedCamera( camera ) {
		return camera === this._preparedCamera &&
			matrixEquals( camera?.projectionMatrix, this._preparedProjection ) &&
			matrixEquals( camera?.matrixWorldInverse, this._preparedView ) &&
			camera?.coordinateSystem === this._preparedCoordinateSystem &&
			camera?.reversedDepth === this._preparedReversedDepth
	}

	_enforceFallbackPolicies() {
		for ( const handle of this._handles ) handle._enforceFrustumPolicy()
	}

	_restoreLeakedSnapshots() {
		for ( const handle of this._handles ) handle._restoreAllSnapshots()
	}

	_failOpen( reason, error = null ) {
		this._preparedCamera = null
		this.lastError = error
		for ( const handle of this._handles ) {
			handle.prepared = false
			handle.reason = `${reason}; drawing all`
			handle.lastError = error
		}
		return false
	}

	dispose() {
		if ( this.disposed ) return
		this.disposed = true
		for ( const handle of Array.from( this._handles ) ) handle.remove()
		if ( this.scene ) {
			this.scene.onBeforeRender = unlinkOwnedHook( this.scene.onBeforeRender, this._sceneBeforeRenderHook, this._sceneBeforeRenderLink?.previous )
			this.scene.onAfterRender = unlinkOwnedHook( this.scene.onAfterRender, this._sceneAfterRenderHook, this._sceneAfterRenderLink?.previous )
		}
		const byScene = isObject( this.renderer ) ? systems.get( this.renderer ) : null
		byScene?.delete?.( this.scene )
		this.cullCamera = null
		this._preparedCamera = null
	}
}

export default MeshLineCullingSystem
