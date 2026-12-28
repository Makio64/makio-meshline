/**
 * Willow render pipeline: the scene, a soft bloom over it, and the light of the low sun.
 * Two things draw that light. Shafts are the classic screen effect: whatever of the sun and
 * its glow shows between the leaves is drawn out along the lines that leave the sun. They
 * are crisp, and only there while the sun is in the picture. The mist is the same light
 * followed through the air: every line of sight gathers the light of the mist it crosses,
 * except where the tree's shade (see willowShade.js) keeps the sun from it. It is soft, and
 * there from every side.
 */
import { clamp, color, dot, exp, float, Fn, If, interleavedGradientNoise, inverseSqrt, length, luminance, max, min, mix, pass, pow, rtt, screenCoordinate, screenSize, screenUV, smoothstep, sqrt, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { MathUtils, RenderPipeline, Vector2, Vector3 } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile } from '@/makio/utils/detect'
import { createBloomNode } from '@/utils/bloomPipeline'
import { SUN } from '@/utils/willowScenery'
import { SHADE_BACK, SHADE_FRONT, SUN_STANDOFF } from '@/utils/willowShade'

// Shafts start from what is bright around the sun on screen: its disc and the glow around
// it, this wide in screen heights, where the sky shows, and the leaves the sun shines
// through. Whatever is darker than `SHAFT_FROM` gives none, which is what cuts the shafts.
const SUN_DISC = 0.06
const SUN_HALO = 0.24
const HALO_SHARE = 0.12
const SHAFT_FROM = [0.68, 0.94]
// How fast a shaft thins out per screen height from the sun, and how bright it starts.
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
// How many times each line of sight is read in open air beside the tree's shade.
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
function sunlight( scenePass, sceneColor, shade, { lightScale, shaftSteps, shadeSteps } ) {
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
	const eye = uniform( new Vector3() )
	let syncedFrame = -1
	const syncSun = frame => {
		if ( frame && frame.frameId === syncedFrame ) return
		if ( frame ) syncedFrame = frame.frameId
		camera.updateMatrixWorld()
		const reach = Math.tan( MathUtils.degToRad( camera.fov ) / 2 )
		camera.getWorldDirection( ahead.value )
		right.value.setFromMatrixColumn( camera.matrixWorld, 0 ).multiplyScalar( reach * camera.aspect )
		up.value.setFromMatrixColumn( camera.matrixWorld, 1 ).multiplyScalar( reach )
		eye.value.setFromMatrixPosition( camera.matrixWorld )
		_offset.copy( eye.value ).sub( shade.place )
		eyeLit.value.set( _offset.dot( shade.across ), _offset.dot( shade.upward ), -_offset.dot( SUN ) )

		_sun.copy( SUN ).multiplyScalar( 1000 ).add( eye.value ).project( camera )
		sunAt.value.set( _sun.x * 0.5 + 0.5, 0.5 - _sun.y * 0.5 )
		aspect.value = camera.aspect
		sunSeen.value = MathUtils.smoothstep( ahead.value.dot( SUN ), 0.1, 0.5 ) * ( 1 - MathUtils.smoothstep( Math.sqrt( _sun.x * _sun.x + _sun.y * _sun.y ), 1.05, 1.9 ) )
	}
	eye.onRenderUpdate( syncSun )

	const sceneViewZ = scenePass.getViewZNode()

	// What shows of the sun at each pixel: how bright the picture is there, and how close to
	// the sun.
	const sunShown = rtt( Fn( () => {
		const away = length( sunAt.sub( screenUV ).mul( vec2( aspect, 1 ) ) )
		const sun = smoothstep( 0, SUN_DISC, away ).oneMinus().add( pow( smoothstep( 0, SUN_HALO, away ).oneMinus(), 2 ).mul( HALO_SHARE ) )
		return vec4( vec3( sun.mul( smoothstep( ...SHAFT_FROM, luminance( sceneColor.sample( screenUV ).rgb ) ) ) ), 1 )
	} )(), null, null, { resolutionScale: lightScale * 0.5, depthBuffer: false } )
	const renderSunShown = sunShown.updateBefore.bind( sunShown )
	sunShown.updateBefore = frame => {
		syncSun( frame )
		if ( sunSeen.value <= 0 ) return
		renderSunShown( frame )
	}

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
			for ( let tap = 0; tap < shaftSteps; tap++ ) {
				// Reads crowd toward the sun, where the leaves in front of it decide which lines
				// carry light: each stands for the stretch of the line around it.
				const step = start.add( tap ).div( shaftSteps ).oneMinus().toVar()
				shown = shown.add( sunShown.sample( screenUV.add( toSun.mul( step.mul( step ).oneMinus() ) ) ).r.mul( step ) )
			}
			// `shown` is the share of the line that looks at the sun. Times the line's length it
			// is how much sun the line crosses, the same near and far: the shafts then thin out
			// with distance, as light does in haze.
			const crossed = shown.mul( 2 / shaftSteps ).mul( reach ).toVar()
			shafts.assign( crossed.mul( exp( reach.mul( -SHAFT_FADE ) ) ).mul( sunSeen ) )
			// How much sun the line would cross with nothing in the way: what is missing of it
			// is the shadow of whatever stands before the sun.
			const disc = min( reach.div( SUN_DISC ), 1 ).toVar()
			const disc2 = disc.mul( disc ).toVar()
			const disc4 = disc2.mul( disc2 )
			const halo = min( reach.div( SUN_HALO ), 1 ).toVar()
			const halo2 = halo.mul( halo ).toVar()
			const halo3 = halo2.mul( halo ).toVar()
			const halo4 = halo2.mul( halo2 ).toVar()
			const whole = disc.sub( disc2.mul( disc ) ).add( disc4.mul( 0.5 ) ).mul( SUN_DISC )
				.add( halo.sub( halo3.mul( 2 ) ).add( halo4 ).add( halo4.mul( halo ).mul( 1.8 ) ).sub( halo3.mul( halo3 ).mul( 2 ) ).add( halo4.mul( halo3 ).mul( 4 / 7 ) ).mul( SUN_HALO * HALO_SHARE ) )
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
		const invMistHeight = 1 / MIST_HEIGHT
		const invMistReachSq = 1 / ( MIST_REACH * MIST_REACH )
		const mistAt = reach => {
			const spot = eye.add( toward.mul( reach ) )
			return exp( max( spot.y, 0 ).mul( invMistHeight ).add( dot( spot.xz, spot.xz ).mul( invMistReachSq ) ).negate() )
		}
		// The mist along a stretch that nothing shades.
		const open = ( from, to ) => {
			const span = to.sub( from ).toVar()
			const total = float( 0 ).toVar()
			If( span.greaterThan( 0.001 ), () => {
				let sum = float( 0 )
				for ( let tap = 0; tap < OPEN_STEPS; tap++ ) sum = sum.add( mistAt( from.add( span.mul( start.add( tap ).div( OPEN_STEPS ) ) ) ) )
				total.assign( sum.mul( span.div( OPEN_STEPS ) ) )
			} )
			return total
		}

		// In the box, each step asks the shade how much light gets that far on the sun's ray
		// through it: the rest of the mist there is in the shade.
		const span = shadeTo.sub( shadeFrom ).toVar()
		const lit = float( 0 ).toVar()
		const dark = float( 0 ).toVar()
		const beams = float( 0 ).toVar()
		If( span.greaterThan( 0.001 ), () => {
			let litSum = float( 0 )
			let darkSum = float( 0 )
			let beamSum = float( 0 )
			for ( let tap = 0; tap < shadeSteps; tap++ ) {
				const reach = shadeFrom.add( span.mul( start.add( tap ).div( shadeSteps ) ) ).toVar()
				const spot = eyeLit.add( towardLit.mul( reach ) ).toVar()
				const shaded = shade.shadedAt( shade.cast, spot ).toVar()
				const thick = mistAt( reach ).toVar()
				litSum = litSum.add( thick.mul( shaded.oneMinus() ) )
				darkSum = darkSum.add( thick.mul( shaded ) )
				// Light behind the crown, where the crown is all around it: a beam through a gap.
				const crown = isMobile
					? shade.crown.sample( shade.seenAt( spot ) ).r
					: shade.cast.sample( shade.seenAt( spot ) ).level( CROWN_BLUR ).r
				beamSum = beamSum.add( thick.mul( shaded.oneMinus() ).mul( crown ).mul( smoothstep( ...BEAM_FROM, spot.z.sub( SUN_STANDOFF ) ) ) )
			}
			lit.assign( litSum )
			dark.assign( darkSum )
			beams.assign( beamSum )
		} )

		const stride = span.div( shadeSteps )
		const gathered = open( enter, shadeFrom ).add( lit.mul( stride ) ).add( open( shadeTo, leave ) )
		// A forward lobe on top of an even glow.
		const facing = dot( toward, vec3( SUN ) )
		const hgInv = inverseSqrt( max( float( 1 + MIST_FORWARD * MIST_FORWARD ).sub( facing.mul( 2 * MIST_FORWARD ) ), 1e-4 ) ).toVar()
		const forward = hgInv.mul( hgInv ).mul( hgInv ).mul( 1 - MIST_FORWARD * MIST_FORWARD )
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

	const drawn = rtt( light, null, null, { resolutionScale: lightScale, depthBuffer: false } )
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
	const isWebGPU = Boolean( renderer.backend?.isWebGPUBackend )
	const lightScale = isMobile ? ( isWebGPU ? 0.35 : 0.25 ) : 0.4
	const shaftSteps = isMobile ? ( isWebGPU ? 16 : 10 ) : 24
	const shadeSteps = isMobile ? ( isWebGPU ? 10 : 6 ) : 12
	const renderPipeline = new RenderPipeline( renderer )
	// The light reads its depth: only the samples of its colour can go.
	const scenePass = pass( scene, camera, { storeMultisampledColorBuffer: false } )
	const sceneColor = scenePass.getTextureNode( 'output' )
	const bloomPass = createBloomNode( sceneColor, { renderer, strength, radius, threshold } )
	bloomPass.setResolutionScale( isMobile ? ( isWebGPU ? 0.3 : 0.25 ) : 0.5 )
	const light = sunlight( scenePass, sceneColor, shade, { lightScale, shaftSteps, shadeSteps } )

	renderPipeline.outputNode = Fn( () => {
		const picture = sceneColor.add( bloomPass ).rgb.toVar()
		// Four bilinear-filtered taps centered at half-texel offsets across the 3x3 light-map neighborhood
		// smooth the dither grain with less than half the texture fetches of a 9-tap full-res box filter.
		const texel = vec2( 0.65 / lightScale ).div( screenSize )
		const read = light.drawn.sample( screenUV.add( vec2( texel.x.negate(), texel.y.negate() ) ) )
			.add( light.drawn.sample( screenUV.add( vec2( texel.x, texel.y.negate() ) ) ) )
			.add( light.drawn.sample( screenUV.add( vec2( texel.x.negate(), texel.y ) ) ) )
			.add( light.drawn.sample( screenUV.add( texel ) ) )
			.mul( 0.25 ).toVar()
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
