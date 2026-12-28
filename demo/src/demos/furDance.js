/**
 * Fur Dance — a tall, slender creature of long hair, with no face, dancing in a round studio of
 * bright colours. Every hair is a curve of MeshLineCompute, rooted on a skeleton that dances
 * street dances motion captured from real dancers (AIST++), one after another, each in its own
 * colours. Click for a gust of wind. Clip films it like a music video; Sound listens to the
 * microphone, or to a song dropped on the page: every hit of the music shivers the fur, the
 * strong ones cut the camera and send a ring of light across the floor. The panel paints the
 * coat's gradient, hides the body under the fur, and sets the light (ambient occlusion,
 * bounced light and soft shadows), the lens (motion blur, vignette) and how the edges are
 * smoothed (MSAA, TAA or TAAU, A).
 * Demonstrates: MeshLineCompute on a moving body. homes() plants the strands in the rest pose;
 * each frame one compute pass moves that rest pose with the bones by writing the line's
 * baseBuffer, so pinRoots() keeps every root on the skin as it dances and forceFn() swings
 * the rest. collideFn() lays the hair on the floor.
 * The dancer and its fur are made in utils/furDancer.js, its dances played in
 * utils/furDanceMoves.js, its colours in utils/furDanceLooks.js, the studio's wall and how it
 * passes from one dance's layout to the next (T) in utils/furDanceStudio.js, its occlusion,
 * bounced light, motion blur, vignette and anti-aliasing in utils/furDancePipeline.js. The
 * music's hits are felt in utils/beatListener.js and shown by utils/beatDebug.js.
 */
import { MeshLine, MeshLineCompute, storagePositions } from 'makio-meshline'
import { abs, cameraViewMatrix, clamp, cos, dot, exp, float, floor, Fn, fwidth, HALF_PI, If, instanceIndex, inverseSqrt, length, Loop, max, min, mix, positionWorld, select, sin, smoothstep, storage, uint, uniform, uv, varyingProperty, vec2, vec3, vec4 } from 'three/tsl'
import { CircleGeometry, DirectionalLight, Group, Matrix4, Mesh, MeshBasicNodeMaterial, ShadowNodeMaterial, StorageBufferAttribute, Vector2, Vector3, VSMShadowMap } from 'three/webgpu'
import { markRaw, reactive } from 'vue'

import FurDanceUI from '@/components/FurDance.vue'
import { stage } from '@/makio/core/stage'
import stage3d from '@/makio/three/stage3d'
import { isMobile } from '@/makio/utils/detect'
import { onClick } from '@/makio/utils/input/mouse'
import { random } from '@/makio/utils/random'
import { createBeatDebug } from '@/utils/beatDebug'
import { BeatListener } from '@/utils/beatListener'
import { createClipCamera } from '@/utils/clipCamera'
import { createDemoControls, onShortcut } from '@/utils/demoControls'
import { WebGPURequiredError } from '@/utils/demoFailure'
import { createDemoHint } from '@/utils/demoHint'
import { coatColor, fadeToPalette, paletteOf, paletteUniforms } from '@/utils/furDanceLooks'
import { loadMove, MOVES } from '@/utils/furDanceMoves'
import { AA_MODES, createFurDancePipeline, STAND_IN_LAYER } from '@/utils/furDancePipeline'
import { createDancer, plantFur } from '@/utils/furDancer'
import { StudioWall, WALL_TRANSITIONS } from '@/utils/furDanceStudio'
import { createMirrorFloor } from '@/utils/mirrorFloor'
import { useOpaqueShadowPass } from '@/utils/opaqueShadowNode'

const VIEW_ONLY = 1 // smooth Catmull-Rom coat, drawn only in the main view
const MIRROR_ONLY = 2 // simulated guide strands, drawn in the mirror
const COAT_POINTS = 13 // 12 smooth Catmull-Rom segments per strand
const LINE_WIDTH = 0.028

const POINTS = 8 // per strand
const HAIR = 0.31 // the length of a long hair
const FLOOR = 0.005
const STUDIO = 22 // the radius of the studio's wall
const RING_REACH = 7.5 // how far a beat's ring of light runs
const RING_TIME = 0.5 // seconds a ring takes to run out, when a hit of the music sends it
const KEY = new Vector3( -0.55, 0.75, 0.6 ).normalize()
const RIM = new Vector3( 0.55, 0.3, -0.78 ).normalize()
const FOV = 30
// `?aa=taa` or `?aa=taau` opens the demo with that anti-aliasing.
const AA = new URLSearchParams( globalThis.location?.search ).get( 'aa' )

const SOUND_DEFAULTS = {
	volumeGain: 1,
	bassGain: 1,
	kickSens: 0.9,
	hardSens: 1.4,
	kickHold: 0.16,
	kickTime: 0.4,
	furPuff: 0,
	furKick: 0,
	coatGlow: 0.6,
	ringAmount: 0.5,
	ringTime: RING_TIME,
	bloomSurge: 0.55,
	gammaRange: 0.35,
	contrastRange: 0.15,
	exposureRange: 0,
	camPunch: 0.25,
	camHold: 1,
}
const LISTENER_KEYS = new Set( ['volumeGain', 'bassGain', 'kickSens', 'hardSens', 'kickHold', 'kickTime'] )

// Pure fur creature: every hair tapers cleanly from a point at the skin so no root shell fills
// in for a body, and hands/feet strands stay long, flowing, and fine.
const furWidth = fur => ( width, progress ) => width.mul( progress.oneMinus().pow( 0.7 ) )
	.mul( smoothstep( 0, 0.4, progress ) )
	.mul( float( 1 ).sub( fur.marks.element( instanceIndex.toUint() ).y.mul( 2.2 ) ) )

// Across its width a strand is round, and made of a few finer hairs.
const furGrain = ( color, lineUv, progress, side ) => vec4( color.rgb.mul( side.mul( side ).mul( -0.34 ).add( side.mul( 13 ).cos().mul( 0.07 ) ).add( 1.11 ) ), color.a )

// Three rows per bone or collider, applied to a point (w = 1) or a direction (w = 0).
const applyRows = ( rows, first, at ) => vec3( dot( rows.element( first ), at ), dot( rows.element( first.add( uint( 1 ) ) ), at ), dot( rows.element( first.add( uint( 2 ) ) ), at ) )
const safeNormalize = v => v.div( max( length( v ), 0.0001 ) )

// Evaluates a cubic Catmull-Rom curve through a strand's simulated points.
const sampleSpline = ( points, first, progress ) => {
	const s = clamp( progress, 0, 1 ).mul( POINTS - 1 ).toVar()
	const i1 = min( floor( s ).toUint(), uint( POINTS - 2 ) ).toVar()
	const t = s.sub( i1.toFloat() ).clamp( 0, 1 ).toVar()
	const i2 = i1.add( uint( 1 ) ).toVar()
	const p1 = points.element( first.add( i1 ) ).toVar()
	const p2 = points.element( first.add( i2 ) ).toVar()
	const prevIdx = max( i1, uint( 1 ) ).sub( uint( 1 ) )
	const nextIdx = min( i2.add( uint( 1 ) ), uint( POINTS - 1 ) )
	const p0 = select( i1.equal( uint( 0 ) ), p1.mul( 2 ).sub( p2 ), points.element( first.add( prevIdx ) ) ).toVar()
	const p3 = select( i2.equal( uint( POINTS - 1 ) ), p2.mul( 2 ).sub( p1 ), points.element( first.add( nextIdx ) ) ).toVar()
	const t2 = t.mul( t ).toVar()
	const a = p1.mul( 2 )
	const b = p2.sub( p0 )
	const c = p0.mul( 2 ).sub( p1.mul( 5 ) ).add( p2.mul( 4 ) ).sub( p3 )
	const d = p1.mul( 3 ).sub( p0 ).sub( p2.mul( 3 ) ).add( p3 )
	return a.add( b.mul( t ) ).add( c.mul( t2 ) ).add( d.mul( t2.mul( t ) ) ).mul( 0.5 )
}

/**
 * The skin pass: one thread per point moves its rest position with the bone under it and
 * writes it as the line's home, so the roots ride the dance.
 */
const skinPass = ( fur, trackBefore ) => Fn( () => {
	const rest = fur.rests.element( instanceIndex )
	const moved = applyRows( fur.bones, rest.w.toUint().mul( uint( 3 ) ), vec4( rest.xyz, 1 ) )
	const progress = instanceIndex.toUint().mod( uint( POINTS ) ).toFloat().div( POINTS - 1 )
	fur.bases.element( instanceIndex ).assign( vec4( moved, progress ) )
	if ( trackBefore ) fur.beforeWrite.element( instanceIndex ).assign( fur.points().element( instanceIndex ) )
} )().compute( fur.count * POINTS )

/**
 * How far a point is inside one volume of the body, as the move that takes it back out: each
 * volume is a unit sphere in its own space, and its six rows go there and back.
 */
const pushOut = ( colliders, volume, position ) => {
	const first = volume.mul( uint( 6 ) ).toVar()
	const inside = applyRows( colliders, first, vec4( position, 1 ) ).toVar()
	const reachSq = dot( inside, inside ).toVar()
	const push = vec3( 0 ).toVar()
	If( reachSq.lessThan( 1.0404 ), () => {
		const invReach = inverseSqrt( reachSq.max( 1e-8 ) )
		const surface = applyRows( colliders, first.add( uint( 3 ) ), vec4( inside.mul( float( 1.02 ).mul( invReach ) ), 1 ) )
		push.assign( surface.sub( position ) )
	} )
	return push
}

/**
 * What moves a point of a strand. MeshLineCompute keeps each strand's length and plants its
 * root on the moving skin; this pulls the hair to its rest pose, stiff at the foot and loose
 * at the tip, lets it hang, blows on it, and keeps it out of the body.
 */
const furForce = ( sim, fur, core, look ) => Fn( ( [, position, velocity, home, progress, seed] ) => {
	const out = vec3( 0 ).toVar()
	If( progress.greaterThan( 0 ), () => {
		const strand = instanceIndex.toUint().div( uint( POINTS ) )
		const tie = fur.ties.element( strand ).toVar()
		const free = progress.mul( progress.mul( 0.7 ).add( 0.3 ) ).toVar()
		// Stiff at the foot and soft beyond; long head locks loosen further to whip behind spins.
		const longFactor = clamp( tie.y.div( HAIR ), 0.5, 2.8 )
		const tipSpring = float( 28 ).div( longFactor )
		const loosen = float( 1 ).sub( sim.hardKick.mul( 0.52 ).add( sim.kick.mul( 0.2 ) ).clamp( 0, 0.62 ) )
		const spring = home.sub( position ).mul( progress.oneMinus().pow( 3 ).mul( 600 ).add( tipSpring ).mul( mix( float( 1 ), loosen, smoothstep( 0.08, 0.5, progress ) ) ) )
		const weight = vec3( 0, -12, 0 ).mul( free )
		// A draft, and the gust of a click or a strong beat, in waves across the body.
		const wave = sin( position.y.mul( 2.3 ).add( position.x.mul( 1.3 ) ).sub( sim.time.mul( 3.1 ) ).add( seed.x.mul( 2.5 ) ) ).mul( 0.5 ).add( 0.5 )
		const wind = sim.wind.mul( wave.mul( 0.8 ).add( 0.2 ) ).mul( free )
		// Continuous volume puff plus alternating tangential swirl on kicks and radial blast on hard kicks.
		const beatForce = vec3( 0 ).toVar()
		If( sim.volume.greaterThan( 0 ).or( sim.kick.greaterThan( 0 ) ).or( sim.hardKick.greaterThan( 0 ) ), () => {
			const radial = safeNormalize( vec3( position.x.sub( look.center.x ), float( 0.28 ), position.z.sub( look.center.y ) ) ).toVar()
			const swirlDir = vec3( radial.z.negate(), float( 0.22 ), radial.x ).mul( sim.swirl )
			const puff = radial.mul( sim.volume.mul( 13 ) )
			const kickWhip = radial.mul( 16 ).add( swirlDir.mul( 22 ) ).mul( sim.kick )
			const blast = radial.mul( 52 ).add( swirlDir.mul( 34 ) ).add( vec3( 0, 24, 0 ) ).mul( sim.hardKick )
			beatForce.assign( puff.add( kickWhip ).add( blast ).mul( free ) )
		} )
		// A root-to-tip beat shiver ripples out along each strand on drum hits.
		const shiver = vec3( 0 ).toVar()
		If( sim.shiver.greaterThan( 0 ), () => {
			const angle = seed.x.mul( 6.283185 )
			const rippleDir = vec3( cos( angle ), seed.y.sub( 0.5 ).mul( 0.6 ), sin( angle ) )
			shiver.assign( rippleDir.mul( sin( progress.mul( 7 ).sub( sim.time.mul( 18 ) ).add( seed.y.mul( 6.283185 ) ) ).mul( sim.shiver ).mul( 14 ).mul( free ) ) )
		} )
		// Smooth aerodynamic velocity drag so fast whips billow fluidly without stiff tip jitter.
		const speed = length( velocity ).min( 8 )
		const drag = velocity.mul( float( 1.2 ).add( speed.mul( 0.85 ) ).mul( free ).negate() )
		// Own ellipsoid plus non-self torso volumes, skipping torso colliders outside torso height.
		const ownVol = tie.x.toUint().toVar()
		const push = pushOut( fur.colliders, ownVol, position ).toVar()
		If( position.y.greaterThan( 0.45 ).and( position.y.lessThan( 2.05 ) ), () => {
			for ( const volume of core ) {
				If( ownVol.notEqual( uint( volume ) ), () => {
					push.addAssign( pushOut( fur.colliders, uint( volume ), position ) )
				} )
			}
		} )
		out.assign( spring.add( weight ).add( wind ).add( beatForce ).add( shiver ).add( drag ).add( push.mul( 1600 ) ) )
	} )
	return out
} )

// A hair that reaches the floor lies on it.
const onFloor = Fn( ( [position] ) => vec3( position.x, position.y.max( FLOOR ), position.z ) )

/**
 * Soft shadows of the body on its own fur: how much of the key light reaches each strand's root
 * and its tip past the other volumes. In its own space each volume is a unit sphere, which a
 * point sees as a disc in the sky; the light is a disc `look.softness` wide, and the shadow is
 * how much of it the volume hides. The farther the volume, the softer and paler its shadow.
 */
const shadePass = ( fur, look, volumes ) => Fn( () => {
	const strand = instanceIndex
	const own = fur.ties.element( strand ).x.toUint().toVar()
	const points = fur.points()
	const first = strand.mul( uint( POINTS ) ).toVar()
	const root = vec4( points.element( first ), 1 ).toVar()
	const tip = vec4( points.element( first.add( uint( POINTS - 1 ) ) ), 1 ).toVar()
	const keyDir = vec4( look.key, 0 ).toVar()
	const seenRoot = float( 1 ).toVar()
	const seenTip = float( 1 ).toVar()

	Loop( { start: uint( 0 ), end: uint( volumes ), type: 'uint', condition: '<' }, ( { i } ) => {
		If( i.notEqual( own ), () => {
			const rows = i.mul( uint( 6 ) ).toVar()
			const r0 = fur.colliders.element( rows ).toVar()
			const r1 = fur.colliders.element( rows.add( uint( 1 ) ) ).toVar()
			const r2 = fur.colliders.element( rows.add( uint( 2 ) ) ).toVar()
			const rawToward = vec3( dot( r0, keyDir ), dot( r1, keyDir ), dot( r2, keyDir ) ).toVar()
			const toward = rawToward.mul( inverseSqrt( dot( rawToward, rawToward ).max( 1e-8 ) ) ).toVar()

			const occlude = ( pos, seen ) => {
				const from = vec3( dot( r0, pos ), dot( r1, pos ), dot( r2, pos ) ).toVar()
				const farSq = dot( from, from ).toVar()
				const along = dot( from, toward ).negate().toVar()
				// Not buried in the volume, nor behind it.
				If( farSq.greaterThan( 1 ).and( along.greaterThan( 0 ) ), () => {
					const invFar = inverseSqrt( farSq ).toVar()
					const perp = farSq.sub( along.mul( along ) ).max( 0 ).sqrt().toVar()
					// Abramowitz & Stegun degree-3 asin(invFar) for invFar in (0, 1).
					const size = HALF_PI.sub(
						float( 1 ).sub( invFar ).sqrt().mul(
							float( 1.5707288 ).add( invFar.mul( float( -0.2121144 ).add( invFar.mul( float( 0.0742610 ).sub( invFar.mul( 0.0187293 ) ) ) ) ) )
						)
					).toVar()
					// 1st-quadrant Remez cubic atan(perp, along) for perp >= 0, along > 0.
					const a = min( perp, along ).toVar()
					const b = max( perp, along ).toVar()
					const z = a.div( b ).toVar()
					const r = z.mul( float( 0.97239411 ).sub( z.mul( z ).mul( 0.19194795 ) ) ).toVar()
					const apart = select( perp.greaterThan( along ), HALF_PI.sub( r ), r )
					const ratio = size.div( look.softness ).toVar()
					const cover = ratio.mul( ratio ).min( 1 )
					seen.mulAssign( float( 1 ).sub( cover.mul( float( 1 ).sub( smoothstep( abs( size.sub( look.softness ) ), size.add( look.softness ), apart ) ) ) ) )
				} )
			}

			occlude( root, seenRoot )
			occlude( tip, seenTip )
		} )
	} )

	fur.shading.element( strand ).assign( vec2( seenRoot, seenTip ) )
} )().compute( fur.count )

// What the plain drawing of utils/furDancePipeline.js reads at each point of a strand: the way
// the coat faces there in view space, camera-free screen motion for blur, and NDC velocity for denoise.
const furFacing = varyingProperty( 'vec3', 'vFurFacing' )
const furMotion = varyingProperty( 'vec2', 'vFurMotion' )
const furVelocity = varyingProperty( 'vec2', 'vFurVelocity' )

/**
 * Stand-in pass only writes view normals, blur motion, and NDC velocity — never color —
 * so it skips coat gradient, shade reads, and lighting math.
 */
const standInColorFn = ( look, fur, { motion = false } = {} ) => Fn( ( [, progress] ) => {
	const strand = instanceIndex.toUint()
	const root = fur.roots.element( strand )
	const normal = applyRows( fur.bones, root.w.toUint().mul( uint( 3 ) ), vec4( root.xyz, 0 ) ).toVar()
	const first = strand.mul( uint( POINTS ) )
	const index = progress.mul( POINTS - 1 ).add( 0.5 ).toUint()
	const points = fur.points()
	const here = points.element( first.add( index ) )
	const ahead = points.element( first.add( min( index.add( uint( 1 ) ), uint( POINTS - 1 ) ) ) )
	const behind = points.element( first.add( max( index, uint( 1 ) ).sub( uint( 1 ) ) ) )
	const tangent = safeNormalize( ahead.sub( behind ) ).toVar()
	// The coat as a surface: it faces away from the body under the strand's root, and across
	// the hair, so a lock that hangs from the head faces outward and not up.
	const away = safeNormalize( here.sub( points.element( first ).sub( normal.mul( 0.2 ) ) ) ).toVar()
	const facing = safeNormalize( away.sub( tangent.mul( dot( away, tangent ).mul( 0.85 ) ) ) )
	furFacing.assign( cameraViewMatrix.mul( vec4( facing, 0 ) ).xyz )
	// Where the point was a frame ago: camera-free motion for blur, and camera-included NDC velocity
	// for denoise, both measured without TAAU's jitter, which only the render adds to the camera.
	const beforePos = vec4( fur.before.element( first.add( index ) ), 1 ).toVar()
	const toClip = look.viewProj
	const now = toClip.mul( vec4( here, 1 ) ).toVar()
	const nowNDC = now.xy.div( now.w ).toVar()
	if ( motion ) {
		const then = toClip.mul( beforePos ).toVar()
		furMotion.assign( nowNDC.sub( then.xy.div( then.w ) ).mul( vec2( 0.5, -0.5 ) ) )
	}
	const prevWorld = mix( vec4( here, 1 ), beforePos, look.moving )
	const prevClip = look.prevViewProj.mul( prevWorld ).toVar()
	furVelocity.assign( nowNDC.sub( prevClip.xy.div( prevClip.w ) ) )
	return vec4( 0, 0, 0, 1 )
} )

/**
 * Fur lit per point of each strand: the skin's normal under the hair turned with its bone,
 * the strand's own direction for a sheen along it, dark roots, and a rim of light. Its colour
 * runs along the coat's gradient, from the root to the tip, by where the strand sits in it.
 */
const furColor = ( look, fur ) => Fn( ( [, progress] ) => {
	const strand = instanceIndex.toUint()
	const root = fur.roots.element( strand )
	const mark = fur.marks.element( strand )
	const normal = applyRows( fur.bones, root.w.toUint().mul( uint( 3 ) ), vec4( root.xyz, 0 ) ).toVar()
	const first = strand.mul( uint( POINTS ) )
	const index = progress.mul( POINTS - 1 ).add( 0.5 ).toUint()
	const points = fur.points()
	const here = points.element( first.add( index ) )
	const ahead = points.element( first.add( min( index.add( uint( 1 ) ), uint( POINTS - 1 ) ) ) )
	const behind = points.element( first.add( max( index, uint( 1 ) ).sub( uint( 1 ) ) ) )
	const tangent = safeNormalize( ahead.sub( behind ) ).toVar()
	const view = safeNormalize( look.view.sub( here ) ).toVar()

	// The key light, less where the body's other volumes hide it (see shadePass).
	const shade = fur.shade.element( strand )
	const sun = mix( float( 1 ), mix( shade.x, shade.y, progress ), look.shadows )
	const tone = smoothstep( 0.22, 0.92, dot( normal, look.key ).mul( 0.5 ).add( 0.5 ) ).mul( sun ).toVar()
	const along = dot( tangent, look.key )
	const across = along.mul( along ).oneMinus().max( 0 ).sqrt()
	const glance = dot( tangent, look.key.add( view ).normalize() )
	const sheen = glance.mul( glance ).oneMinus().max( 0 ).pow( 40 ).mul( tone )
	const depth = smoothstep( 0, 0.75, progress ).toVar()
	const shelter = mix( 0.55, 1, smoothstep( -0.9, 0.25, normal.y ) )

	const base = coatColor( look, mark.x, mark.z, progress ).toVar()
	const light = tone.mul( across.mul( 0.35 ).add( 0.65 ) ).mul( 0.9 ).add( 0.24 )
	const lit = base.mul( light ).mul( mix( 0.62, 1, depth ) ).mul( shelter )
	// Hair glows in its own colour at the edges the rim light reaches.
	const rim = float( 1 ).sub( dot( normal, view ).clamp( 0, 1 ) ).pow( 3 ).mul( smoothstep( -0.1, 0.7, dot( normal, look.rim ) ) ).mul( depth )
	const surge = float( 1 ).add( look.loud.mul( 0.18 ) ).add( look.pulse.mul( 0.22 ) ).add( look.hard.mul( 0.45 ) )
	const glow = base.mul( 1.6 ).add( look.rimColor.mul( 0.08 ) ).mul( surge )
	return vec4( lit.add( look.keyColor.mul( sheen.mul( 0.14 ) ) ).add( glow.mul( rim.mul( 0.4 ) ) ), 1 )
} )

// Interpolated tangent and view-to-point vector (+ diffuse tone in w) for the smooth coat.
const vCoatTangent = varyingProperty( 'vec3', 'vCoatTangent' )
const vCoatView = varyingProperty( 'vec4', 'vCoatView' )
// The coat's NDC velocity, which TAAU brings the last frames back by.
const vCoatVelocity = varyingProperty( 'vec2', 'vCoatVelocity' )

/** Expands simulated strands into smooth Catmull-Rom curves once per frame, keeping the last frame's. */
const coatPass = ( fur, trackBefore ) => Fn( () => {
	const idx = instanceIndex.toUint()
	const pointIdx = idx.mod( uint( COAT_POINTS ) )
	const strand = idx.div( uint( COAT_POINTS ) )
	const progress = pointIdx.toFloat().div( COAT_POINTS - 1 )
	const center = sampleSpline( fur.points(), strand.mul( uint( POINTS ) ), progress )
	if ( trackBefore ) fur.coatBeforeWrite.element( instanceIndex ).assign( fur.coatWrite.element( instanceIndex ) )
	fur.coatWrite.element( instanceIndex ).assign( vec3( center.x, center.y.max( FLOOR ), center.z ) )
} )().compute( fur.count * COAT_POINTS )

/** Sculpted lock taper from a point root (pure fur creature) with fine limbs. */
const coatWidth = fur => ( width, progress ) => width.mul( progress.oneMinus().pow( 0.72 ) )
	.mul( smoothstep( 0, 0.4, progress ) )
	.mul( float( 1 ).sub( fur.marks.element( instanceIndex.toUint() ).y.mul( 2.2 ) ) )

/** Vertex coat shading along the spline, feeding tangent and view direction to the fragment fiber pass. */
const coatColorFn = ( look, fur, { velocity: trackVelocity = false } = {} ) => Fn( ( [, progress] ) => {
	const strand = instanceIndex.toUint().toVar()
	const root = fur.roots.element( strand )
	const mark = fur.marks.element( strand )
	const normal = applyRows( fur.bones, root.w.toUint().mul( uint( 3 ) ), vec4( root.xyz, 0 ) ).toVar()
	const hairBase = strand.mul( uint( COAT_POINTS ) ).toVar()
	const pIdx = clamp( progress.mul( COAT_POINTS - 1 ).add( 0.5 ).toUint(), uint( 0 ), uint( COAT_POINTS - 1 ) ).toVar()
	const here = fur.coatPoints.element( hairBase.add( pIdx ) ).toVar()
	const ahead = fur.coatPoints.element( hairBase.add( min( pIdx.add( uint( 1 ) ), uint( COAT_POINTS - 1 ) ) ) )
	const behind = fur.coatPoints.element( hairBase.add( max( pIdx, uint( 1 ) ).sub( uint( 1 ) ) ) )
	const tangent = safeNormalize( ahead.sub( behind ) ).toVar()
	const viewVec = look.view.sub( here ).toVar()
	const view = safeNormalize( viewVec )

	const shade = fur.shade.element( strand )
	const sun = mix( float( 1 ), mix( shade.x, shade.y, progress ), look.shadows )
	const tone = smoothstep( 0.22, 0.92, dot( normal, look.key ).mul( 0.5 ).add( 0.5 ) ).mul( sun ).toVar()

	vCoatTangent.assign( tangent )
	vCoatView.assign( vec4( viewVec, tone ) )
	if ( trackVelocity ) {
		const now = look.viewProj.mul( vec4( here, 1 ) ).toVar()
		const then = look.prevViewProj.mul( vec4( mix( here, fur.coatBefore.element( hairBase.add( pIdx ) ), look.moving ), 1 ) ).toVar()
		vCoatVelocity.assign( now.xy.div( now.w ).sub( then.xy.div( then.w ) ) )
	}

	const depth = smoothstep( 0, 0.75, progress ).toVar()
	const shelter = mix( 0.55, 1, smoothstep( -0.9, 0.25, normal.y ) )
	const lockShade = mix( 0.82, 1.04, mark.w )
	const base = coatColor( look, mark.x, mark.z, progress ).mul( lockShade ).toVar()
	const along = dot( tangent, look.key )
	const across = along.mul( along ).oneMinus().max( 0 ).sqrt()
	const light = tone.mul( across.mul( 0.35 ).add( 0.65 ) ).mul( 0.9 ).add( 0.24 )
	const lit = base.mul( light ).mul( mix( 0.62, 1, depth ) ).mul( shelter )
	const rim = float( 1 ).sub( dot( normal, view ).clamp( 0, 1 ) ).pow( 3 ).mul( smoothstep( -0.1, 0.7, dot( normal, look.rim ) ) ).mul( depth )
	const surge = float( 1 ).add( look.loud.mul( 0.18 ) ).add( look.pulse.mul( 0.22 ) ).add( look.hard.mul( 0.45 ) )
	const glow = base.mul( 1.6 ).add( look.rimColor.mul( 0.08 ) ).mul( surge )
	return vec4( lit.add( glow.mul( rim.mul( 0.32 ) ) ), 1 )
} )

/** Fragment fiber pass: cylindrical lock ridges plus derivative-antialiased dual-lobe R/TRT specular sheen. */
const coatFiber = look => Fn( ( [color, , progress, side] ) => {
	const tangent = safeNormalize( vCoatTangent ).toVar()
	const view = safeNormalize( vCoatView.xyz ).toVar()
	const sunTone = vCoatView.w
	const halfDir = look.key.add( view ).toVar()
	const halfVec = safeNormalize( halfDir )

	// Fade high-frequency cylindrical ridges as strands approach sub-pixel screen width.
	const ridge = side.mul( 13 ).cos().mul( 0.07 ).mul( float( 1 ).sub( smoothstep( 0.2, 0.8, fwidth( side ) ) ) )
	const cyl = side.mul( side ).mul( -0.34 ).add( ridge ).add( 1.1 )

	// Kaplanyan-Tokuyoshi derivative specular AA: broaden sharp lobes over 2x2 quads with 1D energy preservation.
	const cosTH = dot( tangent, halfVec ).toVar()
	const fw = fwidth( cosTH ).toVar()
	const sigmaFilter2 = min( float( 0.08 ), fw.mul( fw ).mul( 0.16 ) ).toVar()
	const baseVar1 = float( 1 / 56 )
	const effVar1 = baseVar1.add( sigmaFilter2 ).toVar()
	const energy1 = inverseSqrt( float( 1 ).add( sigmaFilter2.mul( 56 ) ) )
	const baseVar2 = float( 1 / 16 )
	const effVar2 = baseVar2.add( sigmaFilter2 ).toVar()
	const energy2 = inverseSqrt( float( 1 ).add( sigmaFilter2.mul( 16 ) ) )

	const u1 = cosTH.sub( 0.12 ).toVar()
	const u2 = cosTH.add( 0.2 ).toVar()
	const lobeScale = sunTone.mul( smoothstep( 0.08, 0.38, progress ) ).toVar()
	// Gaussian match to (1 - u^2)^(0.5 / effVar): avoids two log2+clamp+pow chains per hair fragment.
	const primary = exp( u1.mul( u1 ).mul( -0.5 ).div( effVar1 ) ).mul( energy1 ).mul( lobeScale ).mul( 0.42 )
	const secondary = exp( u2.mul( u2 ).mul( -0.5 ).div( effVar2 ) ).mul( energy2 ).mul( lobeScale ).mul( 0.25 )

	const rimDot = max( float( 0 ), dot( view.negate(), look.rim ) ).toVar()
	const backRim = rimDot.mul( rimDot ).mul( rimDot ).mul( smoothstep( 0.2, 0.9, progress ) ).mul( 0.26 )

	const fiber = color.rgb.mul( cyl )
		.add( look.keyColor.mul( primary ) )
		.add( color.rgb.mul( 1.4 ).add( look.keyColor.mul( 0.12 ) ).mul( secondary ) )
		.add( color.rgb.mul( 1.4 ).add( look.rimColor.mul( 0.08 ) ).mul( backRim ) )
	return vec4( fiber, color.a )
} )

const createLook = palette => ( {
	key: uniform( KEY ),
	rim: uniform( RIM ),
	keyColor: uniform( new Vector3( 1, 0.95, 0.88 ) ),
	rimColor: uniform( new Vector3( 1, 1, 1 ) ),
	pulse: uniform( 0 ), // 1 on every beat
	hard: uniform( 0 ), // 1 on a strong kick
	ripple: uniform( 0 ), // from 0 on a hard hit to 1 on the next
	kickRipple: uniform( 1 ), // crisp inner ring on soft kicks
	loud: uniform( 0 ), // how loud the music is, 0 without
	ringGain: uniform( 1 ),
	center: uniform( new Vector2() ), // under the dancer
	view: uniform( new Vector3( 0, 2, 10 ) ),
	viewProj: uniform( new Matrix4() ), // the camera's projection × view, without TAAU's jitter
	prevViewProj: uniform( new Matrix4() ), // the same, a frame ago
	moving: uniform( 1 ), // 1 while dancing/settling, 0 on pause so denoiser tracks pure camera motion
	shadows: uniform( 1 ), // how much the body shades its own fur
	softness: uniform( 0.3 ), // how wide the key light is, in radians: the softer its shadows
	...paletteUniforms( palette ),
} )

// The colours of the coat the panel paints, and how they show there: sRGB hex.
const COAT = ['root', 'middle', 'tip', 'accent']
const hexOf = color => `#${color.getHexString()}`
const labelOf = id => MOVES.find( move => move.id === id )?.label ?? id

export default class FurDanceExample {
	uiComponent = markRaw( FurDanceUI )
	moves = MOVES
	soundDefaults = SOUND_DEFAULTS
	walls = WALL_TRANSITIONS
	antialiasModes = AA_MODES
	palette = paletteOf( MOVES[0].id ) // the colours the look fades to
	look = createLook( this.palette )
	loaded = new Map() // the dances downloaded so far
	params = reactive( {
		open: !isMobile,
		move: MOVES[0].id,
		loaded: [],
		colors: Object.fromEntries( COAT.map( slot => [slot, hexOf( this.palette[slot] )] ) ),
		wall: 'cycle', // how the wall passes to the next layout
		ao: true,
		gi: !isMobile,
		shadows: true,
		aoAmount: 1,
		giAmount: 1,
		softness: 0.4,
		canGI: true,
		bloom: !isMobile,
		bloomAmount: 0.65,
		vignette: true,
		vignetteAmount: 0.65,
		aa: AA_MODES.some( mode => mode.id === AA ) ? AA : 'msaa', // how the edges are smoothed
		length: 1, // scale for every hair
		faceLength: 1, // scale for the hair on the head and face
		blur: false,
		blurAmount: 0.6,
		speed: 1,
		sound: false,
		soundSource: '',
		soundOpen: true,
		soundScope: false,
		...SOUND_DEFAULTS,
	} )
	sim = {
		time: uniform( 0 ),
		wind: uniform( new Vector3() ),
		volume: uniform( 0 ),
		kick: uniform( 0 ),
		hardKick: uniform( 0 ),
		shiver: uniform( 0 ),
		swirl: uniform( 1 ),
	}
	gust = new Vector3()
	strands = isMobile ? 12000 : 32000
	length = 1
	faceLength = 1
	speed = 1
	paused = false
	settleFrames = 0
	clip = false
	orbitEnabled = true
	beats = 0 // beats danced since the start, for the camera's cuts
	ring = 1 // how far the ring of the last strong hit has run, 0 to 1
	kickRing = 1 // crisp inner ring on soft kicks
	kickSign = 1
	wasHeard = false
	shotFor = SOUND_DEFAULTS.camHold // seconds the camera's shot lasts at least, before a strong hit may cut it
	center = new Vector3()
	focus = new Vector3() // the dancer's middle, which the wall's transitions start behind
	currentViewProj = this.look.viewProj.value
	cameraCutPending = false
	_stepComputeNodes = []

	async init() {
		await stage3d.initRender( { background: 0x37b6e9, fov: FOV, near: 0.1, far: 80 } )
		if ( !stage3d.isWebGPU ) {
			throw new WebGPURequiredError( 'MeshLineCompute simulates the fur in WebGPU compute shaders, and this browser is running the WebGL2 fallback.' )
		}
		stage3d.camera.layers.enable( VIEW_ONLY )
		stage3d.own( () => stage3d.camera.layers.disable( VIEW_ONLY ) )
		// The first dance downloads while the stage is set, the others while it dances.
		const first = this.loadMove( MOVES[0].id )
		// The camera stays above the floor, a little below Clip's lowest shot, so pausing one never moves it.
		this.control = stage3d.orbit( this.fitRadius(), { target: [0, 1.5, 0], phi: 1.38, minRadius: 2.6, maxRadius: 16, minPhi: 0.6, maxPhi: 1.62, minHeight: 0.25, autoRotate: 0.00004 } )
		stage3d.scene.backgroundNode = this.look.wallA

		this.dancer = createDancer( { onEnd: this.onDanceEnd } )
		stage3d.add( this.createStudio() )
		this.createLight()
		stage3d.own( () => this.fur?.dispose() )
		this.createFur()
		this.pipeline = createFurDancePipeline( { floorRadius: STUDIO } )
		this.params.canGI = this.pipeline.canGI
		this.params.gi &&= this.pipeline.canGI
		this.setEffect( 'ao', this.params.ao )
		this.setSoftness( this.params.softness )

		this.camera = createClipCamera( stage3d.camera )
		this.updateViewProj( true )
		this.listener = stage3d.own( new BeatListener() )
		this.listener.onKick = this.onKick
		// What the listener feels, on screen while it listens (D hides it).
		this.debug = createBeatDebug( this.listener, { onVisibilityChange: on => { this.params.soundScope = on } } )
		this.debug.setColors( this.params.colors )
		this.resetSoundParams()

		this.controls = createDemoControls( [
			{ id: 'dance', label: MOVES[0].label, key: 'n', title: 'Next dance (N), or keys 1 to 9', onClick: this.nextMove },
			{ id: 'pause', label: 'Pause', key: 'p', pressed: false, title: 'Pause or resume the dance (P)', onClick: this.togglePause },
			'divider',
			{ id: 'clip', label: 'Clip', key: 'c', pressed: false, title: 'Film it like a music video (C)', onClick: this.toggleClip },
			{ id: 'sound', label: 'Sound', key: 'm', pressed: false, title: 'Dance to the microphone (M), or drop a song on the page', onClick: this.toggleSound },
		], { accent: this.accent(), label: 'Fur Dance' } )
		MOVES.forEach( ( { id }, index ) => onShortcut( String( index + 1 ), () => this.setMove( id ) ) )
		onShortcut( 'a', this.nextAntialias )
		onShortcut( 'b', () => this.setEffect( 'blur', !this.params.blur ) )
		onShortcut( 'd', () => this.debug.toggle() )
		onShortcut( 't', this.nextWall )
		// Under the controls, which take the top of the page.
		this.hint = createDemoHint( isMobile ? 'Tap for a gust of wind · Sound dances to what it hears' : 'Click for a gust of wind · drop a song to dance to it', {
			accent: this.accent(),
			attributes: { 'data-under-controls': '' },
		} )
		stage3d.listen( onClick, this.onClick )
		stage3d.listen( window, 'dragover', this.onDragOver )
		stage3d.listen( window, 'drop', this.onDrop )

		this.dancer.play( await first )
		for ( const { id } of MOVES.slice( 1 ) ) this.loadMove( id ).catch( () => {} )
	}

	async loadMove( id ) {
		const move = await loadMove( id )
		this.loaded.set( id, move )
		this.params.loaded.push( id )
		return move
	}

	/** The studio: its round wall, a glossy floor that mirrors the dancer, and the dancer's shadow. */
	createStudio() {
		const { look } = this
		const studio = new Group()
		// Dual concentric floor rings: a wide shockwave on strong hits and a snappy inner pulse on kicks.
		const around = length( positionWorld.xz.sub( look.center ) ).toVar()
		const reach = look.ripple.mul( RING_REACH ).add( 0.45 )
		const outerRing = smoothstep( 0.2, 0, abs( around.sub( reach ) ) ).add( smoothstep( 1.0, 0, abs( around.sub( reach ).add( 0.3 ) ) ).mul( 0.34 ) )
		const outerFade = outerRing.mul( look.ripple.oneMinus().pow( 1.45 ) )
		const innerReach = look.kickRipple.mul( 3.6 ).add( 0.35 )
		const innerRing = smoothstep( 0.14, 0, abs( around.sub( innerReach ) ) ).mul( look.kickRipple.oneMinus().pow( 1.35 ) )
		const ringStrength = outerFade.mul( look.loud.mul( 0.45 ).add( look.hard.mul( 0.45 ) ).add( 0.5 ) ).add( innerRing.mul( look.loud.mul( 0.4 ).add( 0.45 ) ) ).min( 1 )
		const paint = vec4( look.ring.mul( float( 1.35 ).add( look.hard.mul( 0.55 ) ) ).mul( look.ringGain.max( 1 ) ), ringStrength.mul( look.ringGain.clamp( 0, 1 ) ) )
		const floor = createMirrorFloor( { radius: STUDIO, color: look.floor, paint, edge: false, pool: 0.08, poolRadius: 7.2, fade: 16, blur: 4, strength: 0.55, dither: false, layers: [0, MIRROR_ONLY] } )

		// The dancer's own shadow, from the key light, in the coat's darkest tone.
		const shade = new ShadowNodeMaterial()
		shade.colorNode = look.dark.mul( 0.5 )
		shade.opacityNode = float( 0.42 )
		const shadow = this.shadow = new Mesh( new CircleGeometry( 7, 64 ), shade )
		shadow.rotation.x = -Math.PI / 2
		shadow.position.y = 0.003
		shadow.receiveShadow = true
		shadow.layers.set( VIEW_ONLY )

		// And a soft dark spot right under it, where no light reaches.
		const contact = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false } )
		contact.colorNode = look.dark.mul( 0.4 )
		contact.opacityNode = smoothstep( 1, 0.15, length( uv().sub( 0.5 ) ).mul( 2 ) ).pow( 1.6 ).mul( 0.3 )
		this.contact = new Mesh( new CircleGeometry( 1.3, 48 ), contact )
		this.contact.rotation.x = -Math.PI / 2
		this.contact.position.y = 0.005
		this.contact.renderOrder = 1
		this.contact.layers.set( VIEW_ONLY )

		this.wall = new StudioWall( look, STUDIO, this.params.move, this.palette )
		studio.add( this.wall.mesh, floor, shadow, this.contact )
		return studio
	}

	// The key light, which only casts the dancer's shadow: the fur and the studio light themselves.
	createLight() {
		const { renderer } = stage3d
		renderer.shadowMap.enabled = true
		renderer.shadowMap.type = VSMShadowMap
		const light = new DirectionalLight( 0xffffff, 1 )
		light.castShadow = true
		light.shadow.mapSize.set( isMobile ? 256 : 512, isMobile ? 256 : 512 )
		light.shadow.radius = 6
		light.shadow.blurSamples = isMobile ? 6 : 8
		light.shadow.bias = -0.0004
		Object.assign( light.shadow.camera, { left: -3.4, right: 3.4, top: 3.4, bottom: -3.4, near: 6, far: 20 } )
		// Drawn once a frame, on demand (see update): left to itself it is drawn again for every
		// view that shows the shadow, and the floor's reflection is a second one.
		light.shadow.autoUpdate = false
		useOpaqueShadowPass( light )
		// The shadow map holds the far strands only (see createFur), not the dense beauty coat.
		light.shadow.camera.layers.set( 0 )
		light.shadow.camera.layers.enable( STAND_IN_LAYER )
		this.light = light
		stage3d.add( light, light.target )
	}

	createFur() {
		const { dancer } = this
		const planted = plantFur( dancer, this.strands, POINTS, HAIR )
		const { count } = planted
		const buffers = {
			// The rest pose of every point, and its bone. A copy: setLength() scales it from the planted one.
			rests: new StorageBufferAttribute( planted.rests.slice(), 4 ),
			roots: new StorageBufferAttribute( planted.roots, 4 ), // the skin's normal at each root, and its bone
			ties: new StorageBufferAttribute( planted.ties, 4 ), // each strand's volume and length
			marks: new StorageBufferAttribute( planted.marks, 4 ), // where it sits in the coat, and how pale its tip
			bones: new StorageBufferAttribute( dancer.boneRows, 4 ), // how each bone moved, written each frame
			colliders: new StorageBufferAttribute( dancer.colliderRows, 4 ), // where each volume is, written each frame
			shade: new StorageBufferAttribute( new Float32Array( count * 2 ).fill( 1 ), 2 ), // the key light at each root and tip
			before: new StorageBufferAttribute( count * POINTS, 3 ), // where each point was a frame ago
			coat: new StorageBufferAttribute( count * COAT_POINTS, 3 ), // expanded smooth Catmull-Rom curves
			coatBefore: new StorageBufferAttribute( count * COAT_POINTS, 3 ), // where each point of the coat was a frame ago
		}
		let pointsNode = null
		const fur = {
			count,
			planted,
			buffers,
			rests: storage( buffers.rests, 'vec4', count * POINTS ).toReadOnly(),
			roots: storage( buffers.roots, 'vec4', count ).toReadOnly(),
			ties: storage( buffers.ties, 'vec4', count ).toReadOnly(),
			marks: storage( buffers.marks, 'vec4', count ).toReadOnly(),
			bones: storage( buffers.bones, 'vec4', dancer.boneRows.length / 4 ).toReadOnly(),
			colliders: storage( buffers.colliders, 'vec4', dancer.colliderRows.length / 4 ).toReadOnly(),
			shade: storage( buffers.shade, 'vec2', count ).toReadOnly(),
			shading: storage( buffers.shade, 'vec2', count ), // what the shade pass writes
			before: storage( buffers.before, 'vec3', count * POINTS ).toReadOnly(),
			beforeWrite: storage( buffers.before, 'vec3', count * POINTS ),
			coatPoints: storage( buffers.coat, 'vec3', count * COAT_POINTS ).toReadOnly(),
			coatWrite: storage( buffers.coat, 'vec3', count * COAT_POINTS ),
			coatBefore: storage( buffers.coatBefore, 'vec3', count * COAT_POINTS ).toReadOnly(),
			coatBeforeWrite: storage( buffers.coatBefore, 'vec3', count * COAT_POINTS ),
			points: () => ( pointsNode ??= storage( fur.line.positionBuffer, 'vec3', count * POINTS ).toReadOnly() ),
		}
		this.fur = fur
		const core = ['hips', 'belly', 'ribs', 'chest', 'yoke'].map( name => dancer.volumes.findIndex( volume => volume.name === name ) )

		fur.line = new MeshLineCompute( { pointsPerCurve: POINTS, bounds: 14, damping: 0.955, lineWidth: LINE_WIDTH } )
			.homes( planted.homes ) // the rest pose, which also sets how many strands there are
			.pinRoots() // each root stays on the skin, wherever the skin pass moved it
			.forceFn( furForce( this.sim, fur, core, this.look ) )
			.collideFn( onFloor )
			.widthFn( furWidth( fur ) )
			.colorFn( furColor( this.look, fur ) )
			.fragmentColorFn( furGrain )
			.needsUV( false )
			.autoResize()
			.build()
		// The guide strands themselves show in the mirror, where the reflection is sharp at the feet.
		fur.line.layers.set( MIRROR_ONLY )

		// The far strands: what reads the fur through a blur (the shadow map, and the plain drawing
		// the occlusion and the bounce work from) gets half of the guide strands, scaled twice as wide.
		// The same coat at half the vertices: they were planted in no order, so every second one covers the body.
		this.furMotionEnabled = this.params.blur
		this.coatVelocityEnabled = this.params.aa !== 'msaa'
		fur.far = new MeshLine()
			.instances( count >> 1 )
			.segments( POINTS - 1 )
			.gpuPositionNode( storagePositions( fur.line.positionBuffer, { pointsPerLine: POINTS, snap: true } ) )
			.lineWidth( LINE_WIDTH * 2 )
			.widthFn( furWidth( fur ) )
			.shadow( true ) // the fur casts its own shadow on the floor
			.colorFn( standInColorFn( this.look, fur, { motion: this.furMotionEnabled } ) )
			.needsUV( false )
			.autoResize()
			.build()
		fur.far.material.normalNode = furFacing
		fur.far.material.userData.ndcVelocity = furVelocity
		fur.far.material.userData.motion = furMotion
		fur.far.layers.set( STAND_IN_LAYER )

		// The smooth beauty coat: Catmull-Rom curves rendered only in the main view.
		fur.coat = new MeshLine()
			.instances( count )
			.segments( COAT_POINTS - 1 )
			.gpuPositionNode( storagePositions( buffers.coat, { pointsPerLine: COAT_POINTS, snap: true } ) )
			.lineWidth( LINE_WIDTH )
			.widthFn( coatWidth( fur ) )
			.colorFn( coatColorFn( this.look, fur, { velocity: this.coatVelocityEnabled } ) )
			.fragmentColorFn( coatFiber( this.look ) )
			.needsUV( false )
			.autoResize()
			.build()
		fur.coat.material.userData.ndcVelocity = vCoatVelocity
		fur.coat.layers.set( VIEW_ONLY )

		// One-shot sync for init, pause/unpause transitions, and settling; active frames record inside skinPass.
		fur.remember = Fn( () => {
			fur.beforeWrite.element( instanceIndex ).assign( fur.points().element( instanceIndex ) )
		} )().compute( count * POINTS )
		fur.rememberCoat = Fn( () => {
			fur.coatBeforeWrite.element( instanceIndex ).assign( fur.coatWrite.element( instanceIndex ) )
		} )().compute( count * COAT_POINTS )
		stage3d.renderer.compute( fur.remember )
		// The line's homes, which the skin pass rewrites each frame from the bones (and records before).
		fur.bases = storage( fur.line.baseBuffer, 'vec4', count * POINTS )
		fur.skinFast = skinPass( fur, false )
		fur.skinHistory = skinPass( fur, true )
		fur.coatPass = coatPass( fur, false )
		fur.coatHistory = coatPass( fur, true )
		stage3d.renderer.compute( fur.coatPass )
		fur.shadePass = shadePass( fur, this.look, dancer.volumes.length )
		fur.dispose = () => {
			fur.coat.dispose()
			fur.far.dispose()
			fur.line.dispose()
			fur.coatPass.dispose()
			fur.coatHistory.dispose()
			fur.skinFast.dispose()
			fur.skinHistory.dispose()
			fur.shadePass.dispose()
			fur.remember.dispose()
			fur.rememberCoat.dispose()
			for ( const buffer of Object.values( buffers ) ) stage3d.release( buffer )
		}
		stage3d.add( fur.line, fur.far, fur.coat )
	}

	/** Blends into a dance at once, on the same beat of the bar; the ones after it follow. */
	setMove = id => {
		const move = this.loaded.get( id )
		if ( !move || move === this.dancer.move ) return
		this.dancer.play( move )
		this.showMove( move )
		this.hint.hide()
		if ( this.paused ) {
			this.dancer.update( 0.001 )
			this.fur.buffers.bones.needsUpdate = true
			this.fur.buffers.colliders.needsUpdate = true
			this.settleFrames = 24
		}
	}

	/** Pauses or resumes the dance (and any dropped song) while keeping view, orbit and frozen motion blur live. */
	togglePause = () => {
		this.paused = !this.paused
		this.controls.setPressed( 'pause', this.paused )
		this.listener.setPaused( this.paused )
		this.syncCameraControl( this.clip && this.paused )
		if ( this.clip && !this.paused ) {
			this.cameraCutPending = true
			this.pipeline?.resetHistory?.()
		}
	}

	nextMove = () => this.setMove( this.nextOf( this.dancer.move ).id )

	// As a dance comes to its end, the next one takes over.
	onDanceEnd = move => {
		const next = this.nextOf( move )
		this.dancer.play( next )
		this.showMove( next )
	}

	// The next dance downloaded, in order, or the same one again.
	nextOf( move ) {
		const from = MOVES.findIndex( ( { id } ) => id === move.id )
		for ( let step = 1; step < MOVES.length; step++ ) {
			const next = this.loaded.get( MOVES[( from + step ) % MOVES.length].id )
			if ( next ) return next
		}
		return move
	}

	// Each dance brings its own colours.
	showMove( move ) {
		this.params.move = move.id
		this.controls.setLabel( 'dance', labelOf( move.id ) )
		this.usePalette( move.id )
	}

	// The colours fade to `id`'s palette, coat and floor, and the wall passes to its layout.
	usePalette( id ) {
		this.palette = paletteOf( id )
		for ( const slot of COAT ) this.params.colors[slot] = hexOf( this.palette[slot] )
		this.wall?.show( id, this.palette )
		this.tintControls()
	}

	/** How the wall passes to the next layout: one of `walls`. */
	setWall = id => {
		this.params.wall = id
		this.wall.style = id
	}

	/** The wall's next layout, in the same colours (T). */
	nextWall = () => this.wall.next( this.palette )

	/** Paints one colour of the coat, until the next dance brings its own. */
	setColor = ( slot, hex ) => {
		this.params.colors[slot] = hex
		this.palette[slot].set( hex )
		// The shadow and contact tint follow the root's colour, darker.
		if ( slot === 'root' ) this.palette.dark.set( hex ).multiplyScalar( 0.4 )
		if ( slot === 'middle' ) this.tintControls()
	}

	// The controls take the coat's middle colour.
	accent() {
		return hexOf( this.palette.middle )
	}

	tintControls() {
		this.controls?.setAccent( this.accent() )
		this.hint?.setAccent( this.accent() )
		this.debug?.setColors( this.params.colors )
	}

	/** Turns the occlusion (`ao`), the bounced light (`gi`), the `shadows`, the `bloom`, the `vignette` or the motion `blur` on or off. */
	setEffect = ( key, on ) => {
		this.params[key] = on
		if ( key === 'shadows' ) {
			this.look.shadows.value = on ? 1 : 0
			this.shadow.visible = on
			return
		}
		if ( on && this.fur ) {
			if ( key === 'blur' && !this.furMotionEnabled ) {
				this.furMotionEnabled = true
				stage3d.renderer.compute( this.fur.remember )
				this.fur.far.colorFn( standInColorFn( this.look, this.fur, { motion: true } ) ).build()
			} else if ( key === 'ao' || key === 'gi' ) {
				stage3d.renderer.compute( this.fur.remember )
			}
		}
		// The pipeline starts the occlusion's and the bounce's denoiser afresh when it turns them on.
		this.pipeline.set( { ...this.params, sound: this.listener?.source != null } )
		// The occlusion grounds the feet themselves; without it, a soft dark spot stays under the hips.
		this.contact.visible = !this.params.ao
	}

	/** How the picture's edges are smoothed: an id of `antialiasModes`. */
	setAntialias = id => {
		if ( !AA_MODES.some( mode => mode.id === id ) ) return
		this.params.aa = id
		if ( id !== 'msaa' && !this.coatVelocityEnabled && this.fur ) {
			this.coatVelocityEnabled = true
			stage3d.renderer.compute( this.fur.rememberCoat )
			this.fur.coat.colorFn( coatColorFn( this.look, this.fur, { velocity: true } ) ).build()
		}
		this.pipeline.set( { ...this.params, sound: this.listener?.source != null } )
	}

	/** The next way of smoothing the edges (A). */
	nextAntialias = () => {
		const index = AA_MODES.findIndex( mode => mode.id === this.params.aa )
		this.setAntialias( AA_MODES[( index + 1 ) % AA_MODES.length].id )
	}

	/** How strong the occlusion (`aoAmount`), the bounced light (`giAmount`), the `bloom` (`bloomAmount`) or the `vignette` (`vignetteAmount`) is, how soft the shadows (`softness`), or how long the blur (`blurAmount`). */
	setAmount = ( key, value ) => {
		this.params[key] = value
		if ( key === 'softness' ) this.setSoftness( value )
		else this.pipeline[key].value = value
	}

	// How wide the key light is: the softer the body's shadows on its fur and on the floor.
	setSoftness( value ) {
		this.look.softness.value = 0.08 + value * 0.5
		this.light.shadow.radius = 2 + value * 14
	}

	/** Keeps free orbit available whenever paused or outside Clip mode (adopting Clip's pose on pause). */
	syncCameraControl( fromClipPose = false ) {
		const shouldOrbit = !this.clip || this.paused
		const camera = stage3d.camera
		const { control } = this
		if ( shouldOrbit ) {
			if ( fromClipPose ) {
				const cx = this.center.x
				const cz = this.center.z
				const dx = camera.position.x - cx
				const dy = camera.position.y
				const dz = camera.position.z - cz
				const r = Math.min( control.maxRadius, Math.max( control.minRadius, Math.sqrt( dx * dx + dy * dy + dz * dz ) || this.fitRadius() ) )
				control.target.set( cx, 1.5, cz )
				control.cameraOffset.set( cx, 0, cz )
				control.panOffset.set( 0, 0, 0 )
				control.snapRadius( r )
				control.phi = Math.min( control.maxPhi, Math.max( control.minPhi, Math.acos( Math.min( 1, Math.max( -1, dy / r ) ) ) + control.extraPhi * control.extraPhiMax ) )
				control.theta = Math.atan2( dz, dx ) - control.extraTheta * control.extraThetaMax
				control._vx = 0
				control._vy = 0
				camera.up.set( 0, 1, 0 )
				camera.fov = FOV
				camera.updateProjectionMatrix()
				control.place()
				this.cameraCutPending = true
				this.pipeline?.resetHistory?.()
			} else if ( !this.clip ) {
				camera.up.set( 0, 1, 0 )
				camera.fov = FOV
				camera.updateProjectionMatrix()
			}
			control.autoRotate = this.paused ? 0 : 0.00004
			if ( !this.orbitEnabled ) {
				control.enable()
				this.orbitEnabled = true
			}
		} else if ( this.orbitEnabled ) {
			control.disable()
			this.orbitEnabled = false
		}
	}

	toggleClip = () => {
		this.clip = !this.clip
		this.controls.setPressed( 'clip', this.clip )
		if ( this.clip && !this.paused ) this.camera.cut( this.beats )
		this.syncCameraControl( false )
		this.cameraCutPending = true
		this.pipeline?.resetHistory?.()
	}

	activateSound() {
		this.controls.setPressed( 'sound', true )
		this.params.sound = true
		this.params.soundSource = this.listener.source
		this.params.soundOpen = true
		if ( window.innerWidth <= 720 ) this.params.open = false
		this.debug.show( true )
		this.hint.hide()
	}

	toggleSound = async () => {
		const { listener } = this
		if ( listener.source ) {
			listener.stop()
			this.controls.setPressed( 'sound', false )
			this.params.sound = false
			this.params.soundSource = ''
			this.debug.show( false )
			return
		}
		try {
			await listener.useMic()
			this.activateSound()
		} catch {
			this.hint.show( 'No microphone here: drop a song on the page instead' )
		}
	}

	/** Updates one audio-reactivity parameter and syncs live BeatListener / BeatDebug state. */
	setSoundParam = ( key, value ) => {
		this.params[key] = value
		if ( LISTENER_KEYS.has( key ) && this.listener ) {
			this.listener[key] = value
			this.listener.syncThresholds()
			this.debug?.redraw?.()
		}
		if ( key === 'camHold' ) this.shotFor = Math.min( this.shotFor, value * 1.4 )
	}

	/** Restores all sound-reactivity sliders to their factory defaults. */
	resetSoundParams = () => {
		for ( const [key, value] of Object.entries( SOUND_DEFAULTS ) ) this.setSoundParam( key, value )
	}

	/** Toggles the live BeatDebug canvas from the Sound panel header. */
	toggleSoundScope = () => {
		this.debug.toggle()
	}

	onDragOver = event => {
		if ( event.dataTransfer?.types.includes( 'Files' ) ) event.preventDefault()
	}

	// A song dropped on the page plays, and the dancer dances to it.
	onDrop = async event => {
		const file = [...event.dataTransfer?.files ?? []].find( item => item.type.startsWith( 'audio/' ) )
		if ( !file ) return
		event.preventDefault()
		await this.listener.useSong( file )
		this.activateSound()
	}

	// Every hit of the music whips and flares the fur and sends rings across the floor;
	// hard kicks trigger a full radial shockwave and (when Clip is active) may cut the shot.
	onKick = hard => {
		this.kickSign = -this.kickSign
		this.sim.swirl.value = this.kickSign
		this.kickRing = 0
		const fk = this.params.furKick
		if ( !hard ) {
			this.gust.x += this.kickSign * random( 14, 22 ) * fk
			this.gust.y = Math.max( this.gust.y, 7 * fk )
			this.gust.z += random( -16, 16 ) * fk
			return
		}
		this.gust.set( random( -1, 1 ), 0, random( -1, 1 ) ).normalize().multiplyScalar( 42 * fk )
		this.gust.y = 18 * fk
		this.ring = 0
		if ( this.clip && this.camera.age >= this.shotFor ) {
			this.camera.cut( this.beats )
			this.shotFor = this.params.camHold * random( 0.9, 1.4 )
			this.cameraCutPending = true
			this.pipeline?.resetHistory?.()
		}
	}

	/** Scales the playback speed of the dance from 25% to 200%. */
	setSpeed = value => {
		this.speed = value
		this.params.speed = value
		this.dancer.pace = value
	}

	// Longer or shorter fur, from the same roots: each rest curve stretches from its foot.
	// `faceLength` scales the head and face fur independently.
	setLength = value => {
		this.length = value
		this.params.length = value
		this.updateLengths()
	}

	/** Scales the hair on the head and face from 10% to 160%. */
	setFaceLength = value => {
		this.faceLength = value
		this.params.faceLength = value
		this.updateLengths()
	}

	updateLengths() {
		const { planted, buffers } = this.fur
		const { volumes } = this.dancer
		const rests = buffers.rests.array
		const ties = buffers.ties.array
		for ( let strand = 0; strand < planted.count; strand++ ) {
			const first = strand * POINTS * 4
			const volume = volumes[planted.ties[strand * 4]]
			const scale = this.length * ( volume.name === 'skull' ? this.faceLength : 1 )
			for ( let i = 1; i < POINTS; i++ ) {
				for ( let axis = 0; axis < 3; axis++ ) {
					const root = planted.rests[first + axis]
					rests[first + i * 4 + axis] = root + ( planted.rests[first + i * 4 + axis] - root ) * scale
				}
			}
			ties[strand * 4 + 1] = planted.ties[strand * 4 + 1] * scale
		}
		buffers.rests.needsUpdate = true
		buffers.ties.needsUpdate = true
		if ( this.paused ) this.settleFrames = 24
	}

	// A gust from where the camera is, across the ground.
	onClick = mouse => {
		if ( this.paused ) return
		if ( document.elementFromPoint( mouse.x, mouse.y )?.closest( 'a, button, input, aside, .BeatDebug' ) ) return
		stage3d.camera.getWorldDirection( this.gust )
		this.gust.y = 0
		this.gust.normalize().multiplyScalar( 34 )
		this.gust.y = 6
		this.hint.hide()
	}

	// Far enough to hold the whole dancer, however narrow the page, and inside the studio.
	fitRadius() {
		return Math.min( 16, Math.max( 11.5, 7.4 / ( stage.width / stage.height ) ) )
	}

	onResize = () => {
		this.control.snapRadius( this.fitRadius() )
	}

	updateViewProj( reset = false ) {
		const { camera } = stage3d
		camera.updateMatrixWorld()
		camera.matrixWorldInverse.copy( camera.matrixWorld ).invert()
		this.currentViewProj.multiplyMatrices( camera.projectionMatrix, camera.matrixWorldInverse )
		if ( reset ) {
			this.look.prevViewProj.value.copy( this.currentViewProj )
			this.pipeline?.resetHistory?.()
			this.cameraCutPending = false
		}
	}

	stepFur( delta, remember = false ) {
		const { fur } = this
		const skinNode = this.furMotionEnabled || this.params.ao || this.params.gi ? fur.skinHistory : fur.skinFast
		const coatNode = this.coatVelocityEnabled ? fur.coatHistory : fur.coatPass
		const stepNodes = fur.line._prepareStepNodes?.( stage3d.renderer, delta )
		if ( stepNodes ) {
			const nodes = this._stepComputeNodes
			nodes.length = 0
			nodes.push( skinNode )
			for ( let i = 0; i < stepNodes.length; i++ ) nodes.push( stepNodes[i] )
			nodes.push( coatNode )
			if ( this.params.shadows ) nodes.push( fur.shadePass )
			if ( remember ) nodes.push( fur.remember )
			stage3d.renderer.compute( nodes )
			return
		}
		stage3d.renderer.compute( skinNode )
		fur.line.step( stage3d.renderer, delta )
		if ( remember ) stage3d.renderer.compute( fur.remember )
		stage3d.renderer.compute( this.params.shadows ? [coatNode, fur.shadePass] : coatNode )
	}

	update = dt => {
		const delta = Math.max( dt * 0.001, 0.001 )
		const { dancer, fur, sim, look, listener } = this
		fadeToPalette( look, this.palette, 1 - Math.exp( -2.2 * delta ) )
		this.focus.set( dancer.hips.x, 1.4, dancer.hips.z )
		this.wall.update( delta, stage3d.camera.position, this.focus )

		look.view.value.copy( stage3d.camera.position )

		if ( !this.paused ) {
			// Music drives the fur physics, floor shockwaves and lighting; choreography plays at `this.speed`.
			listener.update( delta )
			this.debug.update( delta )
			const heard = listener.source !== null
			dancer.pace = this.speed
			dancer.update( delta )
			this.beats += delta * dancer.bpm / 60
			fur.buffers.bones.needsUpdate = true
			fur.buffers.colliders.needsUpdate = true

			const { hips, standing } = dancer
			this.center.set( hips.x, 0, hips.z )
			// The camera drifts after the dancer as it travels across the floor.
			const { control } = this
			const drift = 1 - Math.exp( -0.8 * delta )
			control.target.x += ( hips.x * 0.8 - control.target.x ) * drift
			control.target.z += ( hips.z * 0.8 - control.target.z ) * drift
			control.cameraOffset.x = control.target.x
			control.cameraOffset.z = control.target.z
			sim.time.value += delta

			const p = this.params
			const beatPulse = ( 0.5 + 0.5 * Math.cos( Math.PI * 2 * dancer.beat ) ) ** 6

			// Filming like a music video when Clip is active, with gentle beat lens breathing; Orbit stays steady.
			if ( this.clip ) {
				const punch = heard ? ( listener.kickHard * 0.8 + listener.kick * 0.25 ) * p.camPunch : beatPulse * 0.25
				this.camera.update( this.beats, this.center, punch, delta, heard )
			}

			// The pulse, shockwave and floor rings: on the music's hits, or on the dance's own beat.
			const outerDur = heard ? Math.max( 0.1, p.ringTime ) : RING_TIME
			const innerDur = heard ? Math.max( 0.06, p.ringTime * ( 0.32 / RING_TIME ) ) : 0.32
			this.ring = Math.min( 1, this.ring + delta / outerDur )
			this.kickRing = Math.min( 1, this.kickRing + delta / innerDur )
			look.pulse.value = heard ? listener.kick * p.coatGlow : beatPulse
			look.hard.value = heard ? listener.kickHard * p.coatGlow : 0
			look.ripple.value = heard ? this.ring : dancer.beat - Math.floor( dancer.beat )
			look.kickRipple.value = heard ? this.kickRing : 1
			look.loud.value = heard ? Math.min( 2.5, ( listener.volumeSmooth * 0.7 + listener.bass * 0.45 ) * p.coatGlow ) : 0
			look.ringGain.value = heard ? p.ringAmount : 1
			look.center.value.set( hips.x, hips.z )
			sim.shiver.value = heard ? listener.kick * p.furKick : beatPulse
			sim.volume.value = heard ? Math.min( 2.8, ( listener.volumeSmooth * 0.6 + listener.bass * 0.6 ) * p.furPuff ) : 0
			sim.kick.value = heard ? listener.kick * p.furKick : 0
			sim.hardKick.value = heard ? listener.kickHard * p.furKick : 0
			// A light draft from the left, and the gust of the last click or beat, dying down.
			this.gust.multiplyScalar( Math.exp( -2.2 * delta ) )
			sim.wind.value.set( 1.6, 0, 0.4 ).add( this.gust )

			this.stepFur( delta )

			this.light.shadow.needsUpdate = true
			// The light follows the dancer, so its shadow map holds it.
			this.light.target.position.copy( this.center ).setY( 1.4 )
			this.light.position.copy( this.light.target.position ).addScaledVector( KEY, 12 )
			// The dark spot stays under the hips, and shrinks as the dancer leaves the floor.
			this.contact.position.x = hips.x
			this.contact.position.z = hips.z
			this.contact.scale.setScalar( Math.max( 0.45, 1 - Math.max( 0, hips.y - standing ) * 0.35 ) )
		} else if ( this.settleFrames > 0 ) {
			this.settleFrames--
			this.stepFur( 1 / 60, this.settleFrames === 0 )
			this.light.shadow.needsUpdate = true
		}
		look.moving.value = !this.paused || this.settleFrames > 0 ? 1 : 0

		// Sync VJ color grading (gamma / contrast / brightness / bloom surge) with audio state.
		const heard = listener.source !== null
		const nextSource = listener.source ?? ''
		if ( this.params.sound !== heard ) this.params.sound = heard
		if ( this.params.soundSource !== nextSource ) this.params.soundSource = nextSource
		if ( heard !== this.wasHeard ) {
			this.wasHeard = heard
			if ( heard && window.innerWidth <= 720 ) this.params.open = false
			this.pipeline.set( { ...this.params, sound: heard } )
		}
		if ( heard ) {
			const p = this.params
			const energy = Math.min( 1.6, listener.volumeSmooth * 0.65 + listener.bass * 0.55 )
			this.pipeline.gamma.value = Math.max( 0.35, 1 + ( -0.12 + energy * 0.16 + listener.kick * 0.09 + listener.kickHard * 0.15 ) * p.gammaRange )
			this.pipeline.contrast.value = Math.max( 0.5, 1 + ( 0.04 + energy * 0.16 + listener.kick * 0.08 + listener.kickHard * 0.14 ) * p.contrastRange )
			this.pipeline.brightness.value = ( -0.025 + listener.volume * 0.032 + listener.kick * 0.015 + listener.kickHard * 0.028 ) * p.exposureRange
			this.pipeline.bloomBoost.value = ( energy * 0.22 + listener.kick * 0.22 + listener.kickHard * 0.45 ) * p.bloomSurge
		} else {
			const reset = 1 - Math.exp( -8 * delta )
			this.pipeline.gamma.value += ( 1 - this.pipeline.gamma.value ) * reset
			this.pipeline.contrast.value += ( 1 - this.pipeline.contrast.value ) * reset
			this.pipeline.brightness.value *= 1 - reset
			this.pipeline.bloomBoost.value *= 1 - reset
		}

		// Keep previous view-projection shifted by one frame so render() sees (N - 1) vs (N),
		// snapping both together whenever the camera cuts.
		const cut = this.cameraCutPending || ( this.clip && !this.paused && this.camera.age === 0 )
		if ( cut ) {
			this.updateViewProj( true )
		} else {
			this.look.prevViewProj.value.copy( this.currentViewProj )
			this.updateViewProj( false )
		}
		this.pipeline.update( delta )
	}
}
