/**
 * Ricefield render pipeline: the scene, a wide soft bloom over it, shafts of evening light,
 * and the finish of a painting. Nothing here reads depth or normals: the village paints its
 * own shade and its own lamplight (see ricefieldVillageLooks.js), so the picture has no
 * screen-space grain.
 */
import { color, float, Fn, If, length, luminance, mix, pass, rtt, screenCoordinate, screenUV, smoothstep, texture, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { MathUtils, RenderPipeline, Vector2, Vector3 } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile } from '@/makio/utils/detect'
import { createBloomNode } from '@/utils/bloomPipeline'
import { RESOLVED_ONLY } from '@/utils/resolvedOnly'
import { SUN_DIRECTION, SUN_GLOW } from '@/utils/ricefieldScenery'
import { createPaper } from '@/utils/ricefieldVillageTextures'

// How many CSS pixels a texel of the paper covers: its grain shows without being counted.
const PAPER_TEXEL = 1.4
const _sun = new Vector3()
const _ahead = new Vector3()

/**
 * Shafts of evening light: the bright sky around the sun, drawn out along the lines that
 * leave it, so what stands against the sun lets long soft rays through toward the viewer.
 * They are rendered at a quarter of the resolution: a shaft has no detail to lose.
 */
function lightShafts( sceneColor, { shaftScale, shaftTaps } ) {
	const { camera } = stage3d
	// Where the sun stands on screen, and how much of it there is to see: none of it once it
	// is behind the camera or far off to one side.
	const sunAt = uniform( new Vector2() )
	const sunSeen = uniform( 0 ).onRenderUpdate( () => {
		_sun.copy( SUN_DIRECTION ).multiplyScalar( 1000 ).add( camera.position ).project( camera )
		sunAt.value.set( _sun.x * 0.5 + 0.5, 0.5 - _sun.y * 0.5 )
		const ahead = camera.getWorldDirection( _ahead ).dot( SUN_DIRECTION )
		const screenDist = Math.sqrt( _sun.x * _sun.x + _sun.y * _sun.y )
		return MathUtils.smoothstep( ahead, 0.1, 0.6 ) * ( 1 - MathUtils.smoothstep( screenDist, 0.9, 1.7 ) )
	} )
	// With no sun to see, there is no light to draw out, and the picture is not read at all.
	const shafts = Fn( () => {
		const rays = float( 0 ).toVar( 'shaftRays' )
		If( sunSeen.greaterThan( 0 ), () => {
			const toSun = sunAt.sub( screenUV ).toVar( 'shaftToSun' )
			const light = float( 0 ).toVar( 'shaftLight' )
			for ( let tap = 0; tap < shaftTaps; tap++ ) {
				const along = tap / shaftTaps
				const bright = smoothstep( 0.6, 1.05, luminance( sceneColor.sample( screenUV.add( toSun.mul( along * 0.94 ) ) ).rgb ) )
				light.addAssign( bright.mul( 1 - along * 0.55 ) )
			}
			rays.assign( light.div( shaftTaps ).mul( sunSeen ) )
		} )
		return vec4( vec3( rays ), 1 )
	} )()
	return rtt( shafts, null, null, { resolutionScale: shaftScale, depthBuffer: false } )
}

/**
 * The finish of the picture, in linear color. The shafts light what is dark more than what is
 * already bright. The corners sink into a warm dusk, the darks never reach black, as in a
 * print that has faded a little, and the tooth of `paper` shows through the paint: it stays
 * with the screen, like the sheet a background is painted on.
 */
function finished( picture, shafts, paper ) {
	const sheet = screenCoordinate.xy.div( paper.image.width * PAPER_TEXEL * stage3d.renderer.getPixelRatio() )
	return Fn( () => {
		const rays = shafts.sample( screenUV ).r
		const lit = picture.rgb.add( color( SUN_GLOW ).mul( rays ).mul( 0.42 ).mul( picture.rgb.oneMinus().clamp() ) )
		const corner = smoothstep( 0.4, 0.98, length( screenUV.sub( 0.5 ).mul( vec2( 1.12, 1 ) ) ) )
		const dimmed = mix( lit, lit.mul( vec3( 0.66, 0.58, 0.62 ) ), corner.mul( 0.55 ) )
		const faded = dimmed.add( vec3( 0.024, 0.015, 0.027 ).mul( dimmed.oneMinus().clamp() ) )
		const tooth = texture( paper, sheet ).r.sub( 0.5 )
		return vec4( faded.mul( tooth.mul( 0.11 ).add( 1 ) ), 1 )
	} )()
}

/** The scene, its bloom, its shafts of light and its finish. `strength`, `radius` and `threshold` are the bloom's. */
export function createRicefieldPipeline( { strength, radius, threshold } ) {
	const { renderer, scene, camera } = stage3d
	const isWebGPU = Boolean( renderer.backend?.isWebGPUBackend )
	const shaftScale = isMobile && !isWebGPU ? 0.2 : 0.25
	const shaftTaps = isMobile ? ( isWebGPU ? 10 : 6 ) : 14
	const renderPipeline = new RenderPipeline( renderer )
	const scenePass = pass( scene, camera, RESOLVED_ONLY )
	const sceneColor = scenePass.getTextureNode( 'output' )
	const bloomPass = createBloomNode( sceneColor, { renderer, strength, radius, threshold } )
	// Keep desktop at 0.35: ComputeBloomNode uses fixed texel radii, so lowering scale widens the sun halo.
	bloomPass.setResolutionScale( isMobile ? ( isWebGPU ? 0.25 : 0.2 ) : 0.35 )
	const shafts = lightShafts( sceneColor, { shaftScale, shaftTaps } )
	const paper = createPaper()
	renderPipeline.outputNode = finished( sceneColor.add( bloomPass ), shafts, paper )

	const pipeline = stage3d.own( {
		renderPipeline,
		scenePass,
		bloomPass,
		dispose() {
			if ( stage3d.renderPipeline === renderPipeline ) stage3d.renderPipeline = null
			renderPipeline.dispose()
			bloomPass.dispose()
			shafts.dispose()
			scenePass.dispose()
			paper.dispose()
		},
	} )
	stage3d.renderPipeline = renderPipeline
	return pipeline
}
