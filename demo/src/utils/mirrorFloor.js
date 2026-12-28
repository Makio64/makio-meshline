import { cameraPosition, exp, exp2, float, Fn, length, max, min, mix, normalize, positionWorld, positionWorldDirection, reflector, rtt, screenUV, select, smoothstep, textureSize, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { CircleGeometry, Mesh, MeshBasicNodeMaterial, Vector2, Vector4 } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile } from '@/makio/utils/detect'
import { dither } from '@/utils/dither'

const TAPS = [[0, 0, 1.5], [1, 1, 1], [-1, 1, 1], [1, -1, 1], [-1, -1, 1]]

/**
 * Has a `reflector()` with mipmaps draw only the first `levels` of them, those its blur reads.
 * three draws every level down to a single texel, each in a pass of its own, every frame.
 */
export function limitMirrorLevels( { reflector }, levels ) {
	reflector.getRenderTarget( reflector.getVirtualCamera( stage3d.camera ) ).texture.mipmaps.length = levels
}

/**
 * For a level mirror that three's `reflector()` draws for the stage's camera: a function giving how
 * high above the mirror a reflected point stands, from the `depth` the reflector kept of it `at` some
 * place in its picture, in the coordinates of `screenUV`.
 *
 * The reflector lays its near plane on the mirror, so that nothing under it shows. Its depth is
 * then no distance to the eye: it is `scale * height / distance`, 0 on the mirror itself.
 */
export function mirrorHeight( reflection ) {
	const camera = reflection.reflector.getVirtualCamera( stage3d.camera )
	const plane = uniform( new Vector4() ).onRenderUpdate( ( frame, { value } ) => {
		const m = camera.projectionMatrix.elements
		value.set( m[2], m[6], m[10], m[14] )
		if ( stage3d.isWebGPU ) return
		// WebGL2 draws with depths of -1 to 1, and keeps them as 0 to 1.
		value.z -= 1
		value.divideScalar( 2 )
	} )
	const spread = uniform( new Vector2() ).onRenderUpdate( ( frame, { value } ) => {
		const m = camera.projectionMatrix.elements
		value.set( 2 / m[0], -2 / m[5] )
	} )
	return ( depth, at ) => {
		const ray = vec3( at.sub( 0.5 ).mul( spread ), -1 )
		const distance = plane.w.div( min( depth.sub( plane.xyz.dot( ray ) ), -1e-5 ) )
		return depth.mul( distance ).div( length( plane.xyz ) )
	}
}

/**
 * A `backgroundNode` that a mirror floor of `lacquer` runs into, so that its disc has no edge: above the
 * horizon the `wall( height )`, by the sine of the angle it is seen at, and under it what the floor would
 * show of that wall.
 */
export const mirroredBackdrop = ( wall, lacquer ) => Fn( () => {
	const height = positionWorldDirection.normalize().y.toVar()
	const glass = height.abs().oneMinus().pow( 5 ).toVar()
	const floor = mix( lacquer, wall( height.negate() ).mul( mix( lacquer.mul( 0.5 ).add( 0.6 ), vec3( 1 ), glass ) ), glass )
	return vec4( select( height.greaterThan( 0 ), wall( height ), floor ), 1 )
} )()

/**
 * A lacquered stage floor that mirrors what stands on it. The reflection is crisp where things
 * touch the floor, then blurs and fades with how high above it they are, so a figure stands on
 * its own reflection that melts away under it. Seen flatter, the lacquer turns to glass and
 * mirrors the backdrop, so the floor runs into it with no horizon line.
 *
 * - `color`: the lacquer, a TSL colour node (it can follow a uniform).
 * - `pool`: how much brighter the middle of the floor is lit, over `poolRadius` scene units.
 * - `fade`: how high above the floor a reflected thing still shows, in scene units.
 * - `blur`: how soft its reflection grows there, in mip levels of the reflection.
 * - `strength`: how much the floor mirrors what stands on it, from 0 (lacquer only) to 1.
 * - `paint`: an optional vec4 node painted over it, colour and how much of it.
 * - `edge`: whether the disc dissolves into the backdrop at its edge (else it is opaque).
 * - `layers`: optional layer numbers to enable on the mirror's own virtual camera.
 * - `dither`: whether to apply 8-bit sRGB dither here (set `false` when a post pipeline dithers).
 */
export function createMirrorFloor( { radius = 40, color, pool = 0.5, poolRadius = 6, fade = 2.5, blur = 4.5, strength = 0.8, paint = null, edge = true, resolutionScale = 0.5, layers = null, dither: useDither = true } ) {
	const scale = isMobile ? Math.min( resolutionScale, 0.45 ) : resolutionScale
	// Mipmaps are the cheapest blur on desktop: three draws them all in one go, where each `rtt()`
	// pass of a downsample chain costs a render of its own.
	const reflection = stage3d.own( reflector( { resolutionScale: scale, generateMipmaps: !isMobile, bounces: false, depth: true } ) )
	if ( !isMobile ) limitMirrorLevels( reflection, Math.ceil( blur ) + 1 )
	if ( layers ) {
		const mirror = reflection.reflector.getVirtualCamera( stage3d.camera )
		mirror.layers.disableAll()
		for ( const layer of layers ) mirror.layers.enable( layer )
	}
	const depth = reflection.getDepthNode()
	const heightOf = mirrorHeight( reflection )

	// 3-level RTT box-downsample chain avoids per-frame reflector mipmap generation passes on mobile.
	const downsample = ( src, levelScale ) => stage3d.own( rtt( Fn( () => {
		const u = uv().toConst()
		const halfTexel = vec2( 0.5 ).div( vec2( textureSize( src, 0 ) ) ).toConst()
		const c = src.sample( u.add( halfTexel.mul( vec2( -1, -1 ) ) ) ).rgb
			.add( src.sample( u.add( halfTexel.mul( vec2( 1, -1 ) ) ) ).rgb )
			.add( src.sample( u.add( halfTexel.mul( vec2( -1, 1 ) ) ) ).rgb )
			.add( src.sample( u.add( halfTexel.mul( vec2( 1, 1 ) ) ) ).rgb )
			.mul( 0.25 )
		return vec4( c, 1 )
	} )(), null, null, { resolutionScale: levelScale, depthBuffer: false, generateMipmaps: false } ) )
	const levels = isMobile ? [reflection] : []
	for ( let i = 1; isMobile && i < 4; i++ ) levels.push( downsample( levels[i - 1], scale * 0.5 ** i ) )

	// What the floor shows of the reflection: its colour, blurred by how high above the floor things
	// stand, and in alpha how much of it is left there. Worked out at the reflection's own size, a
	// texel of its depth for a texel of this, then smoothed as the floor samples it.
	const melted = stage3d.own( rtt( Fn( () => {
		const at = uv().toConst()
		const texel = vec2( 1 ).div( vec2( textureSize( depth, 0 ) ) ).toConst()
		// 0 where something touches the floor. Depth can't be filtered, so five taps a little apart
		// soften the outline of what it mirrors.
		const heights = TAPS.map( ( [x, y] ) => {
			const tap = at.add( texel.mul( vec2( x, y ) ) )
			return heightOf( depth.sample( tap ), tap ).toVar()
		} )
		// Softly blend toward the nearest tap within `fade`, so solid silhouettes stay crisp while
		// isolated thin fur taps do not snap the reflection mip level across adjacent pixels.
		const clamped = heights.map( height => min( height, fade ).toVar() )
		const nearest = clamped.reduce( ( a, b ) => min( a, b ) ).toVar()
		let heightSum = float( 0 )
		let weightSum = float( 0 )
		for ( let i = 0; i < TAPS.length; i++ ) {
			const w = exp( clamped[i].sub( nearest ).mul( -2.8 / fade ) ).mul( TAPS[i][2] ).toVar()
			heightSum = heightSum.add( clamped[i].mul( w ) )
			weightSum = weightSum.add( w )
		}
		const softness = heightSum.div( weightSum ).div( fade ).sqrt().toVar()
		const contact = heights.map( height => {
			const s = smoothstep( fade, 0, height ).toConst()
			return s.mul( mix( 0.8, 1, s ) )
		} ).reduce( ( a, b ) => a.add( b ) ).mul( strength / TAPS.length )

		if ( !isMobile ) {
			// Four taps a mip texel apart, so a thin bright line blurs into a soft one, not a row of beads.
			const level = softness.mul( blur ).min( blur ).toVar()
			const spread = texel.mul( exp2( level ).sub( 1 ).mul( 0.75 ) ).toVar()
			const blurred = [[-1, -1], [1, -1], [-1, 1], [1, 1]]
				.map( ( [x, y] ) => reflection.sample( at.add( spread.mul( vec2( x, y ) ) ) ).level( level ).rgb )
				.reduce( ( a, b ) => a.add( b ) )
			return vec4( blurred.mul( 0.25 ), contact )
		}
		const t = softness.mul( 3 ).clamp( 0, 3 ).toVar()
		const colors = levels.map( level => level.sample( at ).rgb )
		return vec4( colors.reduce( ( color, next, i ) => mix( color, next, t.sub( i - 1 ).clamp( 0, 1 ) ) ), contact )
	} )(), null, null, { resolutionScale: scale, depthBuffer: false, generateMipmaps: false } ) )
	melted.uvNode = screenUV.flipX()

	// Glass reflects more the flatter you look across it, and all of the backdrop at the horizon.
	const fresnel = normalize( cameraPosition.sub( positionWorld ) ).y.oneMinus().clamp( 0, 1 ).pow( 5 ).toVar()

	const fromCenter = length( uv().sub( 0.5 ) ).mul( 2 ).toVar()
	// A pool of light in the middle, the lacquer darkening away from it.
	const lacquer = color.mul( mix( 1 - pool, 1 + pool, smoothstep( poolRadius / radius, 0, fromCenter ) ) )
	// What it mirrors takes the lacquer's hue, less so at grazing angles.
	const mirrored = melted.rgb.mul( mix( color.mul( 0.5 ).add( 0.6 ), vec3( 1 ), fresnel ) )

	const material = new MeshBasicNodeMaterial( { transparent: edge, depthWrite: !edge } )
	material.colorNode = Fn( builder => {
		// Only `melted` reads the reflection: have it drawn, before that.
		reflection.reflector.build( builder )
		const surface = mix( lacquer, mirrored, max( melted.a, fresnel ) )
		const shaded = paint ? mix( surface, paint.rgb, paint.a ) : surface
		return useDither ? dither( shaded ) : shaded
	} )()
	if ( edge ) material.opacityNode = smoothstep( 1, 0.6, fromCenter )

	const floor = new Mesh( new CircleGeometry( radius, 96 ), material )
	floor.rotation.x = -Math.PI / 2
	floor.add( reflection.target )
	return floor
}
