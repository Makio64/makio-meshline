import assert from 'node:assert/strict'
import test from 'node:test'

import { Fn } from 'three/tsl'
import { DataTexture, Raycaster, StorageBufferAttribute, Vector3 } from 'three/webgpu'

import MeshLine from '../src/MeshLine.js'
import MeshLineGeometry from '../src/MeshLineGeometry.js'
import MeshLinePicker from '../src/MeshLinePicker.js'
import { storagePositions } from '../src/positions/storagePositions.js'
import { buildShaderGraph, createRenderer } from './helpers/shaderBuilder.js'

// `dynamic( 'storage' )` keeps a line's points in one GPU storage buffer once a
// WebGPU renderer draws it. A renderer is all the line asks about the backend.
const createBackend = isWebGPUBackend => {
	const released = []
	return { released, backend: { isWebGPUBackend }, _attributes: { delete: attribute => released.push( attribute ) } }
}

const createPath = ( pointCount, offset = 0 ) => {
	const points = new Float32Array( pointCount * 3 )
	for ( let i = 0; i < pointCount; i++ ) {
		points[i * 3] = i + offset
		points[i * 3 + 1] = Math.sin( i * 0.5 + offset )
		points[i * 3 + 2] = offset
	}
	return points
}

// The xyz of every stored point, without the unused fourth component.
const storedPoints = line => {
	const { array } = line.positionStorage
	const points = []
	for ( let i = 0; i < array.length; i += 4 ) points.push( array[i], array[i + 1], array[i + 2] )
	return points
}

const draw = ( line, renderer ) => line.onBeforeRender( renderer )

test( 'a WebGPU renderer moves a storage line into one storage buffer', () => {
	const renderer = createBackend( true )
	const points = createPath( 50 )
	const line = new MeshLine().lines( points ).dynamic( 'storage' ).build()

	// Until a renderer draws it the line cannot know its backend.
	assert.equal( line.positionStorage, null )
	assert.ok( line.geometry.getAttribute( 'previous' ) )

	draw( line, renderer )
	const storage = line.positionStorage
	assert.ok( storage.isStorageBufferAttribute )
	assert.equal( storage.count, 50 )
	assert.equal( storage.itemSize, 4 )
	assert.deepEqual( storedPoints( line ), Array.from( points ) )
	assert.equal( line.geometry.getAttribute( 'previous' ), undefined )
	assert.equal( line.geometry.getAttribute( 'next' ), undefined )
	assert.equal( line.geometry.getAttribute( 'position' ).count, 50 * 4 )
	assert.equal( line.count, 1 )
	assert.equal( line.frustumCulled, false )
	const storedShader = buildShaderGraph( createRenderer(), line ).vertexShader
	assert.match( storedShader, /var<storage,\s*read>/ )
	assert.match( storedShader, /storedPointIdx/ )
	assert.doesNotMatch( storedShader, /\bround\s*\(/ )

	// Moving the points touches the storage buffer and nothing else.
	const versions = Object.values( line.geometry.attributes ).map( attribute => attribute.version )
	const storageVersion = storage.version
	const moved = createPath( 50, 3 )
	line.setPositions( moved )
	assert.equal( line.positionStorage, storage )
	assert.deepEqual( storedPoints( line ), Array.from( moved ) )
	assert.ok( storage.version > storageVersion )
	assert.deepEqual( Object.values( line.geometry.attributes ).map( attribute => attribute.version ), versions )

	// lines() with the same shape is the same update.
	const again = createPath( 50, 7 )
	line.lines( again )
	assert.equal( line.positionStorage, storage )
	assert.deepEqual( storedPoints( line ), Array.from( again ) )

	line.dispose()
	assert.ok( renderer.released.includes( storage ) )
	assert.equal( line.positionStorage, null )
} )

test( 'equal-length batches store one instance per line', () => {
	const lines = [createPath( 20 ), createPath( 20, 5 ), createPath( 20, 9 )]
	const line = new MeshLine().lines( lines ).dynamic( 'storage' ).build()
	draw( line, createBackend( true ) )
	assert.equal( line.positionStorage.count, 60 )
	assert.equal( line.count, 3 )
	assert.equal( line.geometry.getAttribute( 'position' ).count, 20 * 4 )
	assert.deepEqual( storedPoints( line ), lines.flatMap( points => Array.from( points ) ) )

	lines[1] = createPath( 20, 2 )
	line.setPositions( lines )
	assert.deepEqual( storedPoints( line ), lines.flatMap( points => Array.from( points ) ) )
	line.dispose()
} )

test( 'the WebGL2 backend and unsupported lines keep drawing from attributes', () => {
	const fallback = new MeshLine().lines( createPath( 30 ) ).dynamic( 'storage' ).build()
	draw( fallback, createBackend( false ) )
	assert.equal( fallback.positionStorage, null )
	fallback.setPositions( createPath( 30, 2 ) )
	assert.equal( fallback.geometry.getAttribute( 'position' ).array[0], 2 )
	assert.equal( fallback.geometry.getAttribute( 'position' ).usage, 35040 )
	fallback.dispose()

	// A renderer that changes backend moves the line with it.
	const moving = new MeshLine().lines( createPath( 30 ) ).dynamic( 'storage' )
	draw( moving, createBackend( true ) )
	assert.ok( moving.positionStorage )
	draw( moving, createBackend( false ) )
	assert.equal( moving.positionStorage, null )
	assert.ok( moving.geometry.getAttribute( 'previous' ) )
	assert.equal( moving.count, 1 )
	moving.dispose()

	const unsupported = {
		'plain dynamic': line => line.dynamic( true ),
		'closed loop': line => line.closed( true ),
		'vertex colors': line => line.vertexColors( new Float32Array( 90 ) ),
		'own position node': line => line.gpuPositionNode( Fn( ( [progress] ) => progress.mul( 2 ).toVec3() ) ),
		'instances': line => line.instances( 4 ),
		'smoothed bends': line => line.smoothSharpBends( true ),
		'number arrays': line => line.lines( Array.from( createPath( 30 ) ) ),
		'vectors': line => line.lines( [new Vector3(), new Vector3( 1, 0, 0 ), new Vector3( 2, 1, 0 )] ),
		'unequal batch': line => line.lines( [createPath( 30 ), createPath( 31 )] ),
		'surface': line => line.surface( true ),
	}
	for ( const [name, configure] of Object.entries( unsupported ) ) {
		const line = configure( new MeshLine().lines( createPath( 30 ) ).dynamic( 'storage' ) )
		draw( line, createBackend( true ) )
		assert.equal( line.positionStorage, null, name )
		line.dispose()
	}

	// A hook that does not read progress is fine once the line says so.
	const hooked = new MeshLine().lines( createPath( 30 ) ).dynamic( 'storage' ).needsProgress( false ).colorFn( Fn( ( [color] ) => color ) )
	draw( hooked, createBackend( true ) )
	assert.ok( hooked.positionStorage )
	hooked.dispose()
} )

test( 'stored lines carry arc-length progress in w for gradients, dashes and hooks', () => {
	const renderer = createBackend( true )
	const points = createPath( 50 )
	const reference = new MeshLineGeometry( { lines: points, needsProgress: true } )
	const expected = reference.getAttribute( 'progress' ).array

	const stored = {
		gradient: line => line.gradientColor( 0xff0000 ),
		dashes: line => line.dash( { count: 4 } ),
		'progress hook': line => line.colorFn( Fn( ( [color] ) => color ) ),
	}
	for ( const [name, configure] of Object.entries( stored ) ) {
		const line = configure( new MeshLine().lines( points ).dynamic( 'storage' ) )
		draw( line, renderer )
		assert.ok( line.positionStorage, name )
		assert.equal( line.geometry.getAttribute( 'progress' ), undefined, name )
		// `w` is the progress the attribute path would have stored.
		const { array } = line.positionStorage
		for ( let point = 0; point < 50; point++ ) {
			assert.equal( array[point * 4 + 3], expected[point * 4], `${ name } progress of point ${ point }` )
		}
		if ( name === 'gradient' ) {
			const { vertexShader } = buildShaderGraph( createRenderer(), line )
			assert.equal( vertexShader.match( /\.value\[/g )?.length ?? 0, 3 )
			assert.equal( vertexShader.match( /\binstanceIndex\s*\*/g )?.length ?? 0, 1 )
			assert.doesNotMatch( vertexShader, /\bstoredProgress\b/ )
			assert.match( vertexShader, /\bstoredArcProgress\b/ )
		}
		line.dispose()
	}

	// A position hook pairs progress with its neighbours' own progress, so it
	// still draws from attributes.
	const hooked = new MeshLine().lines( points ).dynamic( 'storage' ).gradientColor( 0xff0000 ).positionFn( Fn( ( [position] ) => position ) )
	draw( hooked, renderer )
	assert.equal( hooked.positionStorage, null )
	hooked.dispose()

	// A textured line derives its UVs from progress and side, so it stores too.
	const texture = new DataTexture( new Uint8Array( 16 ).fill( 255 ), 2, 2 )
	texture.needsUpdate = true
	const textured = new MeshLine().lines( points ).dynamic( 'storage' ).map( texture )
	draw( textured, renderer )
	assert.ok( textured.positionStorage, 'a textured line stays stored' )
	assert.equal( textured.geometry.getAttribute( 'uv' ), undefined )
	assert.equal( textured.geometry.getAttribute( 'progress' ), undefined )
	const texturedShader = buildShaderGraph( createRenderer(), textured ).vertexShader
	assert.match( texturedShader, /storedArcProgress/ )
	textured.dispose()

	// A width callback alone bakes each point's width into `vec4.w` (1 buffer).
	const widthCallback = ( progress, index ) => 0.4 + progress * 1.2 + index * 0.001
	const widthReference = new MeshLineGeometry( { lines: points, needsProgress: true, needsWidth: true, widthCallback } )
	const expectedWidths = widthReference.getAttribute( 'width' ).array
	const widthLine = new MeshLine().lines( points ).dynamic( 'storage' ).widthCallback( widthCallback )
	draw( widthLine, renderer )
	assert.ok( widthLine.positionStorage, 'a width callback line stays stored' )
	assert.equal( widthLine.geometry.getAttribute( 'width' ), undefined )
	assert.equal( widthLine._positionStorage.widthBuffer, null )
	assert.equal( widthLine._positionStorage.widthInW, true )
	assert.equal( widthLine._positionStorage.progressInW, false )
	for ( let point = 0; point < 50; point++ ) {
		assert.equal( widthLine.positionStorage.array[point * 4 + 3], expectedWidths[point * 4], `widthInW of point ${ point }` )
	}
	const widthOnlyShader = buildShaderGraph( createRenderer(), widthLine ).vertexShader
	assert.equal( widthOnlyShader.match( /var<storage,\s*read>/g )?.length ?? 0, 1 )
	assert.equal( widthOnlyShader.match( /\.value\[/g )?.length ?? 0, 3 )
	assert.equal( widthOnlyShader.match( /\binstanceIndex\s*\*/g )?.length ?? 0, 1 )
	assert.match( widthOnlyShader, /storedWidth/ )
	assert.doesNotMatch( widthOnlyShader, /\bstoredArcProgress\b/ )
	widthLine.dispose()

	// Combining widthCallback with shader progress (gradient / dash + shadow)
	// keeps progress in `vec4.w` and bakes widths into the second buffer.
	const comboLine = new MeshLine()
		.lines( points )
		.dynamic( 'storage' )
		.widthCallback( widthCallback )
		.gradientColor( 0x00ff00 )
		.dash( { count: 4 } )
		.shadow( true )
	draw( comboLine, renderer )
	assert.ok( comboLine._positionStorage.widthBuffer )
	assert.equal( comboLine._positionStorage.progressInW, true )
	assert.equal( comboLine._positionStorage.widthInW, false )
	const comboPoints = comboLine.positionStorage.array
	const comboWidths = comboLine._positionStorage.widthBuffer.array
	for ( let point = 0; point < 50; point++ ) {
		assert.equal( comboPoints[point * 4 + 3], expected[point * 4], `combo progress of point ${ point }` )
		assert.equal( comboWidths[point], expectedWidths[point * 4], `combo width of point ${ point }` )
	}
	const comboShader = buildShaderGraph( createRenderer(), comboLine ).vertexShader
	assert.equal( comboShader.match( /var<storage,\s*read>/g )?.length ?? 0, 2 )
	assert.equal( comboShader.match( /\.value\[/g )?.length ?? 0, 4 )
	assert.equal( comboShader.match( /\binstanceIndex\s*\*/g )?.length ?? 0, 1 )
	assert.match( comboShader, /storedArcProgress/ )
	assert.match( comboShader, /storedWidth/ )
	comboLine.dispose()

	// A side-dependent widthFn evaluates both sides for foldWidth while still
	// reading `storedWidth` from storage only once.
	const sideWidthLine = new MeshLine()
		.lines( points )
		.dynamic( 'storage' )
		.widthCallback( widthCallback )
		.gradientColor( 0x00ff00 )
		.widthFn( Fn( ( [width, progress, side] ) => width.mul( side.add( 2 ) ).add( progress.mul( 0.1 ) ) ) )
	draw( sideWidthLine, renderer )
	const sideWidthShader = buildShaderGraph( createRenderer(), sideWidthLine ).vertexShader
	assert.equal( sideWidthShader.match( /\.value\[/g )?.length ?? 0, 4 )
	assert.equal( sideWidthShader.match( /\binstanceIndex\s*\*/g )?.length ?? 0, 1 )
	assert.match( sideWidthShader, /storedWidth/ )
	sideWidthLine.dispose()
	widthReference.dispose()

	// A callback that rejects a point throws before any buffer changes, and
	// the line still draws afterwards.
	const guarded = new MeshLine().lines( points ).dynamic( 'storage' ).widthCallback( () => 1 ).gradientColor( 0xff0000 )
	draw( guarded, renderer )
	const widthsBefore = Array.from( guarded._positionStorage.widthBuffer.array )
	const pointsBefore = Array.from( guarded._positionStorage.buffer.array )
	assert.throws( () => {
		guarded.widthCallback( ( progress, index ) => index === 3 ? NaN : 2 )
		guarded.setPositions( createPath( 50, 9 ) )
	}, /non-finite value at point 3/ )
	assert.deepEqual( Array.from( guarded._positionStorage.widthBuffer.array ), widthsBefore )
	assert.deepEqual( Array.from( guarded._positionStorage.buffer.array ), pointsBefore )
	guarded.widthCallback( () => 2 )
	guarded.setPositions( createPath( 50, 9 ) )
	draw( guarded, renderer )
	assert.equal( guarded._positionStorage.widthBuffer.array[0], 2 )
	guarded.dispose()

	// Enabling a rejecting widthCallback on a built plain stored line rolls back
	// atomically without allocating a width buffer or mutating `buffer`.
	const plainGuarded = new MeshLine().lines( points ).dynamic( 'storage' )
	draw( plainGuarded, renderer )
	const plainBufferBefore = plainGuarded.positionStorage
	const plainArrayBefore = Array.from( plainBufferBefore.array )
	assert.throws( () => plainGuarded.widthCallback( () => NaN ), /non-finite value at point 0/ )
	assert.equal( plainGuarded.positionStorage, plainBufferBefore )
	assert.equal( plainGuarded._positionStorage.widthBuffer, null )
	assert.equal( plainGuarded._positionStorage.widthInW, false )
	assert.equal( plainGuarded._positionStorage.progressInW, false )
	assert.equal( plainGuarded._options.widthCallback, null )
	assert.deepEqual( Array.from( plainGuarded.positionStorage.array ), plainArrayBefore )
	plainGuarded.dispose()

	reference.dispose()
} )

test( 'options and shapes move a built line between storage and attributes', () => {
	const renderer = createBackend( true )
	const line = new MeshLine().lines( createPath( 40 ) ).dynamic( 'storage' )
	draw( line, renderer )
	const first = line.positionStorage
	assert.ok( first )

	// A gradient reads arc-length progress, which a stored line carries in `w`:
	// the same buffer, and no progress attribute.
	const moved = createPath( 40, 4 )
	line.setPositions( moved )
	line.gradientColor( 0xff0000 )
	assert.equal( line.positionStorage, first )
	assert.equal( line.geometry.getAttribute( 'progress' ), undefined )
	assert.equal( line.positionStorage.array[3], 0 )
	assert.equal( line.positionStorage.array[( 40 - 1 ) * 4 + 3], 1 )
	assert.equal( line.count, 1 )

	line.gradientColor( null )
	assert.ok( line.positionStorage )
	assert.deepEqual( storedPoints( line ), Array.from( moved ) )

	// Geometry-only setters rebuild the whole line while it is stored.
	line.join( 'bevel' )
	assert.ok( line.positionStorage )
	line.miterLimit( 8 )
	line.lineWidth( 2 )
	assert.ok( line.positionStorage )

	// Another point count gets another buffer.
	const before = line.positionStorage
	const longer = createPath( 55, 1 )
	line.setPositions( longer )
	assert.notEqual( line.positionStorage, before )
	assert.equal( line.positionStorage.count, 55 )
	assert.deepEqual( storedPoints( line ), Array.from( longer ) )
	assert.equal( line.geometry.getAttribute( 'position' ).count, 55 * 4 )

	// Closing the loop, or a custom attribute, needs the attribute layout.
	line.lines( longer, true )
	assert.equal( line.positionStorage, null )
	line.lines( longer, false )
	assert.ok( line.positionStorage )
	line.addVertexAttribute( 'weight', 1 )
	assert.equal( line.positionStorage, null )
	assert.equal( line.geometry.getAttribute( 'weight' ).count, 55 * 4 )
	line.lineWidth( 3 )
	assert.equal( line.positionStorage, null )

	// dynamic( true ) and dynamic( false ) leave storage for good.
	const other = new MeshLine().lines( createPath( 40 ) ).dynamic( 'storage' )
	draw( other, renderer )
	assert.ok( other.positionStorage )
	other.dynamic( true )
	assert.equal( other.positionStorage, null )
	draw( other, renderer )
	assert.equal( other.positionStorage, null )
	assert.equal( other.geometry.getAttribute( 'position' ).usage, 35040 )
	other.dynamic( 'storage' )
	draw( other, renderer )
	assert.ok( other.positionStorage )
	other.dispose()
	line.dispose()
} )

test( 'antialias() rebuilds the material of a stored line from its storage options', () => {
	// antialias() rebuilds only the material. Built from the facade's own options
	// it would read `previous` and `next` attributes the template geometry lacks.
	const warnings = []
	const warn = console.warn
	console.warn = ( ...args ) => warnings.push( args.join( ' ' ) )
	try {
		const points = createPath( 30 )
		const line = new MeshLine().lines( points ).dynamic( 'storage' )
		draw( line, createBackend( true ) )
		const storage = line.positionStorage
		const positionNode = line.material.gpuPositionNode
		assert.ok( positionNode )
		line.material.resolution.value.set( 640, 480 )

		for ( const enabled of [true, false, true] ) {
			line.antialias( enabled )
			assert.equal( line.positionStorage, storage )
			assert.equal( line.material.gpuPositionNode, positionNode, `antialias( ${enabled} ) keeps the position node` )
			assert.equal( line.material.antialias, enabled )
			assert.equal( line.material.transparent, enabled )
			assert.deepEqual( line.material.resolution.value.toArray(), [640, 480] )
			const { vertexShader } = buildShaderGraph( createRenderer(), line )
			assert.match( vertexShader, /var<storage,\s*read>/ )
			assert.match( vertexShader, /storedPointIdx/ )
			assert.doesNotMatch( vertexShader, /\bround\s*\(/ )
			assert.doesNotMatch( vertexShader, /\bprevious\b/ )
		}
		assert.deepEqual( warnings.filter( warning => /not found on geometry/.test( warning ) ), [] )
		assert.deepEqual( storedPoints( line ), Array.from( points ) )

		// The attribute path is rebuilt from the facade's options, as before.
		const plain = new MeshLine().lines( createPath( 30 ) ).dynamic( true ).build()
		plain.antialias( true )
		assert.equal( plain.material.gpuPositionNode, null )
		assert.match( buildShaderGraph( createRenderer(), plain ).vertexShader, /\bprevious\b/ )
		plain.dispose()
		line.dispose()
	} finally {
		console.warn = warn
	}
} )

test( 'range edits upload only their points and survive a rebuild', () => {
	const source = [createPath( 10 ), createPath( 10, 20 )]
	const untouched = source.map( points => points.slice() )
	const line = new MeshLine().lines( source ).dynamic( 'storage' )
	draw( line, createBackend( true ) )
	const storage = line.positionStorage
	storage.clearUpdateRanges()

	line.setPositionRange( new Float32Array( [100, 101, 102, 200, 201, 202] ), 3, { lineIndex: 1 } )
	assert.deepEqual( storage.updateRanges, [{ start: ( 10 + 3 ) * 4, count: 2 * 4 }] )
	assert.deepEqual( Array.from( storage.array.subarray( 52, 60 ) ), [100, 101, 102, 0, 200, 201, 202, 0] )
	// The caller's arrays are left alone.
	assert.deepEqual( source.map( points => Array.from( points ) ), untouched.map( points => Array.from( points ) ) )

	// Tuples and vectors are accepted like on the attribute path.
	line.setPositionRange( [[7, 8, 9]], 0 )
	line.setPositionRange( [new Vector3( 4, 5, 6 )], 9 )
	assert.deepEqual( Array.from( storage.array.subarray( 0, 3 ) ), [7, 8, 9] )
	assert.deepEqual( Array.from( storage.array.subarray( 36, 39 ) ), [4, 5, 6] )

	assert.throws( () => line.setPositionRange( new Float32Array( 6 ), 9 ), /outside the 10 stored points/ )
	assert.throws( () => line.setPositionRange( new Float32Array( 3 ), 0, { lineIndex: 2 } ), /outside the 2 stored lines/ )
	assert.throws( () => line.setPositionRange( new Float32Array( 4 ), 0 ), /complete xyz points/ )

	// A rebuild replays every edit, and dashes keep the line stored.
	const expected = storedPoints( line )
	line.join( 'round' )
	assert.deepEqual( storedPoints( line ), expected )
	line.dash( { count: 3 } )
	assert.ok( line.positionStorage )
	assert.deepEqual( storedPoints( line ), expected )

	// With progress in `w` a range edit rewrites only the affected line and
	// adds its upload range without touching sibling lines.
	line.positionStorage.clearUpdateRanges()
	const secondLineBefore = Array.from( line.positionStorage.array.subarray( 40, 80 ) )
	line.setPositionRange( new Float32Array( [1, 2, 3] ), 0, { lineIndex: 0 } )
	assert.deepEqual( line.positionStorage.updateRanges, [{ start: 0, count: 40 }] )
	assert.equal( line.positionStorage.array[0], 1 )
	assert.equal( line.positionStorage.array[( 10 - 1 ) * 4 + 3], 1 )
	assert.deepEqual( Array.from( line.positionStorage.array.subarray( 40, 80 ) ), secondLineBefore )

	// Multi-line range edits with widthInW (`widthCallback` alone) and
	// widthInBuffer (`widthCallback` + `dash`), plus atomic rollback when
	// setPositionRange() triggers a rejecting widthCallback.
	const batchPoints = [createPath( 6 ), createPath( 6, 10 )]
	const widthCalls = []
	const widthRangeLine = new MeshLine()
		.lines( batchPoints )
		.dynamic( 'storage' )
		.widthCallback( ( progress, index, lineIdx ) => {
			widthCalls.push( lineIdx )
			return 1 + progress + lineIdx * 10
		} )
	draw( widthRangeLine, createBackend( true ) )
	assert.equal( widthRangeLine._positionStorage.widthInW, true )
	assert.equal( widthRangeLine._positionStorage.widthBuffer, null )
	widthRangeLine.positionStorage.clearUpdateRanges()
	widthCalls.length = 0
	const line0Before = Array.from( widthRangeLine.positionStorage.array.subarray( 0, 24 ) )
	widthRangeLine.setPositionRange( new Float32Array( [9, 9, 9] ), 1, { lineIndex: 1 } )
	assert.deepEqual( new Set( widthCalls ), new Set( [1] ) )
	assert.deepEqual( widthRangeLine.positionStorage.updateRanges, [{ start: 24, count: 24 }] )
	assert.deepEqual( Array.from( widthRangeLine.positionStorage.array.subarray( 0, 24 ) ), line0Before )
	assert.equal( widthRangeLine.positionStorage.array[6 * 4 + 3], 11 )
	assert.equal( widthRangeLine.positionStorage.array[11 * 4 + 3], 12 )
	// A second edit on the same line does not duplicate its update range.
	widthRangeLine.setPositionRange( new Float32Array( [8, 8, 8] ), 2, { lineIndex: 1 } )
	assert.deepEqual( widthRangeLine.positionStorage.updateRanges, [{ start: 24, count: 24 }] )

	// Switching to widthInBuffer (`dash` + `widthCallback`): both buffers update
	// only the edited line, and a rejecting callback leaves lines and buffers intact.
	widthRangeLine.dash( { count: 3 } )
	assert.ok( widthRangeLine._positionStorage.widthBuffer )
	widthRangeLine.positionStorage.clearUpdateRanges()
	widthRangeLine._positionStorage.widthBuffer.clearUpdateRanges()
	widthRangeLine.setPositionRange( new Float32Array( [3, 4, 5] ), 2, { lineIndex: 0 } )
	assert.deepEqual( widthRangeLine.positionStorage.updateRanges, [{ start: 0, count: 24 }] )
	assert.deepEqual( widthRangeLine._positionStorage.widthBuffer.updateRanges, [{ start: 0, count: 6 }] )
	assert.equal( widthRangeLine.positionStorage.array[5 * 4 + 3], 1 )
	assert.equal( widthRangeLine._positionStorage.widthBuffer.array[0], 1 )
	assert.equal( widthRangeLine._positionStorage.widthBuffer.array[5], 2 )

	let rejectEdits = false
	const guardedRange = new MeshLine()
		.lines( [createPath( 6 ), createPath( 6, 10 )] )
		.dynamic( 'storage' )
		.gradientColor( 0xff0000 )
		.widthCallback( ( progress, index ) => {
			if ( rejectEdits && index === 2 ) return NaN
			return 1 + progress
		} )
	draw( guardedRange, createBackend( true ) )
	const linesBeforeReject = guardedRange._options.lines.map( item => Array.from( item ) )
	const bufBeforeReject = Array.from( guardedRange.positionStorage.array )
	const widthBufBeforeReject = Array.from( guardedRange._positionStorage.widthBuffer.array )
	rejectEdits = true
	assert.throws( () => {
		guardedRange.setPositionRange( new Float32Array( [99, 99, 99] ), 1, { lineIndex: 1 } )
	}, /non-finite value at point 2/ )
	assert.deepEqual( guardedRange._options.lines.map( item => Array.from( item ) ), linesBeforeReject )
	assert.deepEqual( Array.from( guardedRange.positionStorage.array ), bufBeforeReject )
	assert.deepEqual( Array.from( guardedRange._positionStorage.widthBuffer.array ), widthBufBeforeReject )
	guardedRange.dispose()
	widthRangeLine.dispose()

	// A rebuild onto attributes replays every edit.
	line.needsUV( true ).rebuild()
	assert.equal( line.positionStorage, null )
	assert.deepEqual( line.geometry._lines.flatMap( points => Array.from( points ) ).slice( 0, 3 ), [1, 2, 3] )

	// An edit the source already holds keeps using the caller's arrays.
	const held = createPath( 6 )
	const heldLine = new MeshLine().lines( held ).dynamic( 'storage' )
	draw( heldLine, createBackend( true ) )
	held[3] = 50
	heldLine.setPositionRange( held.subarray( 3, 6 ), 1 )
	assert.equal( heldLine._options.lines, held )
	assert.equal( heldLine.positionStorage.array[4], 50 )
	heldLine.dispose()
	line.dispose()
} )

test( 'raycasting and picking follow the stored points', () => {
	const line = new MeshLine().lines( new Float32Array( [-5, 0, 0, 0, 0, 0, 5, 0, 0] ) ).dynamic( 'storage' ).lineWidth( 0.2 )
	const picker = new MeshLinePicker()
	picker.add( line )
	const [entry] = [...picker._registry.values()]
	assert.equal( entry.material.gpuPositionNode, null )

	draw( line, createBackend( true ) )
	line.setPositions( new Float32Array( [-5, 3, 0, 0, 3, 0, 5, 3, 0] ) )
	line.updateMatrixWorld()

	const raycaster = new Raycaster()
	raycaster.params.Line = { threshold: 0.1 }
	raycaster.set( new Vector3( 2, 3, 10 ), new Vector3( 0, 0, -1 ) )
	const hits = raycaster.intersectObject( line )
	assert.equal( hits.length, 1 )
	assert.equal( hits[0].index, 1 )
	assert.ok( Math.abs( hits[0].point.y - 3 ) < 1e-6 )
	raycaster.set( new Vector3( 2, 0, 10 ), new Vector3( 0, 0, -1 ) )
	assert.equal( raycaster.intersectObject( line ).length, 0 )

	// The picking proxy shares the template geometry, so it needs the same node.
	picker._syncProxyMaterial( entry )
	assert.equal( entry.material.gpuPositionNode, line.material.gpuPositionNode )
	assert.ok( entry.material.gpuPositionNode )
	// A gradient line keeps its stored points, so the proxy keeps the same node.
	line.gradientColor( 0x00ff00 )
	picker._syncProxyMaterial( entry )
	assert.equal( entry.material.gpuPositionNode, line.material.gpuPositionNode )
	assert.ok( entry.material.gpuPositionNode )
	assert.equal( entry.progressInW, true )

	// Toggling widthCallback and combining it with gradientColor updates the
	// proxy material even though gpuPositionNode keeps the same identity.
	const shaderRenderer = createRenderer()
	line.gradientColor( null ).widthCallback( progress => 1 + progress )
	picker._syncProxyMaterial( entry )
	assert.equal( entry.widthInW, true )
	assert.equal( entry.progressInW, false )
	assert.equal( entry.widthNode, null )
	assert.match( buildShaderGraph( shaderRenderer, entry.proxy ).vertexShader, /storedWidth/ )

	line.gradientColor( 0x00ff00 )
	picker._syncProxyMaterial( entry )
	assert.equal( entry.widthInW, false )
	assert.equal( entry.progressInW, true )
	assert.ok( entry.widthNode )
	assert.match( buildShaderGraph( shaderRenderer, entry.proxy ).vertexShader, /storedWidth/ )

	line.widthCallback( null )
	picker._syncProxyMaterial( entry )
	assert.equal( entry.widthInW, false )
	assert.equal( entry.widthNode, null )
	assert.doesNotMatch( buildShaderGraph( shaderRenderer, entry.proxy ).vertexShader, /storedWidth/ )
	picker.dispose()
	line.dispose()
} )

test( 'snapped storage positions read each stored point once', () => {
	const buffer = new StorageBufferAttribute( 64, 4 )
	const build = ( snap, segments = 63 ) => {
		const line = new MeshLine().instances( 1 ).segments( segments ).gpuPositionNode( storagePositions( buffer, { pointsPerLine: 64, snap } ) ).build()
		const { vertexShader } = buildShaderGraph( createRenderer(), line )
		line.dispose()
		return vertexShader
	}
	const reads = shader => shader.match( /\.value\[/g )?.length ?? 0
	const interpolated = build( false )
	const snapped = build( true )
	assert.ok( reads( snapped ) > 0 )
	assert.equal( reads( snapped ) * 2, reads( interpolated ) )
	// Exact segment match on an open procedural line indexes directly in u32 without round() or @location attributes.
	assert.match( snapped, /\bstoredPointIdx\b/ )
	assert.doesNotMatch( snapped, /\bround\s*\(/ )
	assert.doesNotMatch( snapped, /@location\(/ )

	// Resampled segment counts keep the float-to-u32 round() fallback.
	const resampled = build( true, 31 )
	assert.match( resampled, /\bround\s*\(/ )
	assert.equal( reads( resampled ), reads( snapped ) )
} )
