import { cos, float, Fn, length, max, mix, positionLocal, pow, reflector, rtt, screenUV, smoothstep, textureSize, transformNormalToView, uv, vec2, vec3, vec4 } from 'three/tsl'
import { AdditiveBlending, Mesh, MeshBasicNodeMaterial, PlaneGeometry } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { mirrorHeight } from '@/utils/mirrorFloor'

const MIRROR_SPAN = 48
const MIRROR_SCALE = 0.5
const MIRROR_STRENGTH = 0.14
const MIRROR_DARKNESS = 0.2
// How high above the floor a reflected thing still shows, in scene units.
const MIRROR_FADE = 3
const MIRROR_NORMAL_STRENGTH = 0.14
const MIRROR_NORMAL_FREQUENCY = 0.45
const MIRROR_NORMAL_PROJECTION = 0.025
const MIRROR_TINT = vec3( 0.68, 0.82, 1 )

/** The glossy floor under the Joins & Caps table: a blurred planar reflection that fades with height. */
export function createMirror() {
	const reflection = stage3d.own( reflector( { resolutionScale: MIRROR_SCALE, bounces: false, depth: true } ) )

	// A shallow procedural normal field bends the sampled reflection while the
	// reflector itself stays planar.
	const normalCoordinate = positionLocal.xy.mul( MIRROR_NORMAL_FREQUENCY )
	const normalDirectionA = vec2( 0.82, 0.57 )
	const normalDirectionB = vec2( -0.34, 0.94 )
	const normalDirectionC = vec2( 0.61, -0.79 )
	const normalNoise = normalDirectionA.mul( cos( normalCoordinate.dot( normalDirectionA ) ) )
		.add( normalDirectionB.mul(
			cos( normalCoordinate.dot( normalDirectionB ).mul( 1.73 ).add( 1.7 ) ).mul( 0.45 )
		) )
		.add( normalDirectionC.mul(
			cos( normalCoordinate.dot( normalDirectionC ).mul( 3.07 ).add( 4.2 ) ).mul( 0.16 )
		) )
	const flatViewNormal = transformNormalToView( vec3( 0, 0, 1 ) )
	const bumpedViewNormal = transformNormalToView(
		vec3( normalNoise.mul( MIRROR_NORMAL_STRENGTH ), 1 ).normalize()
	)
	const normalBend = vec2(
		bumpedViewNormal.x.sub( flatViewNormal.x ).negate(),
		bumpedViewNormal.y.sub( flatViewNormal.y )
	).mul( MIRROR_NORMAL_PROJECTION )
	const mirrorUV = screenUV.flipX().add( normalBend )

	// Halve the reflection three times over. The first pass already fades what stands high above the
	// floor, so the blur softens that outline too: masked afterwards, it would show the depth's steps.
	const heightOf = mirrorHeight( reflection )
	const depth = reflection.getDepthNode()
	const downsample = ( source, scale, faded ) => stage3d.own( rtt( Fn( () => {
		const halfTexel = vec2( 0.5 ).div( vec2( textureSize( source, 0 ) ) ).toConst()
		const sum = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map( ( [x, y] ) => {
			const at = uv().add( halfTexel.mul( vec2( x, y ) ) )
			const tap = source.sample( at ).rgb
			return faded ? tap.mul( smoothstep( MIRROR_FADE, 0, heightOf( depth.sample( at ), at ) ) ) : tap
		} ).reduce( ( a, b ) => a.add( b ) )
		return vec4( sum.mul( 0.25 ), 1 )
	} )(), null, null, { resolutionScale: MIRROR_SCALE * scale, depthBuffer: false } ) )
	const half = downsample( reflection, 0.5, true )
	const quarter = downsample( half, 0.25 )
	const eighth = downsample( quarter, 0.125 )
	quarter.uvNode = mirrorUV
	eighth.uvNode = mirrorUV

	const edgeFade = float( 1 ).sub(
		smoothstep( 0.04, 0.3, length( positionLocal.xy.div( MIRROR_SPAN ) ) )
	)

	const material = new MeshBasicNodeMaterial()
	material.toneMapped = false
	material.transparent = true
	material.depthWrite = false
	material.blending = AdditiveBlending
	const contrast = float( 1 + MIRROR_DARKNESS * 1.4 )
	material.colorNode = Fn( builder => {
		// Only the passes above read the reflection: have it drawn, before them.
		reflection.reflector.build( builder )
		return pow( max( mix( quarter.rgb, eighth.rgb, 0.5 ), vec3( 0 ) ), vec3( contrast ) )
			.mul( MIRROR_TINT )
			.mul( MIRROR_STRENGTH )
			.mul( edgeFade )
	} )()

	const mirror = new Mesh( new PlaneGeometry( MIRROR_SPAN, MIRROR_SPAN ), material )
	mirror.rotation.x = -Math.PI / 2
	mirror.position.set( 0, 0, -1.4 )
	mirror.renderOrder = -100
	mirror.frustumCulled = false
	mirror.add( reflection.target )
	stage3d.add( mirror )
}
