/**
 * Willow render pipeline: the scene, a soft bloom over it, and the light of the low sun.
 * Two things draw that light. Shafts are the classic screen effect: whatever of the sun and
 * its glow shows between the leaves is drawn out along the lines that leave the sun. They
 * are crisp, and only there while the sun is in the picture. The mist is the same light
 * followed through the air: every line of sight gathers the light of the mist it crosses,
 * except where the tree's shade (see willowShade.js) keeps the sun from it. It is soft, and
 * there from every side.
 */
import { clamp, color, dot, exp, float, Fn, If, interleavedGradientNoise, length, luminance, max, min, mix, pass, pow, rtt, screenCoordinate, screenSize, screenUV, smoothstep, sqrt, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { MathUtils, RenderPipeline, Vector2, Vector3 } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile } from '@/makio/utils/detect'
import { createBloomNode } from '@/utils/bloomPipeline'
import { SUN } from '@/utils/willowScenery'
import { SHADE_BACK, SHADE_FRONT, SUN_STANDOFF } from '@/utils/willowShade'

// The light is drawn at this share of the resolution: it has no fine detail to lose.
const LIGHT_SCALE = 0.5

// Shafts start from what is bright around the sun on screen: its disc and the glow around
// it, this wide in screen heights, where the sky shows, and the leaves the sun shines
// through. Whatever is darker than `SHAFT_FROM` gives none, which is what cuts the shafts.
const SUN_DISC = 0.06
const SUN_HALO = 0.24
const HALO_SHARE = 0.12
const SHAFT_FROM = [0.68, 0.94]
// How many times each line to the sun is read, how fast a shaft thins out, per screen height
// from the sun, and how bright it starts.
const SHAFT_STEPS = isMobile ? 20 : 36
const SHAFT_FADE = 1.7
const SHAFT_GLOW = 11
// A line that the tree cuts off from the sun is as dark as the others are bright: how fast
// that shadow thins out, and how deep it starts.
const SHADOW_FADE = 1.1
const SHADOW_DEPTH = 6.5

// The mist is thickest on the water around the islet. It thins out to nothing over these
// distances from the trunk and above the water, and is not looked for past `MIST_EDGE`.
const MIST_REACH = 16
const MIST_HEIGHT = 9
const MIST_EDGE = 44
// How many times each line of sight is read in the tree's shade, and on each side of it.
const SHADE_STEPS = isMobile ? 12 : 18
const OPEN_STEPS = isMobile ? 4 : 5
// Mist throws light forward: it glows most to an eye that looks toward the sun.
const MIST_FORWARD = 0.5
const MIST_GLOW = 0.015
// How much of itself the mist gives up while the sun is in the picture.
const MIST_YIELDS = 0.75
// Light that came through the crown stands out more than the open air beside it: it is what
// the eye reads as a beam. A beam starts to count around the middle of the tree, from this
// far before it to this far behind, and the crown is whatever the sun's view shows once it
// is halved this many times over.
const BEAM_GLOW = 0.055
const BEAM_FROM = [-2, 3]
const CROWN_BLUR = 5
// The haze behind the tree's shade loses the sun's light and keeps the sky's: how fast it
// does, and the tint it takes.
const SHADE_DEPTH = 0.3
const SHADE_TINT = color( 0x8d99b4 )
// The scene's own haze sets in over these distances (see `hazed()` in willowScenery.js).
const HAZE_FROM = 14
const HAZE_TO = 70

const _offset = new Vector3()
const _sun = new Vector3()

// The light of the sun in the air, per pixel: the mist it lights, the mist the tree shades,
// the beams that come through the crown, and the shafts.
function sunlight( scenePass, sceneColor, shade ) {
	const { camera } = stage3d

	// The eye, and the three directions that take it to any pixel.
	const ahead = uniform( new Vector3() )
	const right = uniform( new Vector3() )
	const up = uniform( new Vector3() )
	// The eye again, as the sun sees it: across, up, and how far down its light.
	const eyeLit = uniform( new Vector3() )
	// Where the sun stands on screen, and how much of it there is to see: none of it once it
	// is behind the camera or far off to one side.
	const sunAt = uniform( new Vector2() )
	const aspect = uniform( 1 )
	const sunSeen = uniform( 0 )
	// All of them change together, so the update of one sets them all, once a frame.
	const eye = uniform( new Vector3() ).onRenderUpdate( ( frame, self ) => {
		const reach = Math.tan( MathUtils.degToRad( camera.fov ) / 2 )
		camera.getWorldDirection( ahead.value )
		right.value.setFromMatrixColumn( camera.matrixWorld, 0 ).multiplyScalar( reach * camera.aspect )
		up.value.setFromMatrixColumn( camera.matrixWorld, 1 ).multiplyScalar( reach )
		self.value.setFromMatrixPosition( camera.matrixWorld )
		_offset.copy( self.value ).sub( shade.place )
		eyeLit.value.set( _offset.dot( shade.across ), _offset.dot( shade.upward ), -_offset.dot( SUN ) )

		_sun.copy( SUN ).multiplyScalar( 1000 ).add( self.value ).project( camera )
		sunAt.value.set( _sun.x * 0.5 + 0.5, 0.5 - _sun.y * 0.5 )
		aspect.value = camera.aspect
		sunSeen.value = MathUtils.smoothstep( ahead.value.dot( SUN ), 0.1, 0.5 ) * ( 1 - MathUtils.smoothstep( Math.hypot( _sun.x, _sun.y ), 1.05, 1.9 ) )
	} )

	const sceneViewZ = scenePass.getViewZNode()

	// What shows of the sun at each pixel: how bright the picture is there, and how close to
	// the sun.
	const sunShown = rtt( Fn( () => {
		const away = length( sunAt.sub( screenUV ).mul( vec2( aspect, 1 ) ) )
		const sun = smoothstep( 0, SUN_DISC, away ).oneMinus().add( pow( smoothstep( 0, SUN_HALO, away ).oneMinus(), 2 ).mul( HALO_SHARE ) )
		return vec4( vec3( sun.mul( smoothstep( ...SHAFT_FROM, luminance( sceneColor.sample( screenUV ).rgb ) ) ) ), 1 )
	} )(), null, null, { resolutionScale: LIGHT_SCALE, depthBuffer: false } )

	const light = Fn( () => {
		// Each pixel starts its steps a fraction of a step in, which turns the steps into a
		// fine grain instead of bands.
		const start = interleavedGradientNoise( screenCoordinate.xy ).toVar()

		// Shafts: from this pixel to the sun, the sun that shows along the way. With no sun to
		// see there is nothing to draw out, and the picture is not read at all.
		const shafts = float( 0 ).toVar( 'shafts' )
		const shadow = float( 0 ).toVar( 'shadow' )
		If( sunSeen.greaterThan( 0 ), () => {
			const toSun = sunAt.sub( screenUV ).toVar()
			const reach = length( toSun.mul( vec2( aspect, 1 ) ) )
			let shown = float( 0 )
			for ( let tap = 0; tap < SHAFT_STEPS; tap++ ) {
				// Reads crowd toward the sun, where the leaves in front of it decide which lines
				// carry light: each stands for the stretch of the line around it.
				const step = start.add( tap ).div( SHAFT_STEPS ).oneMinus().toVar()
				shown = shown.add( sunShown.sample( screenUV.add( toSun.mul( step.mul( step ).oneMinus() ) ) ).r.mul( step ) )
			}
			// `shown` is the share of the line that looks at the sun. Times the line's length it
			// is how much sun the line crosses, the same near and far: the shafts then thin out
			// with distance, as light does in haze.
			const crossed = shown.mul( 2 / SHAFT_STEPS ).mul( reach ).toVar()
			shafts.assign( crossed.mul( exp( reach.mul( -SHAFT_FADE ) ) ).mul( sunSeen ) )
			// How much sun the line would cross with nothing in the way: what is missing of it
			// is the shadow of whatever stands before the sun.
			const disc = min( reach.div( SUN_DISC ), 1 ).toVar()
			const halo = min( reach.div( SUN_HALO ), 1 ).toVar()
			const whole = disc.sub( disc.pow( 3 ) ).add( disc.pow( 4 ).mul( 0.5 ) ).mul( SUN_DISC )
				.add( halo.sub( halo.pow( 3 ).mul( 2 ) ).add( halo.pow( 4 ) ).add( halo.pow( 5 ).mul( 1.8 ) ).sub( halo.pow( 6 ).mul( 2 ) ).add( halo.pow( 7 ).mul( 4 / 7 ) ).mul( SUN_HALO * HALO_SHARE ) )
			shadow.assign( crossed.div( max( whole, 0.0001 ) ).oneMinus().clamp().mul( exp( reach.mul( -SHADOW_FADE ) ) ).mul( sunSeen ) )
		} )

		const pixel = vec2( screenUV.x.mul( 2 ).sub( 1 ), screenUV.y.mul( -2 ).add( 1 ) )
		const ray = ahead.add( right.mul( pixel.x ) ).add( up.mul( pixel.y ) ).toVar()
		const stretch = length( ray ).toVar()
		const toward = ray.div( stretch ).toVar()
		// The same line of sight, as the sun sees it.
		const towardLit = vec3( dot( toward, vec3( shade.across ) ), dot( toward, vec3( shade.upward ) ), dot( toward, vec3( SUN ) ).negate() ).toVar()

		// The line of sight ends on whatever the scene shows at this pixel.
		const farthest = sceneViewZ.negate().mul( stretch )
		// The stretch of it that is in the mist: inside a ball around the islet.
		const along = dot( eye, toward ).negate().toVar()
		const half = sqrt( max( along.mul( along ).sub( dot( eye, eye ) ).add( MIST_EDGE * MIST_EDGE ), 0 ) )
		const enter = max( along.sub( half ), 0 ).toVar()
		const leave = max( min( along.add( half ), farthest ), enter ).toVar()

		// Within it, the stretch where the tree can be in the way: a box around the tree and
		// the air behind it, laid along the sun's light.
		const steady = towardLit.abs().max( 1e-4 ).mul( towardLit.sign().add( 0.5 ).sign() )
		const near = vec3( shade.spread.negate(), SUN_STANDOFF - SHADE_FRONT ).sub( eyeLit ).div( steady )
		const far = vec3( shade.spread, SUN_STANDOFF + SHADE_BACK ).sub( eyeLit ).div( steady )
		const first = min( near, far )
		const last = max( near, far )
		const shadeFrom = clamp( max( max( first.x, first.y ), first.z ), enter, leave ).toVar()
		const shadeTo = clamp( min( min( last.x, last.y ), last.z ), shadeFrom, leave ).toVar()

		// How thick the mist is, `reach` along the line of sight.
		const mistAt = reach => {
			const spot = eye.add( toward.mul( reach ) )
			return exp( max( spot.y, 0 ).div( MIST_HEIGHT ).add( dot( spot.xz, spot.xz ).div( MIST_REACH * MIST_REACH ) ).negate() )
		}
		// The mist along a stretch that nothing shades.
		const open = ( from, to ) => {
			const span = to.sub( from ).toVar()
			let sum = float( 0 )
			for ( let tap = 0; tap < OPEN_STEPS; tap++ ) sum = sum.add( mistAt( from.add( span.mul( start.add( tap ).div( OPEN_STEPS ) ) ) ) )
			return sum.mul( span.div( OPEN_STEPS ) )
		}

		// In the box, each step asks the shade how much light gets that far on the sun's ray
		// through it: the rest of the mist there is in the shade.
		const span = shadeTo.sub( shadeFrom ).toVar()
		let lit = float( 0 )
		let dark = float( 0 )
		let beams = float( 0 )
		for ( let tap = 0; tap < SHADE_STEPS; tap++ ) {
			const reach = shadeFrom.add( span.mul( start.add( tap ).div( SHADE_STEPS ) ) ).toVar()
			const spot = eyeLit.add( towardLit.mul( reach ) ).toVar()
			const shaded = shade.shadedAt( shade.cast, spot ).toVar()
			const thick = mistAt( reach ).toVar()
			lit = lit.add( thick.mul( shaded.oneMinus() ) )
			dark = dark.add( thick.mul( shaded ) )
			// Light behind the crown, where the crown is all around it: a beam through a gap.
			const crown = shade.cast.sample( shade.seenAt( spot ) ).level( CROWN_BLUR ).r
			beams = beams.add( thick.mul( shaded.oneMinus() ).mul( crown ).mul( smoothstep( ...BEAM_FROM, spot.z.sub( SUN_STANDOFF ) ) ) )
		}

		const stride = span.div( SHADE_STEPS )
		const gathered = open( enter, shadeFrom ).add( lit.mul( stride ) ).add( open( shadeTo, leave ) )
		// A forward lobe on top of an even glow.
		const facing = dot( toward, vec3( SUN ) )
		const forward = pow( float( 1 + MIST_FORWARD * MIST_FORWARD ).sub( facing.mul( 2 * MIST_FORWARD ) ), -1.5 ).mul( 1 - MIST_FORWARD * MIST_FORWARD )
		// What the shade takes away shows on the haze behind it, not on what stands close.
		const hazy = smoothstep( HAZE_FROM, HAZE_TO, farthest )
		// While the sun is in the picture the shafts carry its light, and the mist steps back:
		// together they would veil the tree.
		const mist = sunSeen.mul( -MIST_YIELDS ).add( 1 )
		return vec4(
			gathered.mul( forward.mul( 0.5 ).add( 0.5 ) ).mul( mist ),
			// Shade shows toward the sun and across its light, and hardly at all looking down it.
			dark.mul( stride ).mul( smoothstep( -0.75, 0.35, facing ) ).mul( mist ).add( shadow.mul( SHADOW_DEPTH ) ).mul( hazy ),
			// Beams keep more of their light for an eye that looks across them, and lose most
			// of it for one that has the sun at its back.
			beams.mul( stride ).mul( forward.mul( 0.2 ).add( smoothstep( -0.8, 0.2, facing ).mul( 0.75 ).add( 0.25 ) ) ).mul( mist ),
			shafts
		)
	} )()

	const drawn = rtt( light, null, null, { resolutionScale: LIGHT_SCALE, depthBuffer: false } )
	return {
		drawn,
		dispose() {
			drawn.dispose()
			sunShown.dispose()
		},
	}
}

/** The scene, its bloom and the light of the sun. `strength`, `radius` and `threshold` are the bloom's, `shade` is the tree's. */
export function createWillowPipeline( { strength, radius, threshold, shade } ) {
	const { renderer, scene, camera } = stage3d
	const renderPipeline = new RenderPipeline( renderer )
	const scenePass = pass( scene, camera )
	const sceneColor = scenePass.getTextureNode( 'output' )
	const bloomPass = createBloomNode( sceneColor, { renderer, strength, radius, threshold } )
	bloomPass.setResolutionScale( isMobile ? 0.3 : 0.5 )
	const light = sunlight( scenePass, sceneColor, shade )

	renderPipeline.outputNode = Fn( () => {
		const picture = sceneColor.add( bloomPass ).rgb.toVar()
		// The steps' grain repeats every three pixels of the light's own picture, each way: nine
		// reads, one pixel of it apart, average the grain away and leave soft light.
		const texel = vec2( 1 / LIGHT_SCALE ).div( screenSize )
		let read = vec4( 0 )
		for ( let x = -1; x <= 1; x++ ) {
			for ( let y = -1; y <= 1; y++ ) read = read.add( light.drawn.sample( screenUV.add( texel.mul( vec2( x, y ) ) ) ) )
		}
		read = read.div( 9 ).toVar()
		const gathered = read.x
		const shaded = read.y
		const beams = read.z
		const shafts = read.w
		// The haze behind the tree's shade loses the light that the shade keeps from it.
		const dimmed = picture.mul( mix( SHADE_TINT, vec3( 1 ), exp( shaded.mul( -SHADE_DEPTH ) ) ) ).toVar()
		// The more mist the eye looks through, the less each stretch of it adds, and light
		// shows on what is dark more than on what is already bright.
		const glow = exp( gathered.mul( MIST_GLOW ).add( beams.mul( BEAM_GLOW ) ).negate() ).oneMinus()
		const misty = dimmed.add( color( 0xffd9a0 ).mul( glow ).mul( dimmed.mul( 0.8 ).oneMinus().clamp() ) ).toVar()
		return vec4( misty.add( color( 0xffe6b8 ).mul( shafts.mul( SHAFT_GLOW ) ).mul( misty.mul( 0.5 ).oneMinus().clamp() ) ), 1 )
	} )()

	stage3d.renderPipeline = renderPipeline
	return stage3d.own( {
		renderPipeline,
		dispose() {
			if ( stage3d.renderPipeline === renderPipeline ) stage3d.renderPipeline = null
			renderPipeline.dispose()
			bloomPass.dispose()
			light.dispose()
			scenePass.dispose()
		},
	} )
}
