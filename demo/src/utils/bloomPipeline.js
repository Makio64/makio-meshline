import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { pass } from 'three/tsl'
import { RenderPipeline } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile } from '@/makio/utils/detect'
import { ComputeBloomNode } from '@/utils/computeBloom'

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
	return compute && renderer.backend.isWebGPUBackend ? new ComputeBloomNode( input, strength, radius, threshold ) : bloom( input, strength, radius, threshold )
}

/**
 * Soft glow pipeline for Three.js `WebGPURenderer`.
 * The scene pass keeps the renderer's MSAA so thin ribbons stay smooth; only
 * the bloom pass runs at a reduced resolution scale.
 *
 * The bloom comes from `createBloomNode()`: the compute bloom on WebGPU unless `compute: false`.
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
	resolutionScale = isMobile ? 0.3 : 0.5,
	compute = BLOOM !== 'three',
} = {} ) {
	const renderPipeline = new RenderPipeline( renderer )
	const scenePass = pass( scene, camera )
	const sceneColor = scenePass.getTextureNode( 'output' )
	const bloomPass = createBloomNode( sceneColor, { renderer, strength, radius, threshold, compute } )
	bloomPass.setResolutionScale( resolutionScale )
	renderPipeline.outputNode = sceneColor.add( bloomPass )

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
