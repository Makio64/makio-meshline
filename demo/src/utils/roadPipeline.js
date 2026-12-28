import { denoise } from 'three/addons/tsl/display/DenoiseNode.js'
import { ao } from 'three/addons/tsl/display/GTAONode.js'
import { builtinAOContext, context, mrt, normalView, pass, rtt, screenUV } from 'three/tsl'
import { Lighting, RedFormat, RenderPipeline, UnsignedByteType } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { RESOLVED_ONLY } from '@/utils/resolvedOnly'

const isMobile = typeof navigator !== 'undefined' && ( /android|iphone|ipad|ipod|windows phone/i.test( navigator.userAgent ) || ( /Macintosh/.test( navigator.userAgent ) && navigator.maxTouchPoints > 1 ) )

/** Contact occlusion in the ambient lighting, with the sun and MSAA kept intact. */
export function createRoadPipeline() {
	const { renderer, scene, camera } = stage3d
	// On mobile WebGL2, MRT normalPass + SVGF denoise triggers compatibility warnings and drops below 60 Hz;
	// direct scene rendering keeps crisp shadows and lighting at full frame rate.
	if ( isMobile && renderer?.backend?.isWebGLBackend === true ) {
		return stage3d.own( { renderPipeline: null, dispose() {} } )
	}

	const renderPipeline = new RenderPipeline( renderer )

	// GTAO gathers depth samples, which cannot read multisampled depth on WebGPU.
	// A separate prepass leaves the beauty pass free to use the renderer's MSAA.
	// 0.35 scale keeps smooth contact AO under cars/verges while cutting AO/denoise
	// VRAM and fill rate (~2x fewer pixels than 0.5, 8x fewer than full res).
	const aoScale = 0.35
	const normalPass = pass( scene, camera, { samples: 0 } )
	normalPass.name = 'Road normals and depth'
	normalPass.setResolutionScale( aoScale )
	normalPass.transparent = false
	normalPass.setMRT( mrt( { output: normalView } ) )
	normalPass.contextNode = context( { getAO: () => null } )
	const normalLighting = new Lighting()
	normalLighting.enabled = false
	normalPass.lighting = normalLighting
	const normals = normalPass.getTextureNode()
	const depth = normalPass.getTextureNode( 'depth' )

	const aoPass = ao( depth, normals, camera )
	aoPass.resolutionScale = aoScale
	aoPass.samples.value = isMobile ? 6 : 8
	aoPass.radius.value = 1.2
	aoPass.scale.value = 0.9
	aoPass.thickness.value = 1

	// Spatial denoising avoids trails behind the fast-moving cars. Material UVs
	// never enter the screen-space filter: render it to its own reduced-size texture.
	const denoisePass = denoise( aoPass.getTextureNode(), { depth, normal: normals, camera } )
	denoisePass.iterations = 1
	denoisePass.planePhi.value = 0.2
	denoisePass.normalPhi.value = 32
	const denoisedAO = rtt( denoisePass, null, null, {
		resolutionScale: aoScale,
		depthBuffer: false,
		format: RedFormat,
		type: UnsignedByteType,
	} )

	const scenePass = pass( scene, camera, RESOLVED_ONLY )
	scenePass.contextNode = builtinAOContext( denoisedAO.sample( screenUV ).r )
	renderPipeline.outputNode = scenePass

	// PassNode, GTAONode and RTTNode follow the renderer's drawing-buffer size.
	const pipeline = stage3d.own( {
		renderPipeline,
		normalPass,
		scenePass,
		aoPass,
		denoisePass,
		denoisedAO,
		dispose() {
			if ( stage3d.renderPipeline === renderPipeline ) stage3d.renderPipeline = null
			renderPipeline.dispose()
			scenePass.dispose()
			denoisedAO.dispose()
			denoisePass.dispose()
			aoPass.dispose()
			normalPass.dispose()
			normalLighting.dispose()
		},
	} )
	stage3d.renderPipeline = renderPipeline
	return pipeline
}
