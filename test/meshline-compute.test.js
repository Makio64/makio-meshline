import assert from 'node:assert/strict'
import test from 'node:test'

import { Fn, vec3 } from 'three/tsl'
import { Group } from 'three/webgpu'

import MeshLineComputeDefault, { MeshLineCompute as MeshLineComputeNamed } from '../src/MeshLineCompute.js'
import MeshLineDefault, { MeshLine, MeshLineCompute } from '../src/index.js'
import { createRenderer } from './helpers/shaderBuilder.js'

const STORAGE_FIELDS = [
	['positionBuffer', 3],
	['velocityBuffer', 3],
	['baseBuffer', 4],
	['seedBuffer', 4],
	['distanceBuffer', 1],
]

const snapshotStorage = line => Object.fromEntries(
	STORAGE_FIELDS.map( ( [name] ) => [name, Array.from( line[name].array )] )
)

test( 'MeshLineCompute is available through the public and direct module exports', () => {
	assert.equal( MeshLineCompute, MeshLineComputeDefault )
	assert.equal( MeshLineComputeNamed, MeshLineComputeDefault )
	assert.equal( MeshLineDefault, MeshLine )

	const line = new MeshLineCompute()
	assert.ok( line instanceof MeshLine )
	assert.equal( line.type, 'MeshLineCompute' )
	assert.equal( line.isMeshLineCompute, true )
	line.dispose()
} )

test( 'compute options normalize values while reserved topology options stay compute-managed', () => {
	const line = new MeshLineCompute( {
		curveCount: 3.9,
		pointsPerCurve: 5.9,
		segments: 99,
		curveLength: Infinity,
		bounds: 0,
		damping: 2,
		mouseRadius: -4,
		audioLevel: -2,
		mode: 'field',
		mouseTarget: { x: 1, y: 2 },
		lines: new Float32Array( [0, 0, 0, 1, 0, 0] ),
		closed: true,
		surface: true,
		gpuPositionNode: () => null,
		instanceCount: 99,
		needsPrevious: true,
		needsNext: true,
		lineWidth: 0.75,
	} )

	assert.deepEqual( line._computeOptions, {
		curveCount: 3,
		pointsPerCurve: 5,
		curveLength: 4,
		bounds: 0.001,
		damping: 1,
		curlStrength: 4,
		flowSpeed: 1,
		homeStrength: 1.4,
		mouseStrength: 8,
		mouseRadius: 0.001,
		audioLevel: 0,
		depthStrength: 0,
		textureStrength: 0,
		mode: 2,
		stiffness: 1,
	} )
	assert.deepEqual( line._uMouse.value.toArray(), [1, 2, 0] )
	assert.equal( line._options.segments, 1 )
	assert.equal( line._options.closed, false )
	assert.equal( line._options.surface, false )
	assert.equal( line._options.gpuPositionNode, null )
	assert.equal( line._options.instanceCount, -1 )
	assert.equal( line._options.needsPrevious, undefined )
	assert.equal( line._options.needsNext, undefined )
	assert.equal( line._options.lineWidth, 0.75 )

	assert.equal( line.configure( {
		curveCount: 0,
		segments: 0,
		mode: 'unknown',
		mouse: [-3, 4, 5],
	} ), line )
	assert.equal( line._computeOptions.curveCount, 1 )
	assert.equal( line._computeOptions.pointsPerCurve, 2 )
	assert.equal( line._computeOptions.mode, 0 )
	assert.deepEqual( line._uMouse.value.toArray(), [-3, 4, 5] )
	assert.equal( line.clearMouse(), line )
	assert.deepEqual( line._uMouse.value.toArray(), [100000, 100000, 100000] )
	line.dispose()
} )

test( 'build and rebuild size storage buffers from curve topology', () => {
	const line = new MeshLineCompute( { curveCount: 2, pointsPerCurve: 4 } )

	for ( const [name] of STORAGE_FIELDS ) assert.equal( line[name], null )
	assert.equal( line.build(), line )
	for ( const [name, itemSize] of STORAGE_FIELDS ) {
		assert.equal( line[name].isStorageBufferAttribute, true )
		assert.equal( line[name].count, 8 )
		assert.equal( line[name].itemSize, itemSize )
		assert.ok( Array.from( line[name].array ).every( Number.isFinite ) )
	}
	assert.equal( line._options.instanceCount, 2 )
	assert.equal( line._options.segments, 3 )
	assert.equal( line._options.closed, false )
	assert.equal( line._options.surface, false )
	assert.equal( line._options.frustumCulled, false )
	assert.equal( line.frustumCulled, false )

	const initialPositionBuffer = line.positionBuffer
	assert.equal( line.configure( { curveCount: 3.8, pointsPerCurve: 6.9 } ).rebuild(), line )
	assert.notEqual( line.positionBuffer, initialPositionBuffer )
	for ( const [name] of STORAGE_FIELDS ) assert.equal( line[name].count, 18 )
	assert.equal( line._options.instanceCount, 3 )
	assert.equal( line._options.segments, 5 )

	const resizedPositionBuffer = line.positionBuffer
	const resizedPositions = Array.from( resizedPositionBuffer.array )
	assert.equal( line.curveLength( 8 ).rebuild(), line )
	assert.equal( line.positionBuffer, resizedPositionBuffer )
	assert.notDeepEqual( Array.from( line.positionBuffer.array ), resizedPositions )
	line.dispose()
} )

test( 'reset restores deterministic seeded storage and dispose releases facade references', () => {
	const line = new MeshLineCompute( { curveCount: 2, pointsPerCurve: 3 } ).build()
	const seeded = snapshotStorage( line )
	const versions = Object.fromEntries( STORAGE_FIELDS.map( ( [name] ) => [name, line[name].version] ) )

	for ( const [name] of STORAGE_FIELDS ) line[name].array.fill( Number.NaN )
	assert.equal( line.reset(), line )
	assert.deepEqual( snapshotStorage( line ), seeded )
	for ( const [name] of STORAGE_FIELDS ) assert.equal( line[name].version, versions[name] + 1 )

	const parent = new Group()
	parent.add( line )
	let geometryDisposals = 0
	let materialDisposals = 0
	line.geometry.addEventListener( 'dispose', () => geometryDisposals++ )
	line.material.addEventListener( 'dispose', () => materialDisposals++ )
	line.dispose()

	assert.equal( line.parent, null )
	for ( const [name] of STORAGE_FIELDS ) assert.equal( line[name], null )
	assert.equal( line._computeNode, null )
	assert.equal( line._distanceComputeNode, null )
	assert.equal( line._distanceSampleNode, null )
	assert.equal( line._computeBuilt, false )
	assert.equal( geometryDisposals, 1 )
	assert.equal( materialDisposals, 1 )
	assert.equal( line.reset(), line )
} )

test( 'step fails open without WebGPU compute and dispatches through a CPU stub', () => {
	const line = new MeshLineCompute( { curveCount: 2, pointsPerCurve: 3 } )
	const warnings = []
	const originalWarn = console.warn
	console.warn = message => warnings.push( message )

	try {
		assert.equal( line.step( null ), false )
		assert.equal( line.step( {} ), false )
	} finally {
		console.warn = originalWarn
	}

	assert.equal( warnings.length, 1 )
	assert.match( warnings[0], /WebGPURenderer\.compute\(\) is required/ )
	assert.equal( line._built, true )
	assert.equal( line._time, 0 )

	const dispatched = []
	const renderer = { compute: node => dispatched.push( node ) }
	assert.equal( line.step( renderer, 10 ), true )
	assert.deepEqual( dispatched, [[line._computeNode, line._distanceComputeNode]] )
	assert.equal( line._uDelta.value, 1 / 15 )
	assert.equal( line._time, 1 / 15 )
	line.dispose()
} )

test( 'stiffness clamps to a unit blend and feeds the constraint uniform', () => {
	const line = new MeshLineCompute( { stiffness: 0.4 } )
	assert.equal( line._computeOptions.stiffness, 0.4 )
	assert.equal( line._uStiffness.value, 0.4 )
	assert.equal( line.stiffness( 3 ), line )
	assert.equal( line._uStiffness.value, 1 )
	assert.equal( line.stiffness( -1 )._uStiffness.value, 0 )
	assert.equal( line.stiffness( Number.NaN )._uStiffness.value, 0 )
	assert.equal( 'stiffness' in line._options, false, 'stiffness must stay a compute-managed option' )
} )

// Two curves of three points: one straight up, one bent in the XZ plane.
const HOMES = [0, 0, 0, 0, 1, 0, 0, 3, 0, 2, 0, 0, 2, 0, 2, 2, 0, 3]

const captureWarnings = run => {
	const warnings = []
	const originalWarn = console.warn
	console.warn = message => warnings.push( message )
	try {
		run()
	} finally {
		console.warn = originalWarn
	}
	return warnings
}

test( 'homes replace the generated crown and set the curve count', () => {
	const homes = new Float32Array( HOMES )
	const line = new MeshLineCompute( { curveCount: 5, pointsPerCurve: 3, bounds: 4, homes } ).build()

	assert.equal( line._computeOptions.curveCount, 2 )
	assert.equal( line._options.instanceCount, 2 )
	assert.deepEqual( Array.from( line.positionBuffer.array ), HOMES )
	assert.ok( line.velocityBuffer.array.every( value => value === 0 ), 'curves start at rest on their homes' )
	assert.deepEqual( Array.from( line.distanceBuffer.array ), [0, 1, 3, 0, 2, 3] )

	// xyz is the home, w the point's progress from root to tip.
	const base = Array.from( line.baseBuffer.array )
	assert.deepEqual( base.slice( 0, 12 ), [0, 0, 0, 0, 0, 1, 0, 0.5, 0, 3, 0, 1] )
	assert.deepEqual( base.slice( 20 ), [2, 0, 3, 1] )

	// Two seeds per curve, one per point, then the curve's rank.
	const seed = line.seedBuffer.array
	assert.deepEqual( [seed[0], seed[1]], [seed[4], seed[5]] )
	assert.notEqual( seed[0], seed[12] )
	assert.notEqual( seed[2], seed[6] )
	assert.deepEqual( [seed[3], seed[15]], [0, 1] )
	assert.ok( seed.every( value => value >= 0 && value <= 1 ) )
	line.dispose()
} )

test( 'homes set again move the rest curves and keep the simulated state until reset', () => {
	const line = new MeshLineCompute( { pointsPerCurve: 3, bounds: 5, homes: new Float32Array( HOMES ) } ).build()
	const computeNode = line._computeNode
	const versions = { position: line.positionBuffer.version, base: line.baseBuffer.version }
	// What the GPU would have simulated by now.
	line.positionBuffer.array.fill( 7 )

	const moved = new Float32Array( HOMES ).map( value => value + 1 )
	assert.equal( line.homes( moved ), line )
	assert.equal( line._built, true, 'as many values need no rebuild' )
	assert.equal( line._computeNode, computeNode, 'and no new compute pipeline' )
	assert.equal( line.baseBuffer.array[0], 1 )
	assert.equal( line.baseBuffer.version, versions.base + 1 )
	assert.ok( line.positionBuffer.array.every( value => value === 7 ), 'the curves spring to the new homes from where they are' )
	assert.equal( line.positionBuffer.version, versions.position )

	line.reset()
	assert.deepEqual( Array.from( line.positionBuffer.array ), Array.from( moved ) )
	assert.equal( line.positionBuffer.version, versions.position + 1 )

	// Another number of curves is another storage.
	line.homes( new Float32Array( HOMES.slice( 0, 9 ) ) )
	assert.equal( line._built, false )
	line.build()
	assert.equal( line.positionBuffer.count, 3 )
	assert.notEqual( line._computeNode, computeNode )
	line.dispose()
} )

test( 'homes that cannot be used warn and leave the crown', () => {
	const line = new MeshLineCompute( { curveCount: 2, pointsPerCurve: 3 } ).build()
	const crown = Array.from( line.positionBuffer.array )

	const badLength = captureWarnings( () => line.homes( new Float32Array( 10 ) ) )
	assert.equal( badLength.length, 1 )
	assert.match( badLength[0], /a multiple of 9 values, and got 10/ )
	assert.deepEqual( Array.from( line.positionBuffer.array ), crown )

	// pointsPerCurve() after homes() leaves homes of another size behind.
	const stale = new MeshLineCompute( { pointsPerCurve: 3, homes: new Float32Array( HOMES ) } ).pointsPerCurve( 4 )
	const mismatch = captureWarnings( () => stale.build().reset() )
	assert.equal( mismatch.length, 1, 'warned once' )
	assert.match( mismatch[0], /the generated crown is used/ )
	assert.equal( stale.positionBuffer.count, 8 )

	const clamped = new MeshLineCompute( { pointsPerCurve: 3, bounds: 2, homes: new Float32Array( HOMES ) } )
	const reach = captureWarnings( () => clamped.build() )
	assert.equal( reach.length, 1 )
	assert.match( reach[0], /homes reach 3\.00 from the origin and bounds is 2/ )

	const restored = new MeshLineCompute( { curveCount: 2, pointsPerCurve: 3, homes: new Float32Array( HOMES ) } ).build()
	assert.equal( restored.homes( null ), restored )
	assert.deepEqual( Array.from( restored.build().positionBuffer.array ), crown )
	for ( const each of [line, stale, clamped, restored] ) each.dispose()
} )

test( 'pinRoots and forceFn reach the compute shader', () => {
	const renderer = createRenderer( false )
	const computeShader = line => {
		const builder = renderer.backend.createNodeBuilder( null, renderer )
		builder.compute = line._computeNode
		return builder.build().computeShader
	}
	const PIN = /if \( \( \( object\.\w+ > 0\.5 \) && \( pointProgress <= 0\.0 \) \) \)/

	const plain = new MeshLineCompute( { curveCount: 2, pointsPerCurve: 4 } ).build()
	assert.equal( plain._uPinRoots.value, 0 )
	assert.match( computeShader( plain ), PIN, 'the pin is a uniform: toggling it compiles nothing' )
	assert.equal( plain.pinRoots()._uPinRoots.value, 1 )
	assert.equal( plain.pinRoots( false )._uPinRoots.value, 0 )

	// A Fn destructures its six arguments from one array.
	const names = []
	const spring = new MeshLineCompute( {
		curveCount: 2,
		pointsPerCurve: 4,
		pinRoots: true,
		forceFn: Fn( ( [force, position, velocity, home, progress, seed] ) => {
			names.push( force.isNode, position.isNode, velocity.isNode, home.isNode, progress.isNode, seed.isNode )
			return home.sub( position ).mul( 12.5 ).sub( velocity.mul( 0.25 ) ).add( vec3( 0, progress.mul( seed.x ), 0 ) )
		} ),
	} ).build()
	assert.equal( spring._uPinRoots.value, 1 )
	const springShader = computeShader( spring )
	assert.deepEqual( names, [true, true, true, true, true, true] )
	assert.match( springShader, /force = \(.*vec3<f32>\( 12\.5 \)/ )
	assert.match( springShader, /pointProgress \* \w+\.value\[ instanceIndex \]\.x/ )

	// A plain function takes them one by one, and may build on the built-in force.
	const computeNode = plain._computeNode
	assert.equal( plain.forceFn( force => force.mul( 3.25 ) ), plain )
	assert.equal( plain._built, false, 'a new force is a new simulation' )
	plain.build()
	assert.notEqual( plain._computeNode, computeNode )
	assert.match( computeShader( plain ), /force = \( force \* vec3<f32>\( 3\.25 \) \)/ )

	plain.forceFn( null ).build()
	assert.doesNotMatch( computeShader( plain ), /3\.25/ )
	assert.equal( 'forceFn' in plain._options, false, 'the hook stays out of the render material' )
	plain.dispose()
	spring.dispose()
} )

test( 'collideFn moves points out in both passes, as velocity', () => {
	const renderer = createRenderer( false )
	const shaderOf = node => {
		const builder = renderer.backend.createNodeBuilder( null, renderer )
		builder.compute = node
		return builder.build().computeShader
	}

	const plain = new MeshLineCompute( { curveCount: 2, pointsPerCurve: 4 } ).build()
	assert.doesNotMatch( shaderOf( plain._computeNode ), /collidedPosition/ )
	assert.doesNotMatch( shaderOf( plain._distanceComputeNode ), /constraintSegmentLength/ )

	// A floor at y = 0.25: a Fn destructures its three arguments from one array.
	const names = []
	const computeNode = plain._computeNode
	assert.equal( plain.collideFn( Fn( ( [position, home, progress] ) => {
		names.push( position.isNode, home.isNode, progress.isNode )
		return vec3( position.x, position.y.max( 0.25 ), position.z )
	} ) ), plain )
	assert.equal( plain._built, false, 'a new collision is a new simulation' )
	plain.build()
	assert.notEqual( plain._computeNode, computeNode )

	// After the move: the position takes the collided point, and the velocity the move over the step.
	const motion = shaderOf( plain._computeNode )
	assert.match( motion, /collidedPosition = vec3<f32>\( \w+\.value\[ instanceIndex \]\.x, max\( \w+\.value\[ instanceIndex \]\.y, 0\.25 \)/ )
	assert.match( motion, /\( collidedPosition - \w+\.value\[ instanceIndex \] \) \/ vec3<f32>\( object\.\w+ \)/ )
	// The constraint moves the corrected point, and the arc length follows it.
	const constraint = shaderOf( plain._distanceComputeNode )
	assert.match( constraint, /constraintPoint = vec3<f32>\( constraintPoint\.x, max\( constraintPoint\.y, 0\.25 \), constraintPoint\.z \)/ )
	assert.match( constraint, /constraintSegmentLength = length\( \( constraintPoint - distancePoint0 \) \)/ )
	assert.match( constraint, /accumulatedDistance = \( accumulatedDistance \+ constraintSegmentLength \)/ )
	assert.deepEqual( names, [true, true, true, true, true, true], 'once in each pass' )

	plain.collideFn( null ).build()
	assert.doesNotMatch( shaderOf( plain._computeNode ), /collidedPosition/ )
	assert.equal( 'collideFn' in plain._options, false, 'the hook stays out of the render material' )
	plain.dispose()
} )

test( 'forceFn skips built-in flow/mouse force when force is unused, fragment hooks keep zero vertex attributes, and compute warns on bad hooks or aliases', () => {
	const renderer = createRenderer( false )
	const shaderOf = node => {
		const builder = renderer.backend.createNodeBuilder( null, renderer )
		builder.compute = node
		return builder.build().computeShader
	}

	// 1. Both a TSL Fn and a plain function ignoring `force` prune curl/sin/cos/mouseForce completely
	const customFn = new MeshLineCompute( {
		curveCount: 4,
		pointsPerCurve: 8,
		forceFn: Fn( ( [, position, , home, progress] ) => home.sub( position ).mul( 40 ).add( vec3( progress, 0, 0 ) ) ),
		fragmentColorFn: ( color, lineUv ) => color.mul( lineUv.x ),
	} ).build()
	const customFnShader = shaderOf( customFn._computeNode )
	assert.doesNotMatch( customFnShader, /\bcurl\b|\bmouseForce\b|\bsin\s*\(|\bcos\s*\(/ )
	assert.deepEqual( Object.keys( customFn.geometry.attributes ), ['position'] )

	const customPlain = new MeshLineCompute( {
		curveCount: 4,
		pointsPerCurve: 8,
		forceFn: ( _force, position, _velocity, home ) => home.sub( position ).mul( 10 ),
	} ).build()
	const customPlainShader = shaderOf( customPlain._computeNode )
	assert.doesNotMatch( customPlainShader, /\bcurl\b|\bmouseForce\b|\bsin\s*\(|\bcos\s*\(/ )

	// 2. Non-destructured Fn on forceFn/collideFn warns clearly, and `count` alias suggests `curveCount`
	const warnings = captureWarnings( () => {
		new MeshLineCompute( {
			curveCount: 2,
			pointsPerCurve: 3,
			count: 5,
			forceFn: Fn( ( force, pos ) => force.add( pos ) ),
			collideFn: Fn( ( pos, home ) => pos.add( home.mul( 0 ) ) ),
		} ).build().dispose()
	} )
	assert.ok( warnings.some( w => /unknown option "count"/.test( w ) && /curveCount/.test( w ) ) )
	assert.ok( warnings.some( w => /forceFn is Fn\(/.test( w ) ) )
	assert.ok( warnings.some( w => /collideFn is Fn\(/.test( w ) ) )

	customFn.dispose()
	customPlain.dispose()
} )

test( '_restLengthBuffer precomputes rest lengths, omits baseBuffer from constraint shader when !collideFn, and releases on dispose', () => {
	const renderer = createRenderer( false )
	const shaderOf = node => {
		const builder = renderer.backend.createNodeBuilder( null, renderer )
		builder.compute = node
		return builder.build().computeShader
	}

	const homes = new Float32Array( HOMES )
	const line = new MeshLineCompute( { pointsPerCurve: 3, bounds: 7, homes } ).build()
	assert.equal( line._restLengthBuffer.isStorageBufferAttribute, true )
	assert.equal( line._restLengthBuffer.count, 6 )
	assert.equal( line._restLengthBuffer.itemSize, 1 )
	assert.deepEqual( Array.from( line._restLengthBuffer.array ), [0, 1, 2, 0, 2, 1] )

	// Without collideFn, the distance constraint reads precomputed rest lengths with 0 `length(` calls.
	const defaultConstraint = shaderOf( line._distanceComputeNode )
	assert.equal( ( defaultConstraint.match( /\blength\s*\(/g ) || [] ).length, 0 )
	assert.equal( ( defaultConstraint.match( /var<storage,\s*read>/g ) || [] ).length, 1 )

	// Updating homes with keepState=true updates _restLengthBuffer too.
	const stretched = new Float32Array( HOMES ).map( value => value * 2 )
	const restVersion = line._restLengthBuffer.version
	line.homes( stretched )
	assert.equal( line._restLengthBuffer.version, restVersion + 1 )
	assert.deepEqual( Array.from( line._restLengthBuffer.array ), [0, 2, 4, 0, 4, 2] )

	// reset() refreshes _restLengthBuffer alongside the other storage buffers.
	line._restLengthBuffer.array.fill( NaN )
	line.reset()
	assert.deepEqual( Array.from( line._restLengthBuffer.array ), [0, 2, 4, 0, 4, 2] )

	line.dispose()
	assert.equal( line._restLengthBuffer, null )
} )

test( '_prepareStepNodes validates WebGPU backend, updates uniforms, and returns compute nodes for batching', () => {
	const line = new MeshLineCompute( { curveCount: 2, pointsPerCurve: 3, flowSpeed: 2 } )

	const nonWebGLWarnings = captureWarnings( () => {
		assert.equal( line._prepareStepNodes( null ), null )
		assert.equal( line._prepareStepNodes( {} ), null )
		assert.equal( line._prepareStepNodes( { backend: { isWebGPUBackend: false }, compute() {} } ), null )
	} )
	assert.equal( nonWebGLWarnings.length, 1 )
	assert.match( nonWebGLWarnings[0], /WebGPURenderer\.compute\(\) is required/ )
	assert.equal( line._time, 0 )

	const webgpuRenderer = { backend: { isWebGPUBackend: true }, compute() {} }
	const nodes = line._prepareStepNodes( webgpuRenderer, 1 / 30 )
	assert.deepEqual( nodes, [line._computeNode, line._distanceComputeNode] )
	assert.equal( line._storageRenderer, webgpuRenderer )
	assert.equal( line._uDelta.value, 1 / 30 )
	assert.equal( line._time, 1 / 30 )
	assert.equal( line._uTime.value, 1 / 30 )
	assert.equal( line._uFlowTime.value, ( 1 / 30 ) * 2 )
	assert.equal( line._uInverseDelta.value, 30 )

	line.dispose()
} )

test( 'plain JS forceFn skips loading seed storage when neither force nor seed is read', () => {
	const renderer = createRenderer( false )
	const shaderOf = node => {
		const builder = renderer.backend.createNodeBuilder( null, renderer )
		builder.compute = node
		return builder.build().computeShader
	}

	// Plain forceFn reading neither force (param 0) nor seed (param 5) binds only baseBuffer (1 read-only storage).
	const noSeed = new MeshLineCompute( {
		curveCount: 2,
		pointsPerCurve: 4,
		forceFn: ( _force, position, _velocity, home ) => home.sub( position ).mul( 10 ),
	} ).build()
	const noSeedShader = shaderOf( noSeed._computeNode )
	assert.equal( ( noSeedShader.match( /var<storage,\s*read>/g ) || [] ).length, 1 )

	// Plain forceFn reading seed (param 5) binds both baseBuffer and seedBuffer (2 read-only storages).
	const withSeed = new MeshLineCompute( {
		curveCount: 2,
		pointsPerCurve: 4,
		forceFn: ( _force, position, _velocity, home, _progress, seed ) => home.sub( position ).mul( seed.x.add( 1 ) ),
	} ).build()
	const withSeedShader = shaderOf( withSeed._computeNode )
	assert.equal( ( withSeedShader.match( /var<storage,\s*read>/g ) || [] ).length, 2 )

	noSeed.dispose()
	withSeed.dispose()
} )
