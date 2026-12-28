import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const read = path => readFile( new URL( `../${path}`, import.meta.url ), 'utf8' )

// A method body, from its signature to the closing brace at its own indent.
const method = ( source, name ) => {
	const from = source.indexOf( `\n\t${name}(` )
	assert.notEqual( from, -1, `${name}() should remain statically inspectable` )
	return source.slice( from, source.indexOf( '\n\t}\n', from ) )
}

// The code from `start` to the next `end`, so a check reads one function or loop.
const slice = ( source, start, end, from = 0 ) => {
	const index = source.indexOf( start, from )
	assert.notEqual( index, -1, `${start.trim()} should remain statically inspectable` )
	return source.slice( index, source.indexOf( end, index ) )
}

const stripComments = code => code.replace( /\/\*[\s\S]*?\*\/|\/\/.*$/gm, '' )

test( 'Style Gallery cells share one reveal hook that reads each line\'s own values', async () => {
	const source = await read( 'demo/src/demos/featureGallery.js' )

	// A hook built per cell gave every cell its own shader, even cells that differ only in colour.
	assert.match( source, /\nconst lineDrawn = uniform\( 0 \)\.onObjectUpdate\( \( \{ object \} \) => object\.userData\.drawn\.value \)/ )
	assert.match( source, /\nconst lineKept = uniform\( 1 \)\.onObjectUpdate\( \( \{ object \} \) => object\.userData\.kept\.value \)/ )
	assert.match( source, /\nconst revealClip = Fn\( \( \[progress\] \) => progress\.greaterThan\( lineDrawn \)\.or\( progress\.lessThan\( lineKept\.oneMinus\(\) \) \) \)/ )
	const cell = method( source, 'createCell' )
	assert.match( cell, /\.discardFn\( revealClip \)/ )
	assert.match( cell, /Object\.assign\( line\.userData, \{ drawn, kept \} \)/ )
	assert.doesNotMatch( cell, /uniform\(|\.discardFn\( Fn\(/ )
} )

test( 'GPU Simplification draws its CPU fallback as one dynamic line it refills', async () => {
	const source = await read( 'demo/src/demos/gpuSimplificationPrototype.js' )
	const rebuild = method( source, 'rebuildFallbackLines' )

	// A line per polyline was 33 draw calls; the batched line is one, and the next dataset reuses its buffers.
	assert.match( rebuild, /if \( this\.fallbackLine \) \{\n\t+this\.fallbackLine\.lines\( lines \)\n\t+return\n\t+\}/ )
	assert.match( rebuild, /this\.fallbackLine = new MeshLine\(\)\n\t+\.lines\( lines \)\n\t+\.dynamic\( true \)/ )
	assert.doesNotMatch( source, /this\.fallbackLines\b/ )
} )

test( 'Isobar Contours upload only what changes', async () => {
	const source = await read( 'demo/src/demos/isobars.js' )
	const setTracks = method( source, 'setTracks' )
	const blend = method( source, 'blendOnCPU' )

	// One sample per stored point: snap reads it instead of blending it with its neighbour.
	assert.match( source, /storagePositions\( this\.from, \{[^}]*\n\t+snap: true,/ )
	// Only the slots in use go to the GPU, not the whole capacity, and both buffers of the morph get them:
	// nothing else re-uploads either one.
	assert.match( setTracks, /for \( const buffer of \[this\.from, this\.to\] \) \{\n\t+buffer\.clearUpdateRanges\(\)\n\t+buffer\.addUpdateRange\( 0, tracks\.length \* POINTS_PER_LINE \* 4 \)\n\t+buffer\.needsUpdate = true/ )
	// WebGL2 blends into arrays made once per set of tracks, and its dynamic line keeps its buffers.
	assert.match( source, /if \( !stage3d\.isWebGPU \) \{\n\t+this\.line\.dynamic\( true \)/ )
	assert.match( setTracks, /this\.blended = tracks\.map\( \(\) => new Float32Array\( LINE_SEGMENTS \* 3 \) \)/ )
	assert.match( blend, /const points = this\.blended\[line\]/ )
	assert.match( blend, /this\.line\.lines\( this\.blended \)/ )
	assert.doesNotMatch( blend, /new Float32Array|\.map\(/ )
	// A state holds after its morph: nothing is blended or uploaded again.
	assert.match( source, /if \( morph !== this\.morph\.value \) this\.setMorph\( morph \)/ )
} )

test( 'Venus compiles its pipelines on a hidden frame before the reveal starts', async () => {
	const init = method( await read( 'demo/src/demos/venus.js' ), 'async init' )
	const steps = [
		'this.createLines( statues )',
		'createBloomPipeline(',
		'stage3d.render()',
		'await stage3d.renderer.backend.device?.queue.onSubmittedWorkDone()',
		'animate( this.opacity, { value: 1',
	].map( step => init.indexOf( step ) )

	assert.ok( steps.every( ( index, i ) => index !== -1 && ( i === 0 || steps[i - 1] < index ) ), `build, render, wait for the GPU, then fade in: ${steps}` )
} )

test( 'Venus cuts its outlines straight from the triangles', async () => {
	const rings = await read( 'demo/src/utils/venusContourRings.js' )

	// Rays needed a BVH of both statues first, and missed whatever an arm or a fold hid from the axis.
	assert.match( rings, /sliceMesh\(/ )
	assert.doesNotMatch( stripComments( rings ), /MeshBVH|Raycaster|raycast/ )
} )

test( 'scene passes let go of their multisampled buffers once resolved', async () => {
	const names = ['bloomPipeline', 'roadPipeline', 'ricefieldPipeline', 'furDancePipeline', 'bambooGroveLight', 'surfaceRoadCockpit']
	for ( const name of names ) assert.match( await read( `demo/src/utils/${name}.js` ), /(pass\( scene, camera, |new RenderTarget\()[^\n]*\bRESOLVED_ONLY\b/, name )

	// An effect that reads the depth of its pass needs the samples of it kept.
	assert.match( await read( 'demo/src/utils/bloomPipeline.js' ), /storeMultisampledDepthBuffer: depth \}/ )
	assert.match( await read( 'demo/src/utils/windTunnelStage.js' ), /createBloomPipeline\( \{[^}]*\bdepth: true\b/ )
	assert.match( await read( 'demo/src/utils/willowPipeline.js' ), /pass\( scene, camera, \{ storeMultisampledColorBuffer: false \} \)/ )
} )

test( 'a mirror floor is drawn for the stage camera, with only the mip levels its blur reads', async () => {
	const mirror = await read( 'demo/src/utils/mirrorFloor.js' )
	// Read only inside an `rtt()`, a reflector would draw for the camera of that quad.
	assert.match( mirror, /reflection\.reflector\.build\( builder \)/ )
	assert.match( mirror, /limitMirrorLevels\( reflection, Math\.ceil\( blur \) \+ 1 \)/ )
	assert.match( await read( 'demo/src/utils/windTunnelStage.js' ), /limitMirrorLevels\( mirror, Math\.ceil\( FLOOR_BLUR \) \+ 1 \)/ )
	assert.match( await read( 'demo/src/utils/surfaceStudio.js' ), /createMirrorFloor\(/ )
} )

test( 'Willow measures links and clamps speed without Math.hypot()', async () => {
	const physics = await read( 'demo/src/utils/willowPhysics.js' )
	const link = stripComments( slice( physics, '\nfunction projectCpuLink(', '\n}\n' ) )
	// The CPU stepper's own step 1, not the WebGPU solver's comment of the same name.
	const stepper = slice( physics, '\nexport function stepRopesCpu(', '\n}\n' )
	const integrate = stripComments( slice( stepper, '// 1. Time-corrected Verlet integration', '\n\t\t}\n' ) )

	// Both run for every point of every rope each step.
	assert.match( link, /const distance = / )
	assert.match( integrate, /const speed = / )
	assert.doesNotMatch( link + integrate, /Math\.hypot\(/ )
} )

test( 'Joins & Caps draws every specimen with one colour graph', async () => {
	const source = await read( 'demo/src/demos/variableTopology.js' )
	const create = slice( source, '\nconst createSurface = ', '\n}\n' )

	// Each drawn surface supplies its two gradient colours to nodes made once, rather than building its own.
	assert.match( source, /\nconst gradientStart = uniform\( new Color\(\) \)\.onObjectUpdate\( \( \{ object \} \) => object\.userData\.gradient\[0\] \)/ )
	assert.match( source, /\nconst gradientEnd = uniform\( new Color\(\) \)\.onObjectUpdate\( \( \{ object \} \) => object\.userData\.gradient\[1\] \)/ )
	assert.match( create, /surface\.userData\.gradient = \[new Color\( config\.color \), new Color\( config\.gradientColor \)\]/ )
	assert.match( create, /surface\.material\.colorNode = surfaceColor\n\t+surface\.material\.emissiveNode = surfaceEmissive/ )
	assert.doesNotMatch( create, /\b(?:mix|color|uniform|smoothstep)\(/ )
} )

test( 'GPU Path builds its grid from Float32Arrays', async () => {
	const source = await read( 'demo/src/demos/gpuPath.js' )

	// The library takes a Float32Array as it is, and converts a nested array on every build.
	assert.equal( ( source.match( /lines\.push\( straightLineBetween\( /g ) || [] ).length, 2 )
	assert.doesNotMatch( source, /lines\.push\( \[/ )
} )

test( 'Fur Dance draws its dense smooth coat in the view only and keeps shadow passes opaque', async () => {
	const source = await read( 'demo/src/demos/furDance.js' )

	assert.match( source, /useOpaqueShadowPass\( light \)/ )
	assert.equal( ( source.match( /\.needsUV\( false \)/g ) || [] ).length, 3 )
	assert.match( source, /storagePositions\( buffers\.coat, \{ pointsPerLine: COAT_POINTS, snap: true \} \)/ )
	assert.match( source, /stage3d\.renderer\.compute\( fur\.coatPass \)/ )
	assert.match( source, /stage3d\.camera\.layers\.enable\( VIEW_ONLY \)/ )
	assert.match( source, /stage3d\.own\( \(\) => stage3d\.camera\.layers\.disable\( VIEW_ONLY \) \)/ )
	assert.match( source, /fur\.coat\.layers\.set\( VIEW_ONLY \)/ )
	// The mirror draws every guide strand; the shadow map and the stand-in draw half of them, twice as wide.
	assert.match( source, /fur\.line\.layers\.set\( MIRROR_ONLY \)/ )
	assert.match( source, /fur\.far = new MeshLine\(\)\s+\.instances\( count >> 1 \)/ )
	assert.match( source, /fur\.far\.layers\.set\( STAND_IN_LAYER \)/ )
	assert.match( source, /light\.shadow\.camera\.layers\.set\( 0 \)\s+light\.shadow\.camera\.layers\.enable\( STAND_IN_LAYER \)/ )
} )

test( 'ComputeBloomNode caches sizes and dispatches, skips zero-strength bloom, and tiles level 0 in workgroup memory', async () => {
	const source = await read( 'demo/src/utils/computeBloom.js' )
	const updateBefore = method( source, 'updateBefore' )
	const setSize = method( source, 'setSize' )
	const level0 = method( source, '_level0Kernel' )

	assert.match( setSize, /if \( !this\._sizeDirty && width === this\._sizeWidth && height === this\._sizeHeight && this\._resolutionScale === this\._sizeScale \) return/ )
	assert.match( updateBefore, /if \( this\.strength\.value <= 0 \)/ )
	assert.match( updateBefore, /renderer\.compute\( this\._dispatches \)/ )
	assert.doesNotMatch( updateBefore, /\.map\(/ )
	assert.match( level0, /workgroupArray\( 'vec4', total \)/ )
	assert.equal( ( level0.match( /workgroupBarrier\(\)/g ) || [] ).length, 3 )
	assert.doesNotMatch( source, /_brightRow\(/ )
} )

test( 'createBloomPipeline keeps RGBA16F by default, supports opt-in opaque RG11B10UFloat, and desktop mirrorFloor uses native mipmap bundles', async () => {
	const bloom = await read( 'demo/src/utils/bloomPipeline.js' )
	const mirror = await read( 'demo/src/utils/mirrorFloor.js' )

	assert.match( bloom, /opaque = false,/ )
	assert.match( bloom, /opaque && renderer\.backend\.isWebGPUBackend && renderer\.hasFeature\?\.\( 'rg11b10ufloat-renderable' \)/ )
	assert.match( bloom, /if \( node\.strength\.value <= 0 \)/ )
	assert.match( mirror, /reflector\( \{ resolutionScale: scale, generateMipmaps: !isMobile, bounces: false, depth: true \} \)/ )
	assert.doesNotMatch( stripComments( mirror ), /\.pow\( 1\.2 \)/ )
	for ( const path of ['demo/src/demos/waves.js', 'demo/src/demos/gpuPath.js', 'demo/src/demos/gpuSimplificationPrototype.js'] ) {
		assert.match( await read( path ), /createBloomPipeline\( \{[^}]*\bopaque: true\b/ )
	}
} )

test( 'Swarm pipeline optimizations remain active across Fur Dance, Surface Road, Wind Tunnel, and Ricefield', async () => {
	const furPipeline = await read( 'demo/src/utils/furDancePipeline.js' )
	assert.match( furPipeline, /createBloomNode\(/ )
	assert.doesNotMatch( furPipeline, /\bKarisBloomNode\b/ )
	assert.match( furPipeline, /denoiseNode\.iterations = 1/ )
	assert.match( furPipeline, /standIn\.setResolutionScale\( withBlur \? 0\.5 : 0\.25 \)/ )

	const roadPipeline = await read( 'demo/src/utils/roadPipeline.js' )
	assert.match( roadPipeline, /const aoScale = 0\.35/ )
	assert.match( roadPipeline, /normalPass\.setResolutionScale\( aoScale \)/ )
	assert.match( roadPipeline, /denoisePass\.iterations = 1/ )
	const roadGizmos = await read( 'demo/src/utils/surfaceRoadGizmos.js' )
	assert.match( roadGizmos, /export const overlayMaterial = color => new MeshBasicNodeMaterial\( \{ color, transparent: true,/ )

	const windTunnelStage = await read( 'demo/src/utils/windTunnelStage.js' )
	assert.match( windTunnelStage, /const bakeProbe = mirrorTunnel\(/ )
	assert.match( windTunnelStage, /return async \( isDisposed = \(\) => false \) => \{/ )
	assert.match( windTunnelStage, /try \{[\s\S]*if \( isDisposed\(\) \) return[\s\S]*probe\.update\( renderer, scene \)[\s\S]*\} finally \{/ )
	assert.match( windTunnelStage, /reflector\( \{ resolutionScale: isMobile \? 0\.16 : 0\.5, generateMipmaps: !isMobile, bounces: false \} \)/ )
	assert.doesNotMatch( stripComments( windTunnelStage ), /stage\.onUpdate\.add/ )

	const ricefieldPipeline = await read( 'demo/src/utils/ricefieldPipeline.js' )
	assert.match( ricefieldPipeline, /const light = float\( 0 \)\.toVar\( 'shaftLight' \)/ )
	assert.match( ricefieldPipeline, /light\.addAssign\(/ )
} )
