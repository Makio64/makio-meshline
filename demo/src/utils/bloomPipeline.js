import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { pass, vec4 } from 'three/tsl'
import { Color, RenderPipeline, RGBFormat, UnsignedInt101111Type } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile } from '@/makio/utils/detect'
import { ComputeBloomNode } from '@/utils/computeBloom'
import { dither } from '@/utils/dither'
import { RESOLVED_ONLY } from '@/utils/resolvedOnly'

const _clearColor = new Color()

// `?bloom=three` draws the bloom with three's node, even where the renderer runs WebGPU.
const BLOOM = new URLSearchParams( globalThis.location?.search ).get( 'bloom' )

/**
 * The bloom of `input`, a texture node such as a pass's output: in one compute pass
 * (`ComputeBloomNode`) where `renderer` runs WebGPU, the look of three's `BloomNode` for less GPU
 * time, and three's node on WebGL2 or with `compute: false`. Both have the `strength`, `radius` and
 * `threshold` uniforms and `setResolutionScale()`.
 */
export function createBloomNode( input, {
	renderer = stage3d.renderer,
	strength = 1,
	radius = 0,
	threshold = 0,
	compute = BLOOM !== 'three',
} = {} ) {
	if ( compute && renderer.backend.isWebGPUBackend ) return new ComputeBloomNode( input, strength, radius, threshold )
	const node = bloom( input, strength, radius, threshold )
	const updateBefore = node.updateBefore.bind( node )
	let zeroed = false
	let zeroWidth = 0
	let zeroHeight = 0
	node.updateBefore = frame => {
		if ( node.strength.value <= 0 ) {
			const target = node._renderTargetsHorizontal[0]
			if ( zeroed && target.width === zeroWidth && target.height === zeroHeight ) return
			const { renderer: activeRenderer } = frame
			const savedTarget = activeRenderer.getRenderTarget()
			const savedClearAlpha = activeRenderer.getClearAlpha()
			activeRenderer.getClearColor( _clearColor )
			activeRenderer.setRenderTarget( target )
			activeRenderer.setClearColor( 0x000000, 0 )
			activeRenderer.clear( true, false, false )
			activeRenderer.setRenderTarget( savedTarget )
			activeRenderer.setClearColor( _clearColor, savedClearAlpha )
			zeroed = true
			zeroWidth = target.width
			zeroHeight = target.height
			return
		}
		zeroed = false
		updateBefore( frame )
	}
	return node
}

/**
 * Soft glow pipeline for Three.js `WebGPURenderer`.
 * The scene pass keeps the renderer's MSAA so thin ribbons stay smooth; only
 * the bloom pass runs at a reduced resolution scale.
 *
 * The bloom comes from `createBloomNode()`: the compute bloom on WebGPU unless `compute: false`.
 *
 * `opaque: true` opts into `RG11B10UFloat` (half the `RGBA16F` MSAA + resolve footprint) on WebGPU;
 * only set it when every material drawn into `scenePass` is opaque (no alpha/additive blending).
 *
 * `depth: true` keeps the depth of `scenePass`, for an effect that reads it.
 *
 * Accepts explicit `{ renderer, scene, camera }` so it can be reused directly
 * in standalone projects, while defaulting to `stage3d` inside the demo app.
 */
export function createBloomPipeline( {
	renderer = stage3d.renderer,
	scene = stage3d.scene,
	camera = stage3d.camera,
	strength = 0.7,
	radius = 0.35,
	threshold = 0,
	resolutionScale = isMobile ? ( renderer.backend.isWebGPUBackend ? 0.3 : 0.25 ) : 0.5,
	compute = BLOOM !== 'three',
	opaque = false,
	depth = false,
} = {} ) {
	const renderPipeline = new RenderPipeline( renderer )
	const hdrOptions = opaque && renderer.backend.isWebGPUBackend && renderer.hasFeature?.( 'rg11b10ufloat-renderable' )
		? { format: RGBFormat, type: UnsignedInt101111Type }
		: undefined
	const scenePass = pass( scene, camera, { ...hdrOptions, ...RESOLVED_ONLY, storeMultisampledDepthBuffer: depth } )
	const sceneColor = scenePass.getTextureNode( 'output' )
	const bloomPass = createBloomNode( sceneColor, { renderer, strength, radius, threshold, compute } )
	bloomPass.setResolutionScale( resolutionScale )
	const lit = sceneColor.add( bloomPass )
	// A halo is a long soft gradient: without the noise, it shows its steps on an 8-bit screen.
	renderPipeline.outputNode = vec4( dither( lit.rgb ), lit.a )

	const bloomPipeline = {
		renderPipeline,
		scenePass,
		bloomPass,
		dispose() {
			if ( stage3d.renderPipeline === renderPipeline ) stage3d.renderPipeline = null
			renderPipeline.dispose()
			bloomPass.dispose()
			scenePass.dispose()
		},
	}

	if ( renderer === stage3d.renderer ) {
		stage3d.renderPipeline = renderPipeline
		stage3d.own( bloomPipeline )
	}

	return bloomPipeline
}
