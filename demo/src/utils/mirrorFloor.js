import { cameraFar, cameraNear, cameraPosition, exp, float, length, max, min, mix, normalize, perspectiveDepthToViewZ, positionView, positionWorld, reflector, screenSize, screenUV, smoothstep, uv, vec2, vec3 } from 'three/tsl'
import { CircleGeometry, Mesh, MeshBasicNodeMaterial } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { dither } from '@/utils/dither'

const TAPS = [[0, 0, 1.5], [1, 1, 1], [-1, 1, 1], [1, -1, 1], [-1, -1, 1]]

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
	const reflection = stage3d.own( reflector( { resolutionScale, generateMipmaps: true, bounces: false, depth: true } ) )
	if ( layers ) {
		const mirror = reflection.reflector.getVirtualCamera( stage3d.camera )
		mirror.layers.disableAll()
		for ( const layer of layers ) mirror.layers.enable( layer )
	}
	const mirrorUV = screenUV.flipX()
	reflection.uvNode = mirrorUV
	const depth = reflection.getDepthNode()
	depth.uvNode = mirrorUV

	const toEye = normalize( cameraPosition.sub( positionWorld ) ).toVar()
	// How far behind the mirror the reflected point lies along the view, then how high above the
	// floor that is: 0 where something touches it, the same from any angle. Depth can't be
	// filtered, so five taps a little apart soften the outline of what it mirrors.
	const texel = vec2( 1.5 ).div( screenSize.mul( resolutionScale ) )
	const heights = TAPS.map( ( [x, y] ) => {
		const tap = x === 0 && y === 0 ? depth : depth.sample( mirrorUV.add( texel.mul( vec2( x, y ) ) ) )
		const behind = max( 0, perspectiveDepthToViewZ( tap, cameraNear, cameraFar ).negate().sub( positionView.z.negate() ) )
		return behind.mul( toEye.y ).toVar()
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
	const smoothHeight = heightSum.div( weightSum )
	reflection.levelNode = smoothHeight.div( fade ).sqrt().mul( blur ).min( blur )
	const contact = heights.map( height => smoothstep( fade, 0, height ).pow( 1.2 ) ).reduce( ( a, b ) => a.add( b ) ).mul( strength / TAPS.length )
	// Glass reflects more the flatter you look across it, and all of the backdrop at the horizon.
	const fresnel = toEye.y.oneMinus().clamp( 0, 1 ).pow( 5 ).toVar()

	const fromCenter = length( uv().sub( 0.5 ) ).mul( 2 ).toVar()
	// A pool of light in the middle, the lacquer darkening away from it.
	const lacquer = color.mul( mix( 1 - pool, 1 + pool, smoothstep( poolRadius / radius, 0, fromCenter ) ) )
	// What it mirrors takes the lacquer's hue, less so at grazing angles.
	const mirrored = reflection.rgb.mul( mix( color.mul( 0.5 ).add( 0.6 ), vec3( 1 ), fresnel ) )

	const material = new MeshBasicNodeMaterial( { transparent: edge, depthWrite: !edge } )
	const surface = mix( lacquer, mirrored, max( contact, fresnel ) )
	const shaded = paint ? mix( surface, paint.rgb, paint.a ) : surface
	material.colorNode = useDither ? dither( shaded ) : shaded
	if ( edge ) material.opacityNode = smoothstep( 1, 0.6, fromCenter )

	const floor = new Mesh( new CircleGeometry( radius, 96 ), material )
	floor.rotation.x = -Math.PI / 2
	floor.add( reflection.target )
	return floor
}
