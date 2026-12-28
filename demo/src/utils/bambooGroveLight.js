/**
 * The shafts of light that come between the culms of the bamboo grove, not a part of the MeshLine
 * lesson.
 */
import { exp, float, Fn, length, luminance, max, min, pass, rtt, screenUV, smoothstep, uniform, vec4 } from 'three/tsl'
import { MathUtils, RenderPipeline, RGBFormat, UnsignedInt101111Type, Vector2, Vector3 } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile } from '@/makio/utils/detect'
import { SUNLIGHT } from '@/utils/bambooGroveMist'
import { dither } from '@/utils/dither'
import { RESOLVED_ONLY } from '@/utils/resolvedOnly'

// Shafts start from the bright air this close to the sun, as a share of the screen's short side.
const SHAFT_HALO = 0.34
const SHAFT_FROM = [0.5, 0.9]
const SHAFT_GLOW = 1.8
// Two passes of a few taps each, the second a stride of the first: 64 steps toward the sun.
const TAPS = 8

const _sun = new Vector3()
const _ahead = new Vector3()

/**
 * Draws the scene with shafts of light: what shows of the bright air around the sun, drawn out
 * along the lines that leave it. `update()` follows the sun across the screen.
 */
export function createShafts( sun ) {
	const { renderer, scene, camera } = stage3d
	const compact = renderer.backend.isWebGPUBackend && renderer.hasFeature?.( 'rg11b10ufloat-renderable' )
	const scenePass = pass( scene, camera, { ...RESOLVED_ONLY, ...( compact ? { format: RGBFormat, type: UnsignedInt101111Type } : null ) } )
	const picture = scenePass.getTextureNode( 'output' )

	const sunAt = uniform( new Vector2() )
	// The size of the screen, in short sides.
	const sides = uniform( new Vector2() )
	const sunSeen = uniform( 0 )

	const drawnOut = ( read, reach ) => Fn( () => {
		const stride = sunAt.sub( screenUV ).mul( reach / TAPS ).toVar()
		let sum = float( 0 )
		for ( let tap = 0; tap < TAPS; tap++ ) sum = sum.add( read( screenUV.add( stride.mul( tap ) ) ) )
		return vec4( sum.div( TAPS ), 0, 0, 1 )
	} )()
	const small = { resolutionScale: isMobile ? 0.2 : 0.25, depthBuffer: false }
	const near = stage3d.own( rtt( drawnOut( at => {
		const away = length( at.sub( sunAt ).mul( sides ) )
		return smoothstep( ...SHAFT_FROM, luminance( picture.sample( at ).rgb ) ).mul( smoothstep( SHAFT_HALO, 0, away ) )
	}, 0.9 / TAPS ), null, null, small ) )
	const shafts = stage3d.own( rtt( drawnOut( at => near.sample( at ).r, 0.9 ), null, null, small ) )

	const renderPipeline = new RenderPipeline( renderer )
	const lit = picture.rgb.add( SUNLIGHT.mul( shafts.r.mul( sunSeen ).mul( SHAFT_GLOW ) ) ).toVar()
	// Bright light rolls off into white instead of clipping.
	const shown = min( lit, 0.7 ).add( exp( max( lit.sub( 0.7 ), 0 ).mul( -1 / 0.3 ) ).oneMinus().mul( 0.3 ) )
	renderPipeline.outputNode = vec4( dither( shown ), 1 )
	stage3d.renderPipeline = renderPipeline
	stage3d.own( renderPipeline )
	stage3d.own( scenePass )

	return {
		update() {
			camera.getWorldDirection( _ahead )
			_sun.copy( sun.value ).multiplyScalar( 1000 ).add( camera.position ).project( camera )
			sunAt.value.set( _sun.x * 0.5 + 0.5, 0.5 - _sun.y * 0.5 )
			sides.value.set( Math.max( camera.aspect, 1 ), Math.max( 1 / camera.aspect, 1 ) )
			// They fade as the sun leaves the picture.
			sunSeen.value = MathUtils.smoothstep( _ahead.dot( sun.value ), 0.2, 0.6 ) * ( 1 - MathUtils.smoothstep( Math.hypot( _sun.x, _sun.y ), 1, 2 ) )
		},
	}
}
