import { assign, attribute, cameraNear, cameraProjectionMatrix, cameraWorldMatrix, dFdx, dFdy, Discard, dot, float, Fn, fract, If, instanceIndex, inverseSqrt, max, min, mix, modelViewMatrix, modelWorldMatrixInverse, nodeObject, normalView, normalWorld, positionGeometry, positionLocal, positionPrevious, positionWorld, smoothstep, step, texture, uint, uniform, uv, varying, varyingProperty, vec2, vec3, vec4, vertexIndex } from 'three/tsl'
import { Color, DoubleSide, Matrix4, MeshBasicNodeMaterial, Node, NodeUpdateType, NormalBlending, Vector2 } from 'three/webgpu'

import { getDirectSnapStorage } from './positions/storagePositions.js'

// Split a parameter list at top-level commas, respecting nested (), [], {}.
function splitTopLevelParams( source, open, close ) {
	const params = []
	let depth = 0
	let start = open + 1
	for ( let i = open; i <= close; i++ ) {
		const char = source[i]
		if ( char === '(' || char === '[' || char === '{' ) {
			depth++
		} else if ( char === ')' || char === ']' || char === '}' ) {
			if ( --depth > 0 ) continue
			const last = source.slice( start, i ).trim()
			if ( last ) params.push( last )
			return params
		} else if ( char === ',' && depth === 1 ) {
			params.push( source.slice( start, i ).trim() )
			start = i + 1
		}
	}
	return null
}

// The parameter list of a function as written, or null when unreadable.
export function parameterList( fn ) {
	const source = Function.prototype.toString.call( fn )
	const open = source.indexOf( '(' )
	const arrow = source.indexOf( '=>' )
	if ( arrow !== -1 && ( open === -1 || arrow < open ) ) return [source.slice( 0, arrow ).replace( /^async\s+/, '' ).trim()]
	if ( open === -1 ) return null
	return splitTopLevelParams( source, open, source.length - 1 )
}

// A TSL Fn passes its function one array holding every argument, so
// `Fn( ( color, progress ) => … )` gets that array as `color`. Plain functions
// receive the hook arguments one by one and need no Fn.
const _checkedHooks = new WeakSet()
const ARGUMENT_ARRAY_NAMES = /^(_ref\d*|inputs?|args|params|parameters|values)$/
export function checkHook( name, hook ) {
	const jsFunc = hook?.shaderNode?.jsFunc
	if ( typeof jsFunc !== 'function' || _checkedHooks.has( jsFunc ) ) return
	_checkedHooks.add( jsFunc )
	const params = parameterList( jsFunc )
	const first = params?.[0]
	if ( !first || first[0] === '[' || first[0] === '{' || ARGUMENT_ARRAY_NAMES.test( first ) ) return
	const list = params.join( ', ' )
	console.warn(
		`MeshLine: ${name} is Fn( ( ${list} ) => … ), but a TSL Fn receives the hook arguments as one array, ` +
		`so ${first} is that array. Write Fn( ( [${list}] ) => … ), or pass a plain function ( ${list} ) => … without Fn.`
	)
}

function effectiveHookParams( fn ) {
	const isTSLFn = !!fn?.shaderNode
	const jsFunc = isTSLFn ? fn.shaderNode.jsFunc : fn
	if ( typeof jsFunc !== 'function' ) return null
	const source = Function.prototype.toString.call( jsFunc )
	if ( /\barguments\b/.test( source ) ) return null
	const params = parameterList( jsFunc )
	if ( !params ) return null
	if ( !isTSLFn ) return { params, source, isTSLFn }
	const first = params[0]
	if ( !first || !first.startsWith( '[' ) || !first.endsWith( ']' ) ) return null
	const inner = splitTopLevelParams( first, 0, first.length - 1 )
	return inner ? { params: inner, source, isTSLFn } : null
}

// Conservative parameter-presence check for plain functions and destructured TSL Fn hooks.
export function hookUsesParam( fn, index ) {
	const info = effectiveHookParams( fn )
	if ( !info ) return true
	const { params } = info
	const end = Math.min( index + 1, params.length )
	for ( let i = 0; i < end; i++ ) {
		if ( params[i].startsWith( '...' ) ) return true
	}
	return index < params.length && params[index].trim() !== ''
}

// Conservative body-read check for plain functions (`Fn` dead-code is pruned by TSL).
export function hookReadsParam( fn, index ) {
	const info = effectiveHookParams( fn )
	if ( !info ) return true
	if ( info.isTSLFn ) return hookUsesParam( fn, index )
	const { params, source } = info
	const end = Math.min( index + 1, params.length )
	for ( let i = 0; i < end; i++ ) {
		if ( params[i].startsWith( '...' ) ) return true
	}
	if ( index >= params.length ) return false
	const raw = params[index].trim()
	if ( !raw ) return false
	const name = raw.split( '=' )[0].trim()
	if ( !/^[A-Za-z_$][\w$]*$/.test( name ) ) return true
	const arrow = source.indexOf( '=>' )
	const bodyStart = arrow !== -1 ? arrow + 2 : source.indexOf( '{' )
	if ( bodyStart === -1 ) return true
	const body = source.slice( bodyStart )
	return new RegExp( `\\b${name}\\b` ).test( body )
}

const DEFAULT_MITER_LIMIT = 4

// Shared shader graphs. Three builds one node graph per program cache key and
// reuses it for every object whose key matches. A line's key describes the
// structure of its shader only, so lines that differ in color, width, opacity,
// dash numbers or resolution share one build instead of repeating it per line.
//
// Value uniforms the material owns, read through `drawnValue()` so the shared
// graph draws each line with its own values.
const VALUE_SLOTS = ['resolution', 'lineWidth', 'color', 'dpr', 'gradient', 'opacity', 'mapOffset', 'repeat', 'dashCount', 'dashRatio', 'dashOffset', '_miterThreshold']
// Hooks are part of the structure: lines share a graph when they pass the same function.
const GRAPH_HOOKS = ['gpuPositionNode', 'positionFn', 'previousFn', 'nextFn', 'widthFn', 'normalFn', 'colorFn', 'gradientFn', 'opacityFn', 'dashFn', 'uvFn', 'vertexFn', 'fragmentColorFn', 'fragmentAlphaFn', 'discardFn']
// Node properties the key describes itself, or that only a build writes.
const KEYED_NODE_PROPERTIES = new Set( [...VALUE_SLOTS, 'map', 'alphaMap', 'vertexNode', 'colorNode', 'opacityNode', 'castShadowPositionNode', 'maskShadowNode'] )

const identities = new WeakMap()
let identityCount = 0
const identityOf = value => {
	if ( value == null ) return 0
	if ( typeof value !== 'object' && typeof value !== 'function' ) return `=${value}`
	if ( !identities.has( value ) ) identities.set( value, ++identityCount )
	return identities.get( value )
}

// A plain value holder can be read per drawn line. A node with its own update,
// or any other node assigned in its place, has to stay in the graph itself.
const isValueUniform = node => node?.isUniformNode === true && node.isTextureNode !== true && node.updateType === NodeUpdateType.NONE && node.value != null

// Shadow passes draw with three's override material, so fall back to the object's own.
const drawnMaterial = frame => frame.material?.isMeshLineNodeMaterial ? frame.material : frame.object.material

// Dedicated monomorphic property readers keep per-object uniform updates on V8
// inline caches instead of a megamorphic computed `material[name]` lookup.
const DRAWN_GETTERS = {
	resolution: frame => drawnMaterial( frame )?.resolution?.value,
	lineWidth: frame => drawnMaterial( frame )?.lineWidth?.value,
	color: frame => drawnMaterial( frame )?.color?.value,
	dpr: frame => drawnMaterial( frame )?.dpr?.value,
	gradient: frame => drawnMaterial( frame )?.gradient?.value,
	opacity: frame => drawnMaterial( frame )?.opacity?.value,
	mapOffset: frame => drawnMaterial( frame )?.mapOffset?.value,
	repeat: frame => drawnMaterial( frame )?.repeat?.value,
	dashCount: frame => drawnMaterial( frame )?.dashCount?.value,
	dashRatio: frame => drawnMaterial( frame )?.dashRatio?.value,
	dashOffset: frame => drawnMaterial( frame )?.dashOffset?.value,
	_miterThreshold: frame => drawnMaterial( frame )?._miterThreshold?.value,
}

const drawnValue = ( name, source ) => uniform( source.value, source.nodeType ?? undefined )
	.onObjectUpdate( DRAWN_GETTERS[name] ?? ( frame => drawnMaterial( frame )?.[name]?.value ) )

// The uniform's shader type, without a builder to ask.
const valueTypeOf = ( { nodeType, value } ) => nodeType
	?? ( value.isColor ? 'color' : value.isVector2 ? 'vec2' : value.isVector3 ? 'vec3' : value.isVector4 ? 'vec4' : typeof value )
const MAX_MITER_LIMIT = 1e6
// Aspect-corrected NDC is already post-projection. A 1e-4 cutoff is roughly
// 0.04 CSS pixels on a 720px viewport and incorrectly classifies valid dense
// path segments as degenerate. Keep only a Float32-scale guard here: exact
// duplicate projections still take the finite fallback, while subpixel
// segments retain their real direction and stay connected.
export const SCREEN_DIRECTION_EPSILON = 1e-7
export const SCREEN_REVERSAL_DOT_THRESHOLD = Math.fround( -Math.cos( Math.PI / 180 ) )

const sanitizeMiterLimit = value => {
	const limit = Number( value ?? DEFAULT_MITER_LIMIT )
	if ( !Number.isFinite( limit ) ) return DEFAULT_MITER_LIMIT
	return Math.max( 1, Math.min( limit, MAX_MITER_LIMIT ) )
}

// Map a clip-space vec4 into aspect-corrected NDC (xy/w with the X axis
// stretched by aspect). Directions measured in this space correspond 1:1 to
// screen-pixel directions — they're what the miter math consumes.
let fix = null
let aSide = null
let aProgress = null
let aColor = null
let aWidth = null
let aEndpoint = null
let vColor = null
// View-space depth of the emitted vertex, read by scene fog (see setupShaders).
let vViewZ = null
// View-space perpendicular direction (xy) and world/view half-width (z) for
// reconstructing a 3D tube normal and surface position on shadow-receiving lines.
let vShadowTube = null
let indexedOutgoing = null
let encodedOutgoing = null
let vAa = null
let vFoldFrame = null
let vFoldEnds = null
let vFoldSplit = null
let exactFoldCoverageFn = null
const _mvScratch = new Matrix4()
let mvpMatrixNode = null
let mvMatrixNode = null

let aJoinRole = null
let vertexSide = null
let hasJoinRole = null
let encodedSide = null

const ensureJoinSideNodes = () => {
	if ( vertexSide !== null ) return
	aJoinRole = attribute( 'joinRole', 'float' )
	vertexSide = float( 1 ).sub( float( vertexIndex.bitAnd( uint( 1 ) ) ).mul( 2 ) )
	hasJoinRole = step( float( 0.5 ), aJoinRole.abs() )
	encodedSide = mix(
		vertexSide,
		float( 3 ).sub( aJoinRole.abs().mul( 2 ) ),
		hasJoinRole
	)
}

class JoinSideNode extends Node {

	static get type() {
		return 'MeshLineJoinSideNode'
	}

	constructor() {
		super( 'float' )
	}

	setup( builder ) {
		ensureJoinSideNodes()
		return builder.material?._proceduralIndexed ? vertexSide : encodedSide
	}

}

// Normalized stroke coordinate, after rreusser/webgpu-instanced-lines' `lineCoord`.
//   x: signed position inside an end cap. The billboard profile emits no cap
//      topology, so it is a compile-time zero today and is reserved for caps.
//   y: normalized position across the emitted cross-section. -1 and +1 land
//      exactly on the two silhouette edges, 0 on the mid-line between them.
// It is a silhouette coordinate, not a distance. The emitted edge sits at
// `lineWidth / 2` only on a straight run; at a bend of deviation a the miter
// pushes it to `lineWidth / ( 2 cos( a / 2 ) )`, bounded by the miter limit, and
// past that limit it falls back to `lineWidth / 2`. So do not read
// `lineCoord.y` as "signed distance in half-widths". `y` is also
// the mid-line rather than the centerline whenever a `widthFn`/`normalFn`
// hook makes the cross-section asymmetric — both receive `side`.
export const lineCoord = vec2( float( 0 ), varying( nodeObject( new JoinSideNode() ), 'vLineCoord' ) )

// Half a device pixel of outward padding, so an antialiased edge has real
// geometry to fade across instead of eroding the stroke it is smoothing.
const AA_EDGE_PADDING_PX = 0.5
// Never emit a stroke narrower than one device pixel: a sub-pixel quad misses
// most pixel centers and drops out in bands. Below that width the fade is
// carried by `vAaCoverage` instead of by the geometry.
const AA_MINIMUM_HALF_PX = 0.5

// Folded joins. A smooth 3D curve seen along its tangent projects to a sharp
// screen turn, where a miter would spike far past the stroke. Those joins are
// clipped to the round silhouette a tube would have: past either end of a body
// quad, the fragment keeps only a disc of `factor * radius` around that end.
//
// A body quad joins one point's outgoing row (end A) to the next point's
// incoming row (end B); both rows see A and B, so they agree on the segment
// frame. xy: this vertex's position in that frame (origin A, x along A->B,
// y across, device pixels) times clip w; z: clip w; w: |AB| in pixels. All of
// it is affine in clip coordinates, so xy / z in the fragment is the exact
// screen-linear position whatever the viewport, scissor, pixel ratio, render
// target or `vertexFn`.
//
// vFoldEnds — x: 1 on the outgoing row, 0 on the incoming row. y, z: the clip
// factor of end A and end B premultiplied by x and 1 - x. A row only knows its
// own joint, but both products interpolate with the same weights as x, so the
// fragment recovers each row's own factor exactly by division. 0 means that end
// is not clipped. w: this vertex's stroke radius in device pixels.
//
// vFoldSplit — Where both rows of a joint split apart, each keeps its side of
// the bisector (normal in the segment frame; xy at A, zw at B, zero from the
// other row).
const ensureMaterialNodes = () => {
	if ( fix !== null ) return
	ensureJoinSideNodes()
	fix = Fn( ( [i_immutable, aspect_immutable] ) => {
		const aspect = float( aspect_immutable )
		const i = vec4( i_immutable )
		// A centerline point can touch/cross the camera plane before raster clipping.
		// Keep the shader finite there; exact segment trimming needs variable segment
		// topology, but a signed epsilon prevents NaN/Inf from contaminating the join.
		const signedEpsilon = mix( float( -1e-6 ), float( 1e-6 ), step( float( 0 ), i.w ) )
		const invSafeW = float( 1 ).div( mix( signedEpsilon, i.w, step( float( 1e-6 ), i.w.abs() ) ) )
		return vec2( i.x.mul( aspect ), i.y ).mul( invSafeW )
	} ).setLayout( {
		name: 'fix', type: 'vec2', inputs: [
			{ name: 'i', type: 'vec4' },
			{ name: 'aspect', type: 'float' }
		]
	} )
	aSide = attribute( 'side', 'float' )
	aProgress = attribute( 'progress', 'float' )
	aColor = attribute( 'vertexColor', 'vec3' )
	aWidth = attribute( 'width', 'float' )
	aEndpoint ||= attribute( 'endpoint', 'vec4' )
	vColor = varyingProperty( 'vec4', 'vColor' )
	vViewZ = varyingProperty( 'float', 'vViewZ' )
	vShadowTube = varyingProperty( 'vec3', 'vShadowTube' )
	// Billboard geometry stores [incoming+, incoming-, outgoing+, outgoing-] for
	// every logical point. The sign owns the incident body and the magnitude owns
	// the side, so both survive BufferGeometry.toNonIndexed(). A missing attribute
	// reads as zero, retaining the old indexed-geometry fallback.
	indexedOutgoing = float( vertexIndex.bitAnd( uint( 2 ) ) ).mul( 0.5 )
	encodedOutgoing = mix(
		indexedOutgoing,
		step( float( 0 ), aJoinRole ),
		hasJoinRole
	)
	vAa = varyingProperty( 'vec2', 'vAa' )
	vFoldFrame = varyingProperty( 'vec4', 'vFoldFrame' )
	vFoldEnds = varyingProperty( 'vec4', 'vFoldEnds' )
	vFoldSplit = varyingProperty( 'vec4', 'vFoldSplit' )
	mvpMatrixNode = uniform( new Matrix4() ).onObjectUpdate( ( { object, camera }, self ) => {
		if ( !object || !camera ) return self.value
		_mvScratch.multiplyMatrices( camera.matrixWorldInverse, object.matrixWorld )
		return self.value.multiplyMatrices( camera.projectionMatrix, _mvScratch )
	} )
	mvMatrixNode = uniform( new Matrix4() ).onObjectUpdate( ( { object, camera }, self ) => {
		if ( !object || !camera ) return self.value
		return self.value.multiplyMatrices( camera.matrixWorldInverse, object.matrixWorld )
	} )
	exactFoldCoverageFn = Fn( () => {
		const coverage = float( 1 ).toVar( 'foldCoverage' )
		// Quads whose two ends are both unclipped skip the rest as a whole.
		If( max( vFoldEnds.y, vFoldEnds.z ).greaterThan( 0 ), () => {
			const inverseW = float( 1 ).div( vFoldFrame.z )
			const along = vFoldFrame.x.mul( inverseW ).toVar( 'foldAlongPx' )
			const across = vFoldFrame.y.mul( inverseW ).toVar( 'foldAcrossPx' )
			const segmentLength = vFoldFrame.w
			const startWeight = vFoldEnds.x
			const endWeight = float( 1 ).sub( startWeight )
			const beyondStart = along.lessThan( 0 )
				.and( startWeight.greaterThan( 1e-6 ) )
				.and( vFoldEnds.y.greaterThan( startWeight.mul( 0.5 ) ) )
				.toVar( 'foldBeyondStart' )
			const beyondEnd = along.greaterThan( segmentLength )
				.and( endWeight.greaterThan( 1e-6 ) )
				.and( vFoldEnds.z.greaterThan( endWeight.mul( 0.5 ) ) )
			If( beyondStart.or( beyondEnd ), () => {
				const startMask = float( beyondStart )
				const offset = vec2( along.sub( segmentLength.mul( float( 1 ).sub( startMask ) ) ), across )
				const activeFactor = mix( vFoldEnds.z, vFoldEnds.y, startMask ).div( mix( endWeight, startWeight, startMask ) )
				const radius = vFoldEnds.w.mul( activeFactor )
				// The pixel centre sits half a pixel inside a pixel the edge touches.
				const disc = radius.sub( offset.length() ).add( 0.5 ).clamp( 0, 1 )
				const splitNormal = mix( vFoldSplit.zw, vFoldSplit.xy, startMask )
				coverage.assign( disc.mul( step( float( 0 ), dot( offset, splitNormal ) ) ) )
			} )
		} )
		return coverage
	} )
}
// A mitered tip that pokes out less than this is left alone.
const FOLD_TOLERANCE_PX = 0.5
// Screen folds are rounded where the curve itself turns gently in 3D (under
// 15 degrees per point); corners that turn by 30 degrees or more are authored
// and keep their miter. The weight depends only on the path, never on the
// camera, so a corner does not pop while orbiting.
const FOLD_COS_SMOOTH = Math.cos( Math.PI / 12 )
const FOLD_COS_AUTHORED = Math.cos( Math.PI / 6 )
// Split rows reach past the joint by this much more than the disc they cover.
const FOLD_EXTENSION_PADDING_PX = 1

// Smooth-curve miter limit in the default geometry mode: past it a projected
// fold splits into butt ends plus an overlap instead of growing a spike.
const FOLD_SMOOTH_LIMIT = 1.25

// How projected folds are handled:
// - 'geometry' (default): vertex placement only. No discard, no extra varyings,
//   so the fragment stage and its early depth/hidden-surface removal are
//   untouched. A fold deviates from the round silhouette by at most ~0.4 of the
//   half width (square-ish overlap corners) instead of spiking up to the limit.
// - 'exact': the fragment clips folds to the exact round silhouette. It needs a
//   discard, which tile-based GPUs pay for across the whole draw.
// - 'off': the plain miter/butt path.
// Only lines with an interior joint can fold, so a one-segment GPU line such as
// a laser always keeps the plain shader. Wireframe is checked when the shader is
// built, since it can be toggled on a live material.
const resolveFoldMode = options => {
	const join = typeof options.join === 'string' ? { type: options.join } : ( options.join ?? {} )
	if ( join.fold === false || join.type === 'bevel' ) return 'off'
	if ( options.previousFn || options.nextFn ) return 'off'
	const closed = Array.isArray( options.closed ) ? options.closed.some( Boolean ) : options.closed === true
	if ( options.gpuPositionNode && !closed && ( options.segments ?? 1 ) <= 1 ) return 'off'
	return join.fold === 'exact' || join.type === 'round' ? 'exact' : 'geometry'
}

// A line placed by `positionFn` or `gpuPositionNode`, or drawn from
// MeshLineGPUPath's point buffer, has a centerline that its geometry's
// `position` attribute is only a template for. Three derives
// `positionLocal`, `positionWorld` and the vertex-stage `positionView` (hardware
// clip distances) from that attribute, at the top of the vertex stage, and pairs
// `positionLocal` with `positionPrevious` in motion vectors. This node runs there
// and points both at the placed centerline instead, each only in builds that
// read it: setup and analyze have registered every reader's varying by the time
// code is generated, so other builds emit nothing.
export class PlacedPositionNode extends Node {

	static get type() {
		return 'MeshLinePlacedPositionNode'
	}

	constructor( positionNode ) {
		super( 'void' )
		// Underscored, so setup and analyze skip them: building an assignment
		// there would register the varying this node checks for.
		this._assignments = [positionLocal, positionPrevious].map( accessor => ( {
			name: accessor.name,
			node: assign( accessor, positionNode ),
		} ) )
	}

	generate( builder ) {
		for ( const { name, node } of this._assignments ) {
			if ( builder.varyings.some( varying => varying.name === name ) ) node.build( builder, 'void' )
		}
	}

}

/**
 * TSL-based NodeMaterial for GPU line rendering. Extends `MeshBasicNodeMaterial`
 * and provides an extensive hook system for customizing every stage of the
 * vertex and fragment shaders via TSL functions.
 */
class MeshLineNodeMaterial extends MeshBasicNodeMaterial {

	constructor( options = null ) {
		super()
		this.type = 'MeshLineNodeMaterial'
		this.isMeshLineNodeMaterial = true
		if ( options ) this.buildLine( options )
	}

	/**
	 * Initialize the material from configuration options. Creates uniforms,
	 * configures hooks, and sets up the shader pipeline.
	 * @param {import('./index.d.ts').MeshLineConfigureOptions} options
	 */
	buildLine( options = {} ) {
		const lineWidth = Number( options.lineWidth ?? 1 )
		if ( !Number.isFinite( lineWidth ) || !Number.isFinite( Math.fround( lineWidth ) ) || lineWidth < 0 ) {
			throw new Error( '[MeshLineNodeMaterial] lineWidth must be a Float32-representable non-negative number' )
		}
		const resolution = options.resolution
		if ( resolution !== undefined && ( !resolution || !Number.isFinite( resolution.x ) || !Number.isFinite( resolution.y ) || resolution.x <= 0 || resolution.y <= 0 ) ) {
			throw new Error( '[MeshLineNodeMaterial] resolution must contain finite dimensions greater than zero' )
		}
		if ( typeof options.opacity === 'number' && ( !Number.isFinite( options.opacity ) || options.opacity < 0 || options.opacity > 1 ) ) {
			throw new Error( '[MeshLineNodeMaterial] opacity must be within [0, 1]' )
		}
		if ( options.alphaTest !== undefined && ( !Number.isFinite( options.alphaTest ) || options.alphaTest < 0 || options.alphaTest > 1 ) ) {
			throw new Error( '[MeshLineNodeMaterial] alphaTest must be within [0, 1]' )
		}
		if ( options.dpr !== undefined && ( !Number.isFinite( options.dpr ) || options.dpr <= 0 ) ) {
			throw new Error( '[MeshLineNodeMaterial] dpr must be greater than zero' )
		}
		if ( options.dashCount != null && ( !Number.isFinite( options.dashCount ) || options.dashCount < 0 ) ) {
			throw new Error( '[MeshLineNodeMaterial] dashCount must be a finite non-negative number or null' )
		}
		if ( options.dashRatio != null && ( !Number.isFinite( options.dashRatio ) || options.dashRatio < 0 || options.dashRatio > 1 ) ) {
			throw new Error( '[MeshLineNodeMaterial] dashRatio must be within [0, 1]' )
		}

		this.options = { ...options }
		this._segments = options.segments ?? 100
		this._proceduralOpenSegments = Number.isSafeInteger( options._proceduralOpenSegments ) && options._proceduralOpenSegments > 0
			? options._proceduralOpenSegments
			: 0
		this._proceduralIndexed = this._proceduralOpenSegments > 0
		this._needsWidth = options.needsWidth ?? false
		this._needsProgress = !this._proceduralIndexed && ( options.needsProgress ?? true )
		this._usesProceduralUV = options.needsUV !== true && ( this._proceduralIndexed || this._needsProgress )
		this._needsVaryingColor = !!( options.needsVertexColor || options.colorFn )
		this._needsEndpointMetadata = !this._proceduralIndexed && !!(
			options.needsEndpointMetadata ||
			options.gpuPositionNode ||
			options.positionFn ||
			options.previousFn ||
			options.nextFn
		)
		this._endpointAttribute = this._needsEndpointMetadata ? ( aEndpoint ||= attribute( 'endpoint', 'vec4' ) ) : null
		this.gradient = null
		this.opacity = null
		this.map = null
		this.alphaMap = null
		this.mapOffset = null
		this.repeat = null
		this.dashCount = null
		this.dashRatio = null
		this.dashOffset = null

		// classic properties
		this.depthWrite = options.depthWrite ?? true
		this.depthTest = options.depthTest ?? true
		this.wireframe = options.wireframe ?? false

		this.alphaTest = options.alphaTest ?? 0
		this.sizeAttenuation = options.sizeAttenuation ?? true

		// Can be changed dynamically; reuse uniform nodes across in-place rebuilds.
		const initialWidth = Number.isFinite( options.renderWidth ) && options.renderWidth > 0 ? options.renderWidth : 1
		const initialHeight = Number.isFinite( options.renderHeight ) && options.renderHeight > 0 ? options.renderHeight : 1
		if ( this.resolution?.isNode ) {
			if ( resolution ) this.resolution.value = resolution
			else this.resolution.value.set( initialWidth, initialHeight )
		} else {
			this.resolution = uniform( resolution ?? new Vector2( initialWidth, initialHeight ) )
		}
		if ( this.lineWidth?.isNode ) {
			this.lineWidth.value = lineWidth
		} else {
			this.lineWidth = uniform( lineWidth )
		}
		if ( this.color?.isNode ) {
			this.color.value.set( options.color ?? 0xffffff )
		} else {
			this.color = uniform( new Color( options.color ?? 0xffffff ) )
		}
		const dprValue = options.dpr ?? ( ( typeof window !== 'undefined' ) ? window.devicePixelRatio || 1 : 1 )
		if ( this.dpr?.isNode ) {
			this.dpr.value = dprValue
		} else {
			this.dpr = uniform( dprValue )
		}

		// Conditional uniforms - only create what is needed
		if ( options.gradientColor != null ) {
			this.gradient = uniform( new Color( options.gradientColor ) )
		}

		// Analytic edge coverage is written into alpha, so it is invisible unless
		// the pipeline actually blends: three drops the blend state entirely for
		// an opaque NormalBlending material. Opting in therefore implies
		// transparency, which is also why this is off by default — MSAA already
		// antialiases the billboard silhouette, since the silhouette is the geometry.
		this.antialias = options.antialias ?? false

		const hasAlphaFeatures = options.alphaMap != null || ( options.opacity ?? 1 ) < 1 || this.antialias
		this.transparent = hasAlphaFeatures || ( options.transparent ?? false )
		if ( this.transparent ) {
			this.opacity = uniform( options.opacity ?? 1 )
		}

		if ( options.map ) {
			this.map = texture( options.map )
		}
		if ( options.alphaMap ) {
			this.alphaMap = texture( options.alphaMap )
		}
		if ( options.map || options.alphaMap ) {
			this.mapOffset = uniform( options.mapOffset ?? new Vector2( 0, 0 ) )
			this.repeat = uniform( options.repeat ?? new Vector2( 1, 1 ) )
		}

		if ( options.dashCount ) {
			this.dashCount = uniform( options.dashCount )
			this.dashRatio = uniform( options.dashRatio ?? options.dashLength ?? 0.5 )
			this.dashOffset = uniform( options.dashOffset ?? 0 )
		}

		// Miter is always on. The shader reads `_miterThreshold` (= 2/miterLimit),
		// the lower bound on |dir1+dir2| below which the offset magnitude plateaus.
		this._miterLimit = sanitizeMiterLimit( options.miterLimit )
		if ( this._miterThreshold?.isNode ) {
			this._miterThreshold.value = 2 / this._miterLimit
		} else {
			this._miterThreshold = uniform( 2 / this._miterLimit )
		}
		// `miter` keeps crisp corners where the path really turns but rounds joins
		// that only look sharp because the tangent points at the camera; `round`
		// rounds every join; `bevel` keeps its fill topology unclipped.
		const joinType = typeof options.join === 'string' ? options.join : ( options.join?.type ?? 'miter' )
		this._joinType = joinType === 'simple' ? 'miter' : joinType
		this._foldModeRequested = resolveFoldMode( options )

		// GPU position node (optional)
		this.gpuPositionNode = options.gpuPositionNode ?? null

		// Set default depthWrite based on transparent after all properties are set
		this.depthWrite = options.depthWrite ?? ( this.transparent ? false : true )

		// NODE HOOKS
		this.positionFn = options.positionFn ?? null
		this.previousFn = options.previousFn ?? null
		this.nextFn = options.nextFn ?? null
		this.widthFn = options.widthFn ?? null
		this.normalFn = options.normalFn ?? null
		this.colorFn = options.colorFn ?? null
		this.gradientFn = options.gradientFn ?? null
		this.opacityFn = options.opacityFn ?? null
		this.dashFn = options.dashFn ?? null
		this.uvFn = options.uvFn ?? null
		this.vertexFn = options.vertexFn ?? null
		this.fragmentColorFn = options.fragmentColorFn ?? null
		this.fragmentAlphaFn = options.fragmentAlphaFn ?? null
		this.discardFn = options.discardFn ?? null

		if ( this._shadowEnabled ) this.buildShadowPositionNode()
		this.needsUpdate = true
	}

	dispose() {
		super.dispose()
	}

	get miterLimit() {
		return this._miterLimit
	}

	set miterLimit( value ) {
		this._miterLimit = sanitizeMiterLimit( value )
		if ( this.options ) this.options.miterLimit = this._miterLimit
		if ( this._miterThreshold ) {
			this._miterThreshold.value = 2 / this._miterLimit
		}
	}

	/**
	 * Change the join policy of a built material in place. The limit is a
	 * uniform; a new `type` or `fold` only recompiles the shader, so resolution,
	 * uniforms and depth or shadow state set since the build are kept.
	 * @param {import('./index.d.ts').MeshLineJoinType | import('./index.d.ts').MeshLineJoinOptions} join
	 */
	setJoin( join = {} ) {
		if ( typeof join === 'string' ) join = { type: join }
		this.options = { ...this.options, join: { ...( typeof this.options?.join === 'object' ? this.options.join : {} ), ...join } }
		if ( join.limit !== undefined ) this.miterLimit = join.limit
		const joinType = this.options.join.type ?? 'miter'
		const foldMode = resolveFoldMode( this.options )
		if ( joinType !== this._joinType || foldMode !== this._foldModeRequested ) {
			this._joinType = joinType
			this._foldModeRequested = foldMode
			this.needsUpdate = true
		}
	}

	/**
	 * Clip folded joins inside a replacement `opacityNode` (call it from a TSL
	 * `Fn`), so subclasses that swap the opacity keep the exact silhouette.
	 * @param {Node} alpha
	 * @returns {Node}
	 */
	clipFoldedJoins( alpha ) {
		const coverage = this._foldCoverageNode
		if ( !coverage ) return alpha
		if ( this._isBlended() ) {
			Discard( coverage.lessThanEqual( 0 ) )
			return alpha.mul( coverage )
		}
		Discard( coverage.lessThan( 0.5 ) )
		return alpha
	}

	// Mirrors NodeBuilder.isOpaque(): only a blended pipeline can show fractional
	// coverage, an opaque one needs the clip decided per sample.
	_isBlended() {
		return this.transparent === true || this.blending !== NormalBlending || this.alphaToCoverage === true
	}

	/**
	 * Enable or disable shadow casting. Builds the shadow position node
	 * when enabled.
	 * @param {boolean} enabled
	 */
	setShadow( enabled ) {
		if ( enabled === this._shadowEnabled ) return
		this._shadowEnabled = enabled
		if ( enabled ) {
			this.shadowSide = DoubleSide
			this.buildShadowPositionNode()
		} else {
			this.castShadowPositionNode = null
			this.maskShadowNode = null
			this.shadowNode = null
			this.shadowSide = null
		}
		this.needsUpdate = true
	}

	_directSnapStorage() {
		const snap = getDirectSnapStorage( this.gpuPositionNode )
		return snap && snap.pointsPerLine === this._proceduralOpenSegments + 1 ? snap : null
	}

	_buildProceduralNodes( needsFloatProgress = true ) {
		const pointIdx = vertexIndex.shiftRight( uint( 2 ) ).toConst( 'storedPointIdx' )
		const lastSeg = float( this._proceduralOpenSegments )
		const invSeg = this._proceduralOpenSegments <= 1_048_576 ? float( 1 / this._proceduralOpenSegments ) : null
		const pointF = needsFloatProgress ? float( pointIdx ) : null
		const progress = needsFloatProgress
			? ( invSeg ? pointF.mul( invSeg ) : pointF.div( lastSeg ) ).toConst( 'storedProgress' )
			: float( 0 )
		return { pointIdx, lastSeg, invSeg, pointF, progress }
	}

	// Arc-length progress of a stored point, when its buffer carries it in `w`;
	// null for a buffer that does not, or one whose slots wrap or morph.
	_storedProgressNode( procedural, directSnap ) {
		if ( !directSnap?.progressInW || directSnap.head || directSnap.toPoints ) return null
		const base = instanceIndex.mul( uint( directSnap.pointsPerLine ) ).toConst( 'storedProgressBase' )
		return directSnap.points.element( base.add( procedural.pointIdx ) ).w.toConst( 'storedArcProgress' )
	}

	// The progress a stage draws with: a stored arc length, a procedural point
	// index, or the attribute.
	_resolveProgress( procedural, directSnap = null ) {
		if ( !procedural ) return this._needsProgress ? aProgress : float( 0 )
		const stored = this._storedProgressNode( procedural, directSnap ?? this._directSnapStorage() )
		return stored ?? procedural.progress
	}

	// Resolve a direct-snap storage buffer once per stage so `storedBase`,
	// `storedCurrSlot`, `vec4` point reads and `storedWidth` are shared across
	// position, progress, width and fold calculations.
	_resolveDirectSnap( procedural, directSnap, { needsProgress = false, needsWidth = false } = {} ) {
		if ( !directSnap ) return null
		const { points, toPoints, pointsPerLine, head, isPowerOfTwo, lengthMask, progressInW, widthInW, widthNode } = directSnap
		const base = instanceIndex.mul( uint( pointsPerLine ) ).toConst( 'storedBase' )
		const canReadCurrW = !head && !toPoints
		const readsProgressInW = Boolean( canReadCurrW && needsProgress && progressInW )
		const readsWidthInW = Boolean( canReadCurrW && needsWidth && widthInW )
		const readsWidthNode = Boolean( canReadCurrW && needsWidth && widthNode )
		let headBase = null
		let currSlot
		if ( head ) {
			headBase = uint( head ).add( uint( pointsPerLine ) ).toConst( 'storedHeadBase' )
			const off = headBase.sub( procedural.pointIdx )
			const rawCurrSlot = base.add( isPowerOfTwo ? off.bitAnd( lengthMask ) : off.mod( uint( pointsPerLine ) ) )
			currSlot = toPoints ? rawCurrSlot.toConst( 'storedCurrSlot' ) : rawCurrSlot
		} else {
			const rawCurrSlot = base.add( procedural.pointIdx )
			currSlot = ( toPoints || readsWidthNode ) ? rawCurrSlot.toConst( 'storedCurrSlot' ) : rawCurrSlot
		}
		let pos = null
		let progress = null
		let storedWidth = null
		if ( readsProgressInW || readsWidthInW ) {
			const currPoint = points.element( currSlot ).toConst( 'storedPoint' )
			pos = currPoint.xyz
			if ( readsProgressInW ) progress = currPoint.w.toConst( 'storedArcProgress' )
			if ( readsWidthInW ) storedWidth = currPoint.w.toConst( 'storedWidth' )
		}
		if ( readsWidthNode ) {
			storedWidth = widthNode.element( currSlot ).toConst( 'storedWidth' )
		}
		return { base, headBase, currSlot, pos, progress, storedWidth }
	}

	getLinePositions( progress, endpoint, procedural = null, directSnapState = null ) {
		const directSnap = procedural ? this._directSnapStorage() : null
		let previousProgress = progress
		let nextProgress = progress
		if ( procedural ) {
			const needsPrevProgress = !!( ( !directSnap && this.gpuPositionNode ) || this.positionFn || this.previousFn )
			const needsNextProgress = !!( ( !directSnap && this.gpuPositionNode ) || this.positionFn || this.nextFn )
			if ( needsPrevProgress || needsNextProgress ) {
				const { lastSeg, invSeg, pointF } = procedural
				if ( needsPrevProgress ) {
					const prevF = max( pointF.sub( 1 ), float( 0 ) )
					previousProgress = ( invSeg ? prevF.mul( invSeg ) : prevF.div( lastSeg ) ).toConst( 'previousProgress' )
				}
				if ( needsNextProgress ) {
					const nextF = min( pointF.add( 1 ), lastSeg )
					nextProgress = ( invSeg ? nextF.mul( invSeg ) : nextF.div( lastSeg ) ).toConst( 'nextProgress' )
				}
			}
		} else if ( this._needsEndpointMetadata ) {
			const needsPrevProgress = !!( this.gpuPositionNode || this.positionFn || this.previousFn )
			const needsNextProgress = !!( this.gpuPositionNode || this.positionFn || this.nextFn )
			if ( needsPrevProgress ) {
				const rawPrevProgress = progress.sub( endpoint.z )
				const previousProgressOpen = rawPrevProgress.clamp( 0, 1 )
				const previousProgressClosed = fract( rawPrevProgress )
				previousProgress = mix( previousProgressOpen, previousProgressClosed, endpoint.y ).toConst( 'previousProgress' )
			}
			if ( needsNextProgress ) {
				const rawNextProgress = progress.add( endpoint.w )
				const nextProgressOpen = rawNextProgress.clamp( 0, 1 )
				const nextProgressClosed = fract( rawNextProgress )
				nextProgress = mix( nextProgressOpen, nextProgressClosed, endpoint.y ).toConst( 'nextProgress' )
			}
		}

		// Get base positions. Snap-mode storage on procedural open strips indexes
		// stored points directly in u32 without a float progress round-trip.
		let pos
		let previous
		let next
		if ( directSnap ) {
			const { points, toPoints, morph, pointsPerLine, head, isPowerOfTwo, lengthMask } = directSnap
			const base = directSnapState?.base ?? instanceIndex.mul( uint( pointsPerLine ) ).toConst( 'storedBase' )
			const prevIdx = max( procedural.pointIdx, uint( 1 ) ).sub( uint( 1 ) )
			const nextIdx = min( procedural.pointIdx.add( uint( 1 ) ), uint( this._proceduralOpenSegments ) )
			let currSlot
			let prevSlot
			let nextSlot
			if ( head ) {
				const headBase = directSnapState?.headBase ?? uint( head ).add( uint( pointsPerLine ) ).toConst( 'storedHeadBase' )
				const slotOf = idx => {
					const off = headBase.sub( idx )
					return base.add( isPowerOfTwo ? off.bitAnd( lengthMask ) : off.mod( uint( pointsPerLine ) ) )
				}
				currSlot = directSnapState?.currSlot ?? slotOf( procedural.pointIdx )
				prevSlot = slotOf( prevIdx )
				nextSlot = slotOf( nextIdx )
			} else {
				currSlot = directSnapState?.currSlot ?? base.add( procedural.pointIdx )
				prevSlot = base.add( prevIdx )
				nextSlot = base.add( nextIdx )
			}
			if ( toPoints ) {
				const morphFactor = float( morph ).toConst( 'storedMorph' )
				pos = directSnapState?.pos ?? mix( points.element( currSlot ).xyz, toPoints.element( currSlot ).xyz, morphFactor )
				previous = mix( points.element( prevSlot ).xyz, toPoints.element( prevSlot ).xyz, morphFactor )
				next = mix( points.element( nextSlot ).xyz, toPoints.element( nextSlot ).xyz, morphFactor )
			} else {
				pos = directSnapState?.pos ?? points.element( currSlot ).xyz
				previous = points.element( prevSlot ).xyz
				next = points.element( nextSlot ).xyz
			}
		} else {
			pos = this.gpuPositionNode ? this.gpuPositionNode( progress, float( 0 ) ) : positionGeometry
			previous = this.gpuPositionNode ? this.gpuPositionNode( previousProgress, float( 0 ) ) : attribute( 'previous', 'vec3' )
			next = this.gpuPositionNode ? this.gpuPositionNode( nextProgress, float( 0 ) ) : attribute( 'next', 'vec3' )
		}
		// Apply position modifiers
		if ( this.positionFn ) {
			pos = this.positionFn( pos, progress )
			previous = this.positionFn( previous, previousProgress )
			next = this.positionFn( next, nextProgress )
		}

		if ( this.previousFn ) { previous = this.previousFn( previous, previousProgress ) }
		if ( this.nextFn ) { next = this.nextFn( next, nextProgress ) }

		return { pos, previous, next }
	}

	getLineWidth( width, progress, side, storedWidth = null ) {
		if ( this._needsWidth ) {
			width = width.mul( aWidth )
		}
		if ( storedWidth ) {
			width = width.mul( storedWidth )
		}
		if ( this.widthFn ) {
			width = this.widthFn( width, progress, side )
		}
		return width
	}

	buildShadowPositionNode() {
		ensureMaterialNodes()
		const shadowSide = this.options?.needsSide ? aSide : ( this._proceduralIndexed ? vertexSide : encodedSide )
		const directSnap = this._proceduralIndexed ? this._directSnapStorage() : null
		const needsShadowProgress = Boolean(
			( !directSnap && this.gpuPositionNode ) ||
			this.positionFn ||
			this.previousFn ||
			this.nextFn ||
			this.widthFn
		)
		const hasStoredProgress = Boolean( directSnap?.progressInW && !directSnap.head && !directSnap.toPoints )
		const needsProceduralNeighbors = Boolean( ( !directSnap && this.gpuPositionNode ) || this.positionFn || this.previousFn || this.nextFn )
		const needsShadowFloatProgress = ( needsShadowProgress && !hasStoredProgress ) || needsProceduralNeighbors

		this.castShadowPositionNode = Fn( () => {
			const procedural = this._proceduralIndexed ? this._buildProceduralNodes( needsShadowFloatProgress ) : null
			const directSnapState = directSnap ? this._resolveDirectSnap( procedural, directSnap, { needsProgress: needsShadowProgress, needsWidth: true } ) : null
			const progress = directSnapState?.progress ?? this._resolveProgress( procedural, directSnap )
			const side = shadowSide
			const endpoint = this._endpointAttribute ?? float( 0 )
			const endpointMarker = this._needsEndpointMetadata ? endpoint.x : float( 0 )
			const shadowOutWeight = ( this._proceduralIndexed ? indexedOutgoing : encodedOutgoing ).toConst( 'shadowOutgoing' )
			const shadowOutgoing = shadowOutWeight.greaterThan( float( 0.5 ) )

			// Get base positions in LOCAL space
			const { pos, previous, next } = this.getLinePositions( progress, endpoint, procedural, directSnapState )

			// Transform to VIEW space once and reuse for both clip projection and 3D deltas
			const posView = modelViewMatrix.mul( vec4( pos, 1.0 ) ).toConst( 'shadowPosView' )
			const prevView = modelViewMatrix.mul( vec4( previous, 1.0 ) ).toConst( 'shadowPrevView' )
			const nextView = modelViewMatrix.mul( vec4( next, 1.0 ) ).toConst( 'shadowNextView' )
			const posClip = cameraProjectionMatrix.mul( posView ).toConst( 'shadowPosClip' )
			const prevClip = cameraProjectionMatrix.mul( prevView ).toConst( 'shadowPrevClip' )
			const nextClip = cameraProjectionMatrix.mul( nextView ).toConst( 'shadowNextClip' )
			const posScreen = fix( posClip, float( 1 ) ).toConst( 'shadowPosScreen' )
			const prevScreen = fix( prevClip, float( 1 ) ).toConst( 'shadowPrevScreen' )
			const nextScreen = fix( nextClip, float( 1 ) ).toConst( 'shadowNextScreen' )
			const screenDelta1 = posScreen.sub( prevScreen ).toConst( 'shadowScreenDelta1' )
			const screenDelta2 = nextScreen.sub( posScreen ).toConst( 'shadowScreenDelta2' )
			const screenMinimumSq = float( SCREEN_DIRECTION_EPSILON * SCREEN_DIRECTION_EPSILON )
			const screenSq1 = dot( screenDelta1, screenDelta1 )
			const screenSq2 = dot( screenDelta2, screenDelta2 )
			const invScreen1 = inverseSqrt( max( screenSq1, screenMinimumSq ) )
			const invScreen2 = inverseSqrt( max( screenSq2, screenMinimumSq ) )
			const screenDirection1 = screenDelta1.mul( invScreen1 ).toConst( 'shadowScreenDirection1' )
			const screenDirection2 = screenDelta2.mul( invScreen2 ).toConst( 'shadowScreenDirection2' )
			const hasScreen1 = screenSq1.greaterThanEqual( screenMinimumSq )
			const hasScreen2 = screenSq2.greaterThanEqual( screenMinimumSq )
			const projectedReversal = hasScreen1
				.and( hasScreen2 )
				.and( dot( screenDirection1, screenDirection2 ).lessThanEqual( float( SCREEN_REVERSAL_DOT_THRESHOLD ) ) )

			// Calculate a finite line direction in VIEW space. Open endpoints and
			// projected reversals reuse the owning physical body's direction, matching
			// the visible pass without reconnecting the duplicated join pairs.
			const delta1Raw = posView.xyz.sub( prevView.xyz ).toConst( 'shadowDelta1Raw' )
			const delta2Raw = nextView.xyz.sub( posView.xyz ).toConst( 'shadowDelta2Raw' )
			const reversalStart = shadowOutgoing.and( projectedReversal )
			const reversalEnd = shadowOutgoing.not().and( projectedReversal )
			const atStart = ( procedural
				? procedural.pointIdx.equal( uint( 0 ) ).or( reversalStart )
				: this._needsEndpointMetadata
					? endpointMarker.lessThan( float( -0.5 ) ).or( reversalStart )
					: reversalStart ).toConst( 'shadowAtStart' )
			const atEnd = ( procedural
				? procedural.pointIdx.equal( uint( this._proceduralOpenSegments ) ).or( reversalEnd )
				: this._needsEndpointMetadata
					? endpointMarker.greaterThan( float( 0.5 ) ).or( reversalEnd )
					: reversalEnd ).toConst( 'shadowAtEnd' )
			const delta1 = atStart.select( delta2Raw, delta1Raw ).toConst( 'shadowDelta1' )
			const delta2 = atEnd.select( delta1Raw, delta2Raw ).toConst( 'shadowDelta2' )
			const minimumSq = float( 1e-8 )
			const delta1Sq = dot( delta1, delta1 )
			const delta2Sq = dot( delta2, delta2 )
			const directionFallback = vec3( 1, 0, 0 )
			const dir1Raw = delta1.mul( inverseSqrt( max( delta1Sq, minimumSq ) ) ).toConst( 'shadowDir1Raw' )
			const dir2Raw = delta2.mul( inverseSqrt( max( delta2Sq, minimumSq ) ) ).toConst( 'shadowDir2Raw' )
			const valid1 = step( minimumSq, delta1Sq )
			const valid2 = step( minimumSq, delta2Sq )
			const dir1 = mix(
				mix( directionFallback, dir2Raw, valid2 ),
				dir1Raw,
				valid1
			).toConst( 'shadowDir1' )
			const dir2 = mix( dir1, dir2Raw, valid2 ).toConst( 'shadowDir2' )
			const directionSum = dir1.add( dir2 ).toConst( 'shadowDirectionSum' )
			const directionSumLength = directionSum.length().toConst( 'shadowDirectionSumLength' )
			const bodyDirection = mix( dir1.xy, dir2.xy, shadowOutWeight ).toConst( 'shadowBodyDirection' )
			const directionBlend = directionSumLength.smoothstep(
				this._miterThreshold.mul( 0.75 ),
				this._miterThreshold
			).toConst( 'shadowDirectionBlend' )
			const dirSumScale = max( directionSumLength, float( 0.0001 ) )
			const blendedDirection = bodyDirection.mul( float( 1 ).sub( directionBlend ).mul( dirSumScale ) ).add(
				directionSum.xy.mul( directionBlend )
			).toConst( 'shadowBlendedDirection' )

			// Calculate perpendicular in VIEW space (billboard to camera).
			// Normalizing the 2D XY projection directly makes a prior 3D normalization
			// of `blendedDirection` redundant (positive scalar factors cancel out).
			const perpendicularRaw = vec2( blendedDirection.y.negate(), blendedDirection.x ).toConst( 'shadowPerpendicularRaw' )
			const perpendicularSq = dot( perpendicularRaw, perpendicularRaw )
			const perpThresholdSq = dirSumScale.mul( dirSumScale ).mul( 1e-8 )
			const perp = mix(
				vec2( 1, 0 ),
				perpendicularRaw.mul( inverseSqrt( max( perpendicularSq, perpThresholdSq ) ) ),
				step( perpThresholdSq, perpendicularSq )
			).toConst( 'shadowPerpendicular' )

			const bodyVisible = mix( float( hasScreen1 ), float( hasScreen2 ), shadowOutWeight )
			const w = this.getLineWidth( this.lineWidth.mul( 0.5 ), progress, side, directSnapState?.storedWidth ?? null ).mul( bodyVisible )

			// Transform the 2D view-space offset (z = 0, w = 0) to local space and add to `pos`.
			const offsetView = perp.mul( side.mul( w ) )
			const worldOffset = cameraWorldMatrix.element( 0 ).xyz.mul( offsetView.x )
				.add( cameraWorldMatrix.element( 1 ).xyz.mul( offsetView.y ) )
			const localOffset = modelWorldMatrixInverse.element( 0 ).xyz.mul( worldOffset.x )
				.add( modelWorldMatrixInverse.element( 1 ).xyz.mul( worldOffset.y ) )
				.add( modelWorldMatrixInverse.element( 2 ).xyz.mul( worldOffset.z ) )
			return pos.add( localOffset )
		} )()

		this.maskShadowNode = null

		// Add a shadow mask for dashed lines during the shadow pass
		if ( this.dashCount ) {
			this.maskShadowNode = Fn( () => {
				const vProg = varying( this._proceduralIndexed ? this._resolveProgress( this._buildProceduralNodes( !hasStoredProgress ), directSnap ) : aProgress )
				let cyclePosition = fract( vProg.mul( this.dashCount ).add( this.dashOffset ) ).toVar( 'cyclePosition' )

				if ( this.dashFn ) {
					cyclePosition.assign( this.dashFn( cyclePosition, vProg, varying( shadowSide ) ) )
				}

				return cyclePosition.lessThanEqual( this.dashRatio )
			} )()
		}
	}

	/**
	 * Lines with equal keys share one shader graph. A subclass builds nodes this
	 * key knows nothing about, so it keeps three's per-material key.
	 * @returns {string}
	 */
	customProgramCacheKey() {
		if ( this.constructor !== MeshLineNodeMaterial ) return super.customProgramCacheKey()
		return `${this.type}:${this._graphKey()}`
	}

	// Everything setupShaders() reads to decide which nodes to build. A value
	// uniform contributes its kind only; hooks, textures and nodes assigned by
	// the user contribute their identity.
	_graphKey() {
		const options = this.options ?? {}
		const readsUV = Boolean(
			( this.map && this.map.value ) ||
			( this.alphaMap && this.alphaMap.value ) ||
			this.uvFn ||
			this.fragmentColorFn ||
			this.fragmentAlphaFn ||
			this.discardFn
		)
		const directSnap = this._proceduralIndexed ? this._directSnapStorage() : null
		const key = [
			this.wireframe ? 'off' : ( this._foldModeRequested ?? 'off' ),
			this._joinType,
			this._proceduralOpenSegments ?? 0,
			+!!directSnap?.progressInW,
			+!!directSnap?.widthInW,
			+!!directSnap?.widthNode,
			+!!this._needsProgress,
			+!!( readsUV && this._usesProceduralUV ),
			+!!this._needsWidth,
			+!!this._needsVaryingColor,
			+!!this._needsEndpointMetadata,
			+!!options.needsSide,
			+!!options.needsVertexColor,
			+!!this.sizeAttenuation,
			+!!this.antialias,
			+this._isBlended(),
			identityOf( this.map ),
			identityOf( this.map?.value ),
			identityOf( this.alphaMap ),
			identityOf( this.alphaMap?.value ),
		]
		for ( const name of VALUE_SLOTS ) {
			const node = this[name]
			key.push( !node ? '-' : isValueUniform( node ) ? valueTypeOf( node ) : `n${identityOf( node )}` )
		}
		for ( const name of GRAPH_HOOKS ) key.push( identityOf( this[name] ) )
		const ownKeys = Object.keys( this )
		for ( let i = 0; i < ownKeys.length; i++ ) {
			const property = ownKeys[i]
			if ( property.charCodeAt( 0 ) === 95 || KEYED_NODE_PROPERTIES.has( property ) ) continue
			const node = this[property]
			if ( node?.isNode === true ) key.push( `${property}=${node.getCacheKey( true )}` )
		}
		return key.join( ',' )
	}

	// The value nodes of one shader build: a reference to the drawn line's own
	// uniform where the material owns a plain one, else the node assigned there.
	_drawnValues() {
		const values = {}
		for ( const name of VALUE_SLOTS ) {
			const node = this[name] ?? null
			values[name] = isValueUniform( node ) ? drawnValue( name, node ) : node
		}
		return values
	}

	setup( builder ) {
		this.setupShaders( builder )
		super.setup( builder )
	}

	setupPosition( builder ) {
		const position = super.setupPosition( builder )
		if ( this._placedPositionNode ) this._placedPositionNode.toStack()
		return position
	}

	setupNormal() {
		if ( this.normalNode ) return vec3( this.normalNode )
		if ( this._receivingShadows ) {
			ensureMaterialNodes()
			const across = ( this._fragmentSide ?? lineCoord.y ).clamp( -1, 1 )
			const arch = float( 1 ).sub( across.mul( across ) ).max( 0 ).sqrt()
			const perpLenSq = dot( vShadowTube.xy, vShadowTube.xy )
			const perp = perpLenSq.greaterThan( float( 1e-8 ) ).select(
				vShadowTube.xy.mul( inverseSqrt( perpLenSq ) ),
				vec2( 1, 0 )
			)
			return vec3( perp.mul( across ), arch )
		}
		return vec3( 0, 0, 1 )
	}

	setupLightingModel( builder ) {
		const lightingModel = super.setupLightingModel( builder )
		if ( !builder?.object?.receiveShadow ) return lightingModel

		let receivedShadowMask = null
		const originalDirect = lightingModel.direct?.bind( lightingModel )
		const originalIndirect = lightingModel.indirect?.bind( lightingModel )

		lightingModel.direct = ( lightData, directBuilder ) => {
			if ( originalDirect ) originalDirect( lightData, directBuilder )
			const lightNode = lightData?.lightNode
			if (
				directBuilder?.object?.receiveShadow === true &&
				directBuilder?.renderer?.shadowMap?.enabled === true &&
				lightNode?.light?.castShadow === true &&
				lightNode.shadowNode !== null
			) {
				const shadowColor = vec3( lightNode.shadowNode )
				const dotNL = lightData.lightDirection
					? normalView.dot( lightData.lightDirection ).clamp()
					: float( 1 )
				const ambientFloor = float( 0.48 )
				const directShare = float( 1 ).sub( ambientFloor ).mul( dotNL )
				const shadowFactor = vec3( ambientFloor ).add( directShare.mul( shadowColor ) )
				receivedShadowMask = receivedShadowMask
					? receivedShadowMask.mul( shadowFactor )
					: shadowFactor.toVar( 'meshLineReceivedShadowMask' )
			}
		}

		lightingModel.indirect = indirectBuilder => {
			if ( originalIndirect ) originalIndirect( indirectBuilder )
			if ( receivedShadowMask && indirectBuilder?.context?.reflectedLight?.indirectDiffuse ) {
				indirectBuilder.context.reflectedLight.indirectDiffuse.mulAssign( receivedShadowMask )
			}
			receivedShadowMask = null
		}

		return lightingModel
	}

	setupShaders( builder ) {
		ensureMaterialNodes()
		// Read per drawn line, so one build can serve every line that shares it.
		const values = this._drawnValues()

		// Resolved per build: wireframe draws the raw triangles, which a fold
		// clip would only cut holes into.
		const foldMode = this.wireframe ? 'off' : ( this._foldModeRequested ?? 'off' )
		this._foldMode = foldMode
		const receivingShadows = builder.object?.receiveShadow === true && builder.renderer?.shadowMap?.enabled === true
		this._receivingShadows = receivingShadows

		// Scene fog reads `positionView`, which three rebuilds per fragment from
		// the clip position with an inverse projection. The vertex stage already
		// has the placed view depth, so fog reads it from one float varying
		// instead, declared only when this build applies fog.
		const fogDepth = this.fog === true && !!builder.fogNode
		if ( fogDepth ) builder.context.getViewZ = () => vViewZ

		// Cache frequently-used attributes to prevent duplicate GPU computation
		const readsUV = Boolean(
			( this.map && this.map.value ) ||
			( this.alphaMap && this.alphaMap.value ) ||
			this.uvFn ||
			this.fragmentColorFn ||
			this.fragmentAlphaFn ||
			this.discardFn
		)
		const usesProceduralUV = readsUV && this._usesProceduralUV
		const needsFragmentProgress = Boolean(
			usesProceduralUV ||
			this.uvFn ||
			values.gradient ||
			this.fragmentColorFn ||
			this.opacityFn ||
			values.dashCount ||
			this.discardFn ||
			this.fragmentAlphaFn
		)
		const directSnap = this._proceduralIndexed ? this._directSnapStorage() : null
		const needsVertexProgress = Boolean(
			( !directSnap && this.gpuPositionNode ) ||
			this.positionFn ||
			this.previousFn ||
			this.nextFn ||
			this.widthFn ||
			this.normalFn ||
			( this._needsVaryingColor && this.colorFn ) ||
			this.vertexFn
		)
		const needsAnyProgress = needsFragmentProgress || needsVertexProgress
		const hasStoredProgress = Boolean( directSnap?.progressInW && !directSnap.head && !directSnap.toPoints )
		const needsProceduralNeighbors = Boolean( ( !directSnap && this.gpuPositionNode ) || this.positionFn || this.previousFn || this.nextFn )
		const needsFloatProgress = ( needsAnyProgress && !hasStoredProgress ) || needsProceduralNeighbors
		const procedural = this._proceduralIndexed
			? this._buildProceduralNodes( needsFloatProgress )
			: null
		const directSnapState = directSnap
			? this._resolveDirectSnap( procedural, directSnap, { needsProgress: needsAnyProgress, needsWidth: true } )
			: null
		const progress = directSnapState?.progress ?? this._resolveProgress( procedural, directSnap )
		const lineSide = this.options.needsSide ? aSide : ( this._proceduralIndexed ? vertexSide : encodedSide )
		const side = lineSide.toConst( 'varSide' )
		// Fragment hooks need an interpolated float. Reusing the IndexNode there
		// would expose the provoking vertex's integer index for the whole triangle.
		const needsFragmentSide = Boolean(
			usesProceduralUV ||
			receivingShadows ||
			this.uvFn ||
			( values.gradient && this.gradientFn ) ||
			this.fragmentColorFn ||
			this.opacityFn ||
			( values.dashCount && this.dashFn ) ||
			this.discardFn ||
			this.fragmentAlphaFn
		)
		let vProgress = null
		let fragmentSide = null
		if ( needsFragmentProgress && needsFragmentSide ) {
			const vProgressSide = varying( vec2( progress, lineSide ), 'vProgressSide' )
			vProgress = vProgressSide.x
			fragmentSide = vProgressSide.y
		} else if ( needsFragmentProgress ) {
			vProgress = varying( progress, 'vProgress' )
		} else if ( needsFragmentSide ) {
			fragmentSide = varying( lineSide, 'vSide' )
		}
		this._fragmentSide = fragmentSide
		const endpoint = this._endpointAttribute ? this._endpointAttribute.toConst( 'varEndpoint' ) : float( 0 )
		const endpointMarker = this._needsEndpointMetadata ? endpoint.x : float( 0 )

		// Get base positions first
		const { pos, previous, next } = this.getLinePositions( progress, endpoint, procedural, directSnapState )
		// A placed centerline is computed once into a variable that both the
		// vertex stage below and, in builds that read it, `positionLocal` share.
		const placed = !!( this.positionFn || this.gpuPositionNode )
		const linePosition = placed ? pos.toConst( 'linePosition' ) : pos
		this._placedPositionNode = placed ? nodeObject( new PlacedPositionNode( linePosition ) ) : null
		if ( receivingShadows && !this.receivedShadowPositionNode ) {
			builder.context.shadowPositionWorld = positionWorld.add( normalWorld.mul( vShadowTube.z ) )
		}

		this.vertexNode = Fn( () => {

			if ( this._needsVaryingColor ) {
				const color = vec4( values.color, 1 ).toVar( 'color' )

				if ( this.options.needsVertexColor ) {
					color.rgb.mulAssign( aColor )
				}

				if ( this.colorFn ) {
					color.assign( this.colorFn( color, progress, side ) )
				}

				vColor.assign( color )
			}

			const outWeight = ( this._proceduralIndexed ? indexedOutgoing : encodedOutgoing ).toConst( 'outgoing' )
			const isOutgoing = outWeight.greaterThan( float( 0.5 ) )
			const invResY = float( 1 ).div( values.resolution.y ).toConst( 'invResY' )
			const aspect = values.resolution.x.mul( invResY ).toConst( 'aspect' )
			const invAspect = ( !this.sizeAttenuation && foldMode !== 'off' ) ? float( 1 ).div( aspect ) : null
			const canUseMvp = !builder.context?.modelViewMatrix && !builder.camera?.isArrayCamera
			const needsViewNeighbors = foldMode !== 'off' && this._joinType !== 'round'
			const cacheNeighborPositions = needsViewNeighbors && Boolean( directSnap || this.gpuPositionNode || this.positionFn || this.previousFn || this.nextFn )
			const prevPoint = cacheNeighborPositions ? previous.toConst( 'linePrevious' ) : previous
			const nextPoint = cacheNeighborPositions ? next.toConst( 'lineNext' ) : next
			let viewPosition = null
			let finalPosition
			let prevPos
			let nextPos
			let authored = null
			const computeAuthoredTurn = ( viewDelta1, viewDelta2 ) => {
				const viewLength1 = dot( viewDelta1, viewDelta1 )
				const viewLength2 = dot( viewDelta2, viewDelta2 )
				const turnCos3 = viewLength1.greaterThan( float( 1e-30 ) ).and( viewLength2.greaterThan( float( 1e-30 ) ) ).select(
					dot( viewDelta1, viewDelta2 ).mul( inverseSqrt( viewLength1 ) ).mul( inverseSqrt( viewLength2 ) ).clamp( -1, 1 ),
					float( 1 )
				)
				return float( 1 ).sub( smoothstep( FOLD_COS_AUTHORED, FOLD_COS_SMOOTH, turnCos3 ) ).toConst( 'authoredTurn' )
			}
			if ( canUseMvp && !needsViewNeighbors && !fogDepth ) {
				finalPosition = mvpMatrixNode.mul( vec4( linePosition, 1.0 ) ).toVar( 'finalPosition' )
				prevPos = mvpMatrixNode.mul( vec4( prevPoint, 1.0 ) ).toConst( 'prevPos' )
				nextPos = mvpMatrixNode.mul( vec4( nextPoint, 1.0 ) ).toConst( 'nextPos' )
			} else if ( canUseMvp ) {
				viewPosition = mvMatrixNode.mul( vec4( linePosition, 1.0 ) ).toConst( 'viewPosition' )
				finalPosition = cameraProjectionMatrix.mul( viewPosition ).toVar( 'finalPosition' )
				if ( needsViewNeighbors ) {
					const viewPrevious = mvMatrixNode.mul( vec4( prevPoint, 1.0 ) ).toConst( 'viewPrevious' )
					const viewNext = mvMatrixNode.mul( vec4( nextPoint, 1.0 ) ).toConst( 'viewNext' )
					prevPos = cameraProjectionMatrix.mul( viewPrevious ).toConst( 'prevPos' )
					nextPos = cameraProjectionMatrix.mul( viewNext ).toConst( 'nextPos' )
					// Compute 3D turn attenuation while view-space neighbors are in scope so only 1 float stays live.
					authored = computeAuthoredTurn( viewPosition.xyz.sub( viewPrevious.xyz ), viewNext.xyz.sub( viewPosition.xyz ) )
				} else {
					const viewPrevious = mvMatrixNode.mul( vec4( prevPoint, 1.0 ) )
					const viewNext = mvMatrixNode.mul( vec4( nextPoint, 1.0 ) )
					prevPos = cameraProjectionMatrix.mul( viewPrevious ).toConst( 'prevPos' )
					nextPos = cameraProjectionMatrix.mul( viewNext ).toConst( 'nextPos' )
				}
			} else {
				viewPosition = modelViewMatrix.mul( vec4( linePosition, 1.0 ) ).toConst( 'viewPosition' )
				finalPosition = cameraProjectionMatrix.mul( viewPosition ).toVar( 'finalPosition' )
				if ( needsViewNeighbors ) {
					const viewPrevious = modelViewMatrix.mul( vec4( prevPoint, 1.0 ) ).toConst( 'viewPrevious' )
					const viewNext = modelViewMatrix.mul( vec4( nextPoint, 1.0 ) ).toConst( 'viewNext' )
					prevPos = cameraProjectionMatrix.mul( viewPrevious ).toConst( 'prevPos' )
					nextPos = cameraProjectionMatrix.mul( viewNext ).toConst( 'nextPos' )
					authored = computeAuthoredTurn( viewPosition.xyz.sub( viewPrevious.xyz ), viewNext.xyz.sub( viewPosition.xyz ) )
				} else {
					const mvp = cameraProjectionMatrix.mul( modelViewMatrix )
					prevPos = mvp.mul( vec4( prevPoint, 1.0 ) ).toConst( 'prevPos' )
					nextPos = mvp.mul( vec4( nextPoint, 1.0 ) ).toConst( 'nextPos' )
				}
			}

			// Direction vectors in aspect-corrected NDC (post perspective divide).
			// This is the space the miter math measures pixel-accurate offsets in.
			// Sharp CPU-side polyline corners that could otherwise collapse the
			// bisector under oblique perspective can be handled upstream by opting
			// into the geometry's `smoothSharpBends` pass.
			// At open endpoints, reuse the real segment direction instead of the
			// extrapolated neighbour direction; this keeps single-segment GPU lines
			// from tapering when the extrapolated point projects badly.
			const currentP = fix( finalPosition, aspect ).toConst( 'currentP' )
			const prevP = fix( prevPos, aspect ).toConst( 'prevP' )
			const nextP = fix( nextPos, aspect ).toConst( 'nextPosScreen' )
			const delta1Raw = currentP.sub( prevP ).toConst( 'delta1Raw' )
			const delta2Raw = nextP.sub( currentP ).toConst( 'delta2Raw' )
			const minDirectionSq = float( SCREEN_DIRECTION_EPSILON * SCREEN_DIRECTION_EPSILON )
			const rawSq1 = dot( delta1Raw, delta1Raw )
			const rawSq2 = dot( delta2Raw, delta2Raw )
			const invDelta1Len = inverseSqrt( max( rawSq1, minDirectionSq ) )
			const invDelta2Len = inverseSqrt( max( rawSq2, minDirectionSq ) )
			const projectedDir1 = delta1Raw.mul( invDelta1Len ).toConst( 'projectedDir1' )
			const projectedDir2 = delta2Raw.mul( invDelta2Len ).toConst( 'projectedDir2' )
			const hasDelta1 = rawSq1.greaterThanEqual( minDirectionSq )
			const hasDelta2 = rawSq2.greaterThanEqual( minDirectionSq )
			const hasBothDirections = hasDelta1.and( hasDelta2 )
			const rawTurnDot = dot( projectedDir1, projectedDir2 ).toConst( 'rawTurnDot' )
			const projectedReversal = hasBothDirections
				.and( rawTurnDot.lessThanEqual( float( SCREEN_REVERSAL_DOT_THRESHOLD ) ) )
			const reversalStart = isOutgoing.and( projectedReversal )
			const reversalEnd = isOutgoing.not().and( projectedReversal )
			// Endpoint markers are exactly -1/0/1, so a row either keeps or swaps its
			// raw projected deltas. Selecting (rather than mixing) lets it reuse the
			// lengths and unit directions measured for the reversal test above,
			// instead of paying for two more roots and divisions per vertex.
			const atStart = ( procedural
				? procedural.pointIdx.equal( uint( 0 ) ).or( reversalStart )
				: this._needsEndpointMetadata
					? endpointMarker.lessThan( float( -0.5 ) ).or( reversalStart )
					: reversalStart ).toConst( 'atStart' )
			const atEnd = ( procedural
				? procedural.pointIdx.equal( uint( this._proceduralOpenSegments ) ).or( reversalEnd )
				: this._needsEndpointMetadata
					? endpointMarker.greaterThan( float( 0.5 ) ).or( reversalEnd )
					: reversalEnd ).toConst( 'atEnd' )

			const storedWidth = directSnapState?.storedWidth ?? null
			const w = this.getLineWidth( values.lineWidth, progress, side, storedWidth ).toConst( 'w' )

			// Miter offset. |dir1+dir2| = 2·cos(α/2) for interior bend α.
			// Once a miter would exceed the configured limit, the duplicated join rows
			// separate toward their owning incident bodies. This leaves a bounded butt
			// fallback instead of swapping strip sides or manufacturing a miter spike.
			const valid1Raw = float( hasDelta1 )
			const valid2Raw = float( hasDelta2 )
			const atStartF = float( atStart )
			const atEndF = float( atEnd )
			const valid1 = mix( valid1Raw, valid2Raw, atStartF )
			const valid2 = mix( valid2Raw, valid1Raw, atEndF )
			const dirFallback = vec2( 1, 0 )
			const dir1Raw = mix( projectedDir1, projectedDir2, atStartF ).toConst( 'dir1Raw' )
			const dir2Raw = mix( projectedDir2, projectedDir1, atEndF ).toConst( 'dir2Raw' )
			const dir1 = mix(
				mix( dirFallback, dir2Raw, valid2 ),
				dir1Raw,
				valid1
			).toConst( 'dir1' )
			const dir2 = mix( dir1, dir2Raw, valid2 ).toConst( 'dir2' )
			const dirSum = dir1.add( dir2 ).toConst( 'dirSum' )
			const dirSumLen = dirSum.length().toConst( 'dirSumLen' )

			const perpRaw = vec2( dirSum.y.negate(), dirSum.x )
			const bodyDirection = mix( dir1, dir2, outWeight ).toConst( 'bodyDirection' )
			const perpFallback = vec2( bodyDirection.y.negate(), bodyDirection.x ).toConst( 'perpFallback' )
			const limitBlend = dirSumLen.smoothstep(
				values._miterThreshold.mul( 0.75 ),
				values._miterThreshold
			).toConst( 'limitBlend' )

			const invSafeFinalW = ( ( foldMode !== 'off' && this.sizeAttenuation ) || this.antialias )
				? float( 1 ).div( max( finalPosition.w.abs(), float( 1e-6 ) ) )
				: null
			let miterBlend = limitBlend
			let foldState = null
			let foldReach = null
			if ( foldMode !== 'off' ) {
				const rawLen1 = min( rawSq1, float( 1e38 ) ).mul( invDelta1Len )
				const rawLen2 = min( rawSq2, float( 1e38 ) ).mul( invDelta2Len )
				const delta1RawLen = foldMode === 'exact' ? rawLen1.toConst( 'delta1RawLen' ) : rawLen1
				const delta2RawLen = foldMode === 'exact' ? rawLen2.toConst( 'delta2RawLen' ) : rawLen2
				const delta1Len = mix( delta1RawLen, delta2RawLen, atStartF )
				const delta2Len = mix( delta2RawLen, delta1RawLen, atEndF )
				// Every copy of this point (both rows, both sides) must reach the same
				// joint decision and clip to the same disc, so a `side`-dependent width
				// hook contributes its wider side: two radii interpolated across the
				// stroke would notch the arc where the rows meet.
				const usesWideFold = !!( this.widthFn && hookUsesParam( this.widthFn, 2 ) )
				const foldWidth = usesWideFold
					? max( this.getLineWidth( values.lineWidth, progress, float( 1 ), storedWidth ), this.getLineWidth( values.lineWidth, progress, float( -1 ), storedWidth ) ).toConst( 'foldWidth' )
					: w
				const baseHalfWidth = foldWidth.mul( 0.5 )
				// Device pixels per unit of the aspect-corrected NDC the directions live
				// in, needed only when the exact fragment disc is active. In geometry
				// mode the pixel conversion cancels out of both `innerRetreat` and `reach`.
				// `(cameraProjectionMatrix * vec4(0, y, 0, 0)).y` is `cameraProjectionMatrix[1][1] * y`.
				const projScaleY = cameraProjectionMatrix.element( 1 ).y
				const pixelsPerNdc = foldMode === 'exact'
					? values.resolution.y.mul( values.dpr ).mul( 0.5 ).toConst( 'pixelsPerNdc' )
					: null
				const invPixelsPerNdc = foldMode === 'exact'
					? float( 1 ).div( pixelsPerNdc )
					: null
				const foldRadiusPx = foldMode === 'exact'
					? ( this.sizeAttenuation
						? projScaleY.mul( baseHalfWidth ).mul( invSafeFinalW ).mul( pixelsPerNdc )
						: baseHalfWidth.mul( values.dpr )
					).toConst( 'foldRadiusPx' )
					: null
				const baseRadiusNdc = foldMode === 'geometry'
					? ( this.sizeAttenuation
						? projScaleY.mul( baseHalfWidth ).mul( invSafeFinalW )
						: foldWidth.mul( invResY )
					).toConst( 'baseRadiusNdc' )
					: foldRadiusPx.mul( invPixelsPerNdc )

				// Joints only: open ends stay butt, and a joint near the camera plane
				// keeps the plain miter path rather than trusting its projection.
				const interiorPoint = procedural
					? procedural.pointIdx.greaterThan( uint( 0 ) )
						.and( procedural.pointIdx.lessThan( uint( this._proceduralOpenSegments ) ) )
						.and( hasBothDirections )
					: this._needsEndpointMetadata
						? hasBothDirections.and( endpointMarker.abs().lessThanEqual( float( 0.5 ) ) )
						: hasBothDirections
				const nearestW = min( finalPosition.w, min( prevPos.w, nextPos.w ) )
				const inFront = cameraProjectionMatrix.element( 3 ).w.greaterThan( float( 0.5 ) )
					.or( nearestW.greaterThan( cameraNear.mul( 0.5 ) ) )
				const jointRow = interiorPoint.and( inFront ).toConst( 'foldJointRow' )

				// A miter pulls the inner vertex back r·tan(θ/2) along both bodies. Once
				// that passes the shorter adjacent projected segment — a foreshortened
				// run near a fold — the strip would fold over itself, so split instead.
				// Reusing `sinHalfTurnSq = max(0, (1 - rawTurnDot) * 0.5)` inside an
				// `inverseSqrt` saves both a `sqrt` and a division per vertex.
				const cosHalfTurn = dirSumLen.mul( 0.5 ).clamp( float( 1e-4 ), float( 1 ) )
				const sinHalfTurnSq = float( 1 ).sub( rawTurnDot ).mul( 0.5 ).max( 0 ).toConst( 'sinHalfTurnSq' )
				const posRadiusNdc = min( max( baseRadiusNdc, float( 0 ) ), float( 1e18 ) )
				const foldBlend = min( delta1Len, delta2Len ).mul( cosHalfTurn )
					.mul( inverseSqrt( max( posRadiusNdc.mul( posRadiusNdc ).mul( sinHalfTurnSq ), float( 1e-18 ) ) ) )
					.smoothstep( 0.75, 1 )

				let foldMiterBlend
				if ( foldMode === 'geometry' ) {
					// Without a fragment clip, a smooth curve's miter may only grow to a
					// small limit (`FOLD_SMOOTH_LIMIT = 1.25`) before its rows split;
					// authored corners keep the miter threshold. Since
					// `2 / mix(L, 2 / T, a) == T / mix(0.5 * L * T, 1, a)`, a single division suffices.
					const threshold = authored
						? values._miterThreshold.div( mix( values._miterThreshold.mul( FOLD_SMOOTH_LIMIT * 0.5 ), float( 1 ), authored ) )
						: float( 2 / FOLD_SMOOTH_LIMIT )
					foldMiterBlend = dirSumLen.smoothstep( threshold.mul( 0.75 ), threshold ).mul( foldBlend )
				} else {
					foldMiterBlend = limitBlend.mul( foldBlend )
				}
				miterBlend = jointRow.select( foldMiterBlend, limitBlend ).toConst( 'miterBlend' )
				// 0 keeps both rows on the shared miter; 1 leaves each row butt-ended on
				// its own body, extended so the two pieces meet in the join. A
				// projected reversal has no usable miter at all and always splits.
				const splitWeight = max( float( 1 ).sub( miterBlend ), float( projectedReversal ) ).toConst( 'splitWeight' )

				if ( foldMode === 'geometry' ) {
					// Split rows overlap past the joint along their own bodies: zero while
					// mitered, growing with the split to the depth of the round join,
					// r·sin(θ/2). `sqrt(splitWeight * sinHalfTurnSq)` fuses the two roots.
					const radiusNdc = usesWideFold
						? ( this.sizeAttenuation
							? projScaleY.mul( w.mul( 0.5 ) ).mul( invSafeFinalW )
							: w.mul( invResY ) )
						: baseRadiusNdc
					foldReach = { jointRow, radiusNdc, extent: splitWeight.mul( sinHalfTurnSq ).max( 0 ).sqrt() }
				} else {
					// The clip disc only feeds the fragment clip, and a `toVar()` is
					// emitted whether or not anything reads it, so only this mode builds it.
					// For unit vectors, 2 / |d1 + d2| == 2 * inverseSqrt(max(4e-8, 2 + 2 * dot(d1, d2))).
					const sinHalfTurn = sinHalfTurnSq.sqrt().toConst( 'sinHalfTurn' )
					const miterFactor = float( 2 ).mul( inverseSqrt( max( float( 2 ).add( rawTurnDot.mul( 2 ) ), float( 4e-8 ) ) ) ).toConst( 'miterFactor' )
					// Clip radius as a multiple of the stroke radius. Smooth folds get the
					// round silhouette (plus the tolerance); authored corners keep their full
					// miter up to the limit, then melt continuously to round by twice the
					// limit instead of dropping to a notch.
					const roundFactor = min( miterFactor, float( 1 ).add( float( FOLD_TOLERANCE_PX ).div( max( foldRadiusPx, float( FOLD_TOLERANCE_PX ) ) ) ) )
					let clipFactor
					if ( authored ) {
						const limit = float( 2 ).div( values._miterThreshold )
						const melt = smoothstep( limit, limit.mul( 2 ), miterFactor )
						const authoredFactor = min( miterFactor, limit.sub( limit.sub( 1 ).mul( melt ) ) )
						clipFactor = mix( roundFactor, authoredFactor, authored ).toConst( 'clipFactor' )
					} else {
						clipFactor = roundFactor.toConst( 'clipFactor' )
					}

					const split = splitWeight.greaterThan( float( 0 ) )
					const clipsTip = clipFactor.lessThan( miterFactor.mul( 1 - 1e-3 ) )
					const foldJoint = jointRow.and( clipsTip.or( split ) ).toConst( 'foldJoint' )
					foldState = {
						pixelsPerNdc,
						invPixelsPerNdc,
						miterFactor,
						sinHalfTurn,
						radiusPx: foldRadiusPx,
						bodyLength: isOutgoing.select( delta2RawLen, delta1RawLen ),
						endFactor: foldJoint.select( max( clipFactor, float( 1 ) ), float( 0 ) ).toConst( 'foldEndFactor' ),
						splitRow: foldJoint.and( split ).toConst( 'foldSplitRow' ),
					}
				}
			}

			// Since `dot(perpFallback, perpRaw) = |dirSum|^2 / 2 >= 0` and `miterBlend == 0`
			// below `1.5e-6`, scaling `perpFallback` by `max(dirSumLen, 1e-4)` preserves the
			// exact blended direction without dividing by `dirSumLen` first, and guarantees
			// a strictly non-zero vector (> 1e-6) for a single `inverseSqrt` normalization.
			const unscaledPerp = perpFallback.mul(
				float( 1 ).sub( miterBlend ).mul( max( dirSumLen, float( 0.0001 ) ) )
			).add(
				perpRaw.mul( miterBlend )
			).toConst( 'blendedPerp' )
			const unitPerp = unscaledPerp.mul(
				inverseSqrt( max( dot( unscaledPerp, unscaledPerp ), float( 1e-20 ) ) )
			).toConst( 'unitPerp' )

			const miterHalfWidth = mix(
				w.mul( 0.5 ),
				w.div( max( dirSumLen, values._miterThreshold ) ),
				miterBlend
			).toConst( 'miterHalfWidth' )

			if ( receivingShadows ) {
				const shadowHalfWidth = this.sizeAttenuation ? w.mul( 0.5 ) : float( 0 )
				vShadowTube.assign( vec3( unitPerp, shadowHalfWidth ) )
			}

			const needsVec4Normal = !!( this.normalFn || this.vertexFn )
			const normal = ( needsVec4Normal
				? vec4( unitPerp.mul( miterHalfWidth ), 0, 1 )
				: unitPerp.mul( miterHalfWidth )
			).toVar( 'normal' )

			// Apply normal modifier if provided. Supported joins still pass their unit
			// bisector; a bounded fallback passes the owning body's direction so hooks
			// follow the same frame as the physical cross-section.
			if ( this.normalFn ) {
				const dir = vec2( unitPerp.y, unitPerp.x.negate() ).toConst( 'dir' )
				normal.assign( this.normalFn( normal, dir, dir1, dir2, progress, side ) )
			}

			if ( this.sizeAttenuation ) {
				// `lineWidth` is a full view/world-space width. Project the offset as
				// a 2D direction (z = 0, w = 0) via the first two projection columns.
				const projectedNormal = cameraProjectionMatrix.element( 0 ).xy.mul( normal.x ).add(
					cameraProjectionMatrix.element( 1 ).xy.mul( normal.y )
				)
				if ( needsVec4Normal ) normal.xy.assign( projectedNormal )
				else normal.assign( projectedNormal )
			} else {
				// `lineWidth` is a full CSS-pixel width. `resolution` is also CSS-sized:
				// the canvas still uses more physical pixels on high-DPR screens, but
				// the visible CSS size stays stable instead of being multiplied twice.
				if ( invAspect ) normal.x.mulAssign( invAspect )
				else normal.x.divAssign( aspect )
				const ndcScale = finalPosition.w.mul( 2 ).mul( invResY )
				if ( needsVec4Normal ) normal.xy.mulAssign( ndcScale )
				else normal.mulAssign( ndcScale )
			}

			if ( this.antialias ) {
				// Measure the emitted half-extent in device pixels, pad it outward by
				// half a pixel, and rescale the coordinate so |vAaCoord| == 1 still
				// marks the *unpadded* edge. The fragment band is then centred on the
				// real silhouette instead of eaten out of the stroke.
				const normalXY = needsVec4Normal ? normal.xy : normal
				const halfNdc = normalXY.mul( invSafeFinalW ).toConst( 'halfNdc' )
				const halfPx = vec2(
					halfNdc.x.mul( values.resolution.x ),
					halfNdc.y.mul( values.resolution.y )
				).mul( float( 0.5 ).mul( values.dpr ) ).length().toConst( 'halfPx' )
				// The pad rides along the miter bisector, so at a corner only
				// cos(theta/2) of it lands perpendicular to the stroke. Divide that
				// back out, bounded by the miter limit — which already bounds how far
				// the bisector itself may stretch. |dirSum| / 2 is cos(theta/2), and
				// the fallback cross-section has no bisector stretch to undo.
				const cosHalfAngle = mix(
					float( 1 ),
					max( dirSumLen.mul( 0.5 ), values._miterThreshold.mul( 0.5 ) ),
					miterBlend
				).toConst( 'cosHalfAngle' )
				const edgePad = float( AA_EDGE_PADDING_PX ).div( max( cosHalfAngle, float( 1e-4 ) ) ).toConst( 'edgePad' )
				const paddedHalfPx = max( halfPx, float( AA_MINIMUM_HALF_PX ) ).add( edgePad ).toConst( 'paddedHalfPx' )
				const aaScale = paddedHalfPx.div( max( halfPx, float( 1e-6 ) ) ).toConst( 'aaScale' )
				if ( needsVec4Normal ) normal.xy.mulAssign( aaScale )
				else normal.mulAssign( aaScale )
				// A stroke thinner than one device pixel can no longer lose width to
				// the geometry clamp above, so fade it by its true coverage instead.
				vAa.assign( vec2( side.mul( aaScale ), min( float( 1 ), halfPx.mul( 2 ) ) ) )
			}

			// Collapse a vertex whose own incident body has no projected length onto
			// its centerline rather than pushing it outside the frustum. A join-fill
			// triangle spans two different bodies, so an off-frustum sentinel on one
			// pair would stretch a wedge across the viewport. Gate the offset (a
			// select, never a multiply — NaN * 0 is still NaN) so `normalFn`,
			// `sizeAttenuation` and `vertexFn` keep running on the collapsed row.
			// This matches what the shadow path already does with `bodyVisible`.
			const bodyVisible = isOutgoing.and( hasDelta2 ).or( isOutgoing.not().and( hasDelta1 ) )
			const normalOffset = needsVec4Normal ? normal.xy : normal
			finalPosition.xy.addAssign( bodyVisible.select( normalOffset, vec2( 0 ) ).mul( side ) )
			if ( foldReach ) {
				// Geometry mode: split rows overlap past the joint along their own body.
				// `jointRow` already requires `hasBothDirections`, which implies `bodyVisible`.
				const { jointRow, radiusNdc, extent } = foldReach
				const ownBodyDirection = mix( projectedDir1, projectedDir2.negate(), outWeight )
				const reach = ownBodyDirection.mul( extent.mul( radiusNdc ) )
				const reachX = invAspect ? reach.x.mul( invAspect ) : reach.x.div( aspect )
				finalPosition.xy.addAssign( jointRow.select( vec2( reachX, reach.y ).mul( finalPosition.w ), vec2( 0 ) ) )
			}

			if ( foldState ) {
				const { pixelsPerNdc, invPixelsPerNdc, miterFactor, sinHalfTurn, radiusPx, bodyLength, endFactor, splitRow } = foldState

				// A split row reaches past the joint along its own body just far enough
				// to cover its half of the clipped join: min(factor, miter) · r · sin(θ/2).
				const ownBodyDirection = mix( projectedDir1, projectedDir2.negate(), outWeight )
				const reachPx = min( endFactor, miterFactor ).mul( radiusPx ).mul( sinHalfTurn ).add( FOLD_EXTENSION_PADDING_PX )
				const reach = ownBodyDirection.mul( reachPx.mul( invPixelsPerNdc ) )
				const reachX = invAspect ? reach.x.mul( invAspect ) : reach.x.div( aspect )
				const reachClip = vec2( reachX, reach.y ).mul( finalPosition.w )
				finalPosition.xy.addAssign( splitRow.select( reachClip, vec2( 0 ) ) )

				// Segment frame of this row's body, in device pixels (y up).
				const segmentStart = isOutgoing.select( currentP, prevP ).mul( pixelsPerNdc ).toConst( 'foldSegmentStart' )
				const segmentLength = bodyLength.mul( pixelsPerNdc ).toConst( 'foldSegmentLength' )
				const rawAlong = mix( projectedDir1, projectedDir2, outWeight )
				const along = bodyVisible.select( rawAlong, vec2( 1, 0 ) ).toConst( 'foldAlong' )
				const across = vec2( along.y.negate(), along.x )
				const affine = vec2( finalPosition.x.mul( aspect ), finalPosition.y ).mul( pixelsPerNdc ).sub( segmentStart.mul( finalPosition.w ) )
				vFoldFrame.assign( vec4( dot( affine, along ), dot( affine, across ), finalPosition.w, segmentLength ) )

				vFoldEnds.assign( vec4(
					outWeight,
					outWeight.mul( endFactor ),
					float( 1 ).sub( outWeight ).mul( endFactor ),
					radiusPx
				) )

				// Split rows overlap; each keeps the side of the bisector its own body
				// leaves from. Mitered rows already meet on it exactly, and testing it
				// at the pixel centre there would drop multisamples the row's own
				// triangle legitimately covers.
				const bisectorSign = outWeight.mul( 2 ).sub( 1 )
				const ownSide = projectedDir1.add( projectedDir2 ).mul( bisectorSign )
				const ownNormal = splitRow.select( vec2( dot( ownSide, along ), dot( ownSide, across ) ), vec2( 0 ) )
				const inWeight = float( 1 ).sub( outWeight )
				vFoldSplit.assign( vec4( ownNormal.mul( outWeight ), ownNormal.mul( inWeight ) ) )
			}

			// Apply vertex modifier if provided
			if ( this.vertexFn ) {
				finalPosition.assign( this.vertexFn( finalPosition, normal, progress, side ) )
			}

			// `bodyVisible` used to double as the NaN sink for the whole vertex, so
			// keep an explicit one now that it only gates the offset. NaN fails every
			// comparison, so the self-equality test is false exactly when it matters.
			const positionFinite = finalPosition.x.equal( finalPosition.x )
				.and( finalPosition.y.equal( finalPosition.y ) )
				.and( finalPosition.z.equal( finalPosition.z ) )
				.and( finalPosition.w.equal( finalPosition.w ) )
			if ( fogDepth ) {
				// The stroke offsets only move clip xy, so every emitted vertex keeps
				// its centerline point's depth. A parked vertex still gets a finite
				// one: the triangles it touches would otherwise interpolate NaN fog.
				vViewZ.assign( positionFinite.select( viewPosition.z, float( 0 ) ) )
			}
			return positionFinite.select( finalPosition, vec4( 2, 2, 2, 1 ) )
		} )()
		let uvCoords = null
		if ( readsUV ) {
			uvCoords = this._usesProceduralUV
				? vec2( vProgress, float( 0.5 ).sub( fragmentSide.mul( 0.5 ) ) )
				: uv()
			if ( values.repeat ) uvCoords = uvCoords.mul( values.repeat )
			if ( values.mapOffset ) uvCoords = uvCoords.add( values.mapOffset )
			if ( this.uvFn ) {
				const baseUvCoords = uvCoords
				uvCoords = Fn( () => {
					const coords = baseUvCoords.toVar( 'uvCoords' )
					coords.assign( this.uvFn( coords, vProgress, fragmentSide ) )
					return coords
				} )()
			} else if ( values.repeat || values.mapOffset ) {
				uvCoords = uvCoords.toConst( 'uvCoords' )
			}
		}
		// Folded-join coverage: 1 away from any clipped end, the disc's box-filter
		// coverage past one. The opacity node applies it last, after every
		// derivative and texture sample, and never through `maskNode`: the shadow
		// pass would inherit that without the varyings it reads.
		const foldCoverage = foldMode === 'exact' ? exactFoldCoverageFn().toVar( 'foldCoverageValue' ) : null
		this._foldCoverageNode = foldCoverage
		const foldBlended = this._isBlended()

		// Color node
		const baseColorNode = this._needsVaryingColor ? vColor : vec4( values.color, 1 )
		const hasColorModifiers = Boolean( values.gradient || ( this.map && this.map.value ) || this.fragmentColorFn )
		this.colorNode = hasColorModifiers ? Fn( () => {
			let color = baseColorNode.toVar( 'color' )
			if ( values.gradient ) {
				let gradientFactor = vProgress.toVar( 'gradientFactor' )

				// Apply gradient modifier if provided
				if ( this.gradientFn ) {
					gradientFactor.assign( this.gradientFn( gradientFactor, fragmentSide ) )
				}

				color.rgb.assign( mix( color.rgb, values.gradient, gradientFactor ) )
			}

			if ( this.map && this.map.value ) {
				color.mulAssign( this.map.sample( uvCoords ) )
			}

			// Apply fragment color modifier if provided
			if ( this.fragmentColorFn ) {
				color.assign( this.fragmentColorFn( color, uvCoords, vProgress, fragmentSide ) )
			}

			return color
		} )() : baseColorNode

		// Opacity node
		const hasAlphaModifiers = Boolean(
			this.antialias ||
			( foldCoverage && foldBlended ) ||
			( this.alphaMap && this.alphaMap.value ) ||
			values.opacity ||
			this.opacityFn ||
			this.fragmentAlphaFn
		)
		const hasOpacityNode = Boolean(
			hasAlphaModifiers ||
			foldCoverage ||
			values.dashCount ||
			this.discardFn
		)
		// Default to literal `float( 1 )` rather than `null` so Three.js NodeMaterial
		// does not allocate a fallback `materialOpacity` uniform on every opaque line.
		this.opacityNode = hasOpacityNode ? Fn( () => {
			let alpha = hasAlphaModifiers ? float( 1 ).toVar( 'alpha' ) : float( 1 )

			if ( this.antialias ) {
				// Evaluated before any Discard so the derivative stays in uniform
				// control flow. `fwidth` is the Manhattan sum and overestimates the
				// gradient by up to sqrt(2) on diagonal edges, which would blur them;
				// take the real gradient length instead. Coverage under a box filter
				// is linear in distance, so no smoothstep here either.
				// Differentiate the SIGNED coordinate: dFdx( abs( v ) ) folds toward zero
				// in any 2x2 quad straddling the mid-line, and on a two-pixel padded
				// strip that is most of them, so the gradient under-reads and coverage
				// clamps to 1 wherever the centerline happens to fall.
				const aaCoord = vAa.x
				const gradient = vec2( dFdx( aaCoord ), dFdy( aaCoord ) ).length().toVar( 'aaGradient' )
				const edge = aaCoord.abs().toVar( 'aaEdge' )
				// `(1 - edge) / gradient + 0.5` is the distance in pixels from this
				// sample to the nearer edge, offset to the pixel centre — box coverage
				// for a strip wider than the filter. A narrower strip is capped by its
				// own width, which is what `vAa.y` carries, so the two combine
				// with min(): multiplying them would attenuate a sub-pixel line twice.
				const coverage = float( 1 ).sub( edge ).div( max( gradient, float( 1e-6 ) ) )
					.add( 0.5 ).clamp( 0, 1 )
				alpha.mulAssign( min( coverage, vAa.y ) )
			}

			if ( foldCoverage && foldBlended ) {
				alpha.mulAssign( foldCoverage )
			}

			if ( this.alphaMap && this.alphaMap.value ) {
				alpha.mulAssign( this.alphaMap.sample( uvCoords ).r )
			}

			if ( values.opacity ) {
				alpha.mulAssign( values.opacity )
			}

			// Apply opacity modifier if provided
			if ( this.opacityFn ) {
				alpha.assign( this.opacityFn( alpha, vProgress, fragmentSide ) )
			}

			if ( values.dashCount ) {
				let cyclePosition = fract( vProgress.mul( values.dashCount ).add( values.dashOffset ) ).toVar( 'cyclePosition' )

				// Apply dash modifier if provided
				if ( this.dashFn ) {
					cyclePosition.assign( this.dashFn( cyclePosition, vProgress, fragmentSide ) )
				}

				// dashRatio represents a dash portion: 0.1 = 10% dash, 90% gap
				Discard( cyclePosition.greaterThan( values.dashRatio ) )
			}

			if ( this.discardFn ) {
				Discard( this.discardFn( vProgress, fragmentSide, uvCoords ) )
			}

			// Apply fragment alpha modifier if provided
			if ( this.fragmentAlphaFn ) {
				alpha.assign( this.fragmentAlphaFn( alpha, uvCoords, vProgress, fragmentSide ) )
			}

			// An opaque line keeps a pixel whose centre is inside the arc, so the
			// clip lands on the silhouette rather than half a pixel outside it.
			if ( foldCoverage ) {
				Discard( foldBlended ? foldCoverage.lessThanEqual( 0 ) : foldCoverage.lessThan( 0.5 ) )
			}

			return alpha
		} )() : float( 1 )

	}

	copy( source ) {
		super.copy( source )

		if ( source.options ) {
			this.buildLine( { ...source.options } )
		}

		// Copy classic material properties
		this.transparent = source.transparent
		this.depthWrite = source.depthWrite
		this.depthTest = source.depthTest
		this.wireframe = source.wireframe

		// Copy feature flags
		this.alphaTest = source.alphaTest
		this.sizeAttenuation = source.sizeAttenuation
		this.antialias = source.antialias

		// Copy uniform values
		if ( source.lineWidth && this.lineWidth ) this.lineWidth.value = source.lineWidth.value

		// Copy uniforms (guard on source having the uniform)
		if ( source.opacity && this.opacity ) this.opacity.value = source.opacity.value
		if ( source.map && this.map ) this.map.value = source.map.value
		if ( source.alphaMap && this.alphaMap ) this.alphaMap.value = source.alphaMap.value
		if ( source.gradient && this.gradient ) this.gradient.value.copy( source.gradient.value )
		if ( source.dashCount && this.dashCount ) this.dashCount.value = source.dashCount.value
		if ( source.dashRatio && this.dashRatio ) this.dashRatio.value = source.dashRatio.value
		if ( source.dashOffset && this.dashOffset ) this.dashOffset.value = source.dashOffset.value
		if ( source._miterLimit !== undefined && this._miterThreshold ) {
			this.miterLimit = source._miterLimit
		}
		if ( source.color && this.color ) this.color.value.copy( source.color.value )
		if ( source.resolution && this.resolution ) this.resolution.value.copy( source.resolution.value )
		if ( source.repeat && this.repeat ) this.repeat.value.copy( source.repeat.value )
		if ( source.mapOffset && this.mapOffset ) this.mapOffset.value.copy( source.mapOffset.value )
		if ( source.dpr && this.dpr ) this.dpr.value = source.dpr.value

		// Copy node hooks
		this.positionFn = source.positionFn
		this.previousFn = source.previousFn
		this.nextFn = source.nextFn
		this.widthFn = source.widthFn
		this.normalFn = source.normalFn
		this.colorFn = source.colorFn
		this.gradientFn = source.gradientFn
		this.opacityFn = source.opacityFn
		this.dashFn = source.dashFn
		this.uvFn = source.uvFn
		this.vertexFn = source.vertexFn
		this.fragmentColorFn = source.fragmentColorFn
		this.fragmentAlphaFn = source.fragmentAlphaFn
		this.discardFn = source.discardFn
		this.gpuPositionNode = source.gpuPositionNode

		return this
	}

	static get type() {
		return 'MeshLineNodeMaterial'
	}

}

export { MeshLineNodeMaterial }
export default MeshLineNodeMaterial
