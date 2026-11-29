/**
 * Willow — verlet ropes swaying in the wind.
 * Demonstrates: .instances( count ) + .segments( count ) + .gpuPositionNode( fn ), twice.
 * Each withe is a spline through the points a compute shader moves; each leaf is a short
 * line that reads the same points to find where it hangs. .widthFn() shapes the leaves
 * and .colorFn() lights them. The limbs are plain .lines() with a .widthCallback(), which
 * .normalFn() and .fragmentColorFn() shade as round, furrowed bark.
 * The tree is grown in utils/willowTree.js, the solver and the wind are in
 * utils/willowPhysics.js, the mouse in utils/willowPointer.js, the lake in utils/willowScenery.js,
 * the tree's shade in utils/willowShade.js, the rays of light in utils/willowPipeline.js.
 */
import { MeshLine } from 'makio-meshline'
import { asin, attribute, cameraViewMatrix, clamp, color, cos, cross, dot, float, floor, Fn, hash, instanceIndex, length, max, min, mix, mx_noise_float, mx_worley_noise_float, normalize, sin, smoothstep, sqrt, time, varying, varyingProperty, vec2, vec3, vec4 } from 'three/tsl'
import { MathUtils } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { createDemoControls } from '@/utils/demoControls'
import { createDemoHint } from '@/utils/demoHint'
import { createRopeSolver, createRopeStepper, createRopeUniforms, gustAt, POINTS_PER_ROPE, seedRopes, WIND } from '@/utils/willowPhysics'
import { createWillowPipeline } from '@/utils/willowPipeline'
import { coarsePointer, WindPointer } from '@/utils/willowPointer'
import { createLake, hazed, intoSun, SUN } from '@/utils/willowScenery'
import { castsShade, createShade } from '@/utils/willowShade'
import { growWillow, SPRIG_COUNT, WITHE_COUNT } from '@/utils/willowTree'

const LEAVES_PER_WITHE = 22
const LEAF_LENGTH = 0.44
const LEAF_WIDTH = 0.085
// Leaves start where the withe leaves its limb, in rope points.
const FIRST_LEAF = 0.05
// The foliage spreads this far from the trunk.
const CANOPY_RADIUS = 6.6

const hintText = () => coarsePointer.matches || window.innerWidth <= 600
	? 'Drag to orbit · tap for a gust'
	: 'Move to brush · drag to orbit · click for a gust'

//---------------------------------------------------------- WITHES

// Which of the physics points a progress along the rope falls between.
const ropeSegment = progress => {
	const lastPoint = float( POINTS_PER_ROPE - 1 )
	const p = progress.mul( lastPoint ).toVar()
	const pivot = clamp( floor( p ), 0, lastPoint.sub( 1 ) ).toVar()
	return { lastPoint, pivot, t: p.sub( pivot ).toVar(), rope: float( instanceIndex ) }
}

// Smooth Catmull-Rom spline through the physics points.
const ropePosition = pointAt => Fn( ( [progress] ) => {
	const { lastPoint, pivot, t, rope } = ropeSegment( progress )
	const p0 = pointAt( rope, max( pivot.sub( 1 ), 0 ) ).toVar()
	const p1 = pointAt( rope, pivot ).toVar()
	const p2 = pointAt( rope, min( pivot.add( 1 ), lastPoint ) ).toVar()
	const p3 = pointAt( rope, min( pivot.add( 2 ), lastPoint ) ).toVar()
	const t2 = t.mul( t ).toVar()
	const t3 = t2.mul( t ).toVar()
	return p1.mul( 2 )
		.add( p2.sub( p0 ).mul( t ) )
		.add( p0.mul( 2 ).sub( p1.mul( 5 ) ).add( p2.mul( 4 ) ).sub( p3 ).mul( t2 ) )
		.add( p1.mul( 3 ).sub( p0 ).sub( p2.mul( 3 ) ).add( p3 ).mul( t3 ) )
		.mul( 0.5 )
} )

// The light on a spot of the canopy. `sun` is direct light, on the side of the tree that faces
// the sun; `sky` is the soft light from above, which reaches the outside and the top but not
// the heart of the tree; `through` is sunlight shining through the leaves between us and the sun.
const canopyLight = spot => {
	const fromTrunk = length( spot.xz ).div( CANOPY_RADIUS )
	const sunward = spot.x.mul( SUN.x ).add( spot.z.mul( SUN.z ) ).div( CANOPY_RADIUS )
	const outside = smoothstep( 0.2, 1, fromTrunk ).mul( 0.65 ).add( smoothstep( 2.5, 8.5, spot.y ).mul( 0.35 ) ).toVar()
	return {
		sun: smoothstep( -0.3, 0.55, sunward ).mul( outside.mul( 0.7 ).add( 0.3 ) ),
		sky: outside,
		// A wide soft glow, and a blaze right in front of the sun.
		through: intoSun( spot, 7 ).mul( 0.3 ).add( intoSun( spot, 150 ).mul( 1.9 ) ).mul( outside.mul( 0.6 ).add( 0.4 ) ),
	}
}

// Deep green in the heart of the tree, cool green on the side away from the sun, warm bright
// green on the side that faces it, and a rim of gold where the sun shines through the leaves.
const foliage = ( spot, shade, warmth ) => {
	const { sun, sky, through } = canopyLight( spot )
	const shaded = mix( color( 0x0d1c0a ), color( 0x3f672d ), sky.mul( shade ) )
	const sunlit = mix( color( 0xa6c234 ), color( 0xf0e262 ), warmth )
	return mix( shaded, sunlit, sun.mul( shade.mul( 0.45 ).add( 0.55 ) ) ).add( color( 0xe6e052 ).mul( through.mul( shade ) ) )
}

const witheColor = pointAt => Fn( ( [, progress] ) => {
	const { pivot, rope } = ropeSegment( progress )
	const spot = pointAt( rope, pivot ).toVar()
	// A withe is bark where it leaves the limb and green toward its tip.
	const stem = mix( color( 0x261d0f ), foliage( spot, float( 0.75 ), float( 0.3 ) ), smoothstep( 0, 0.3, progress ) )
	return vec4( hazed( stem, spot ), 1 )
} )

//---------------------------------------------------------- LEAVES

// hash() reads its seed as an integer, so each random stream gets its own block of them.
const chance = stream => hash( float( instanceIndex ).add( stream * 1000000 ) )

// Where a leaf hangs on its withe, and which way it points: down the stem and a little outward,
// each one a turn of the golden angle past the last, fluttering when it gusts.
const leafFrame = ( pointAt, sim ) => {
	const index = float( instanceIndex )
	const rope = floor( index.div( LEAVES_PER_WITHE ) ).toVar()
	const slot = index.sub( rope.mul( LEAVES_PER_WITHE ) ).toVar()
	const along = slot.add( 0.5 ).add( chance( 1 ).sub( 0.5 ).mul( 0.7 ) ).div( LEAVES_PER_WITHE ).toVar()
	const at = along.mul( POINTS_PER_ROPE - 1 - FIRST_LEAF ).add( FIRST_LEAF ).toVar()
	const pivot = clamp( floor( at ), 0, POINTS_PER_ROPE - 2 ).toVar()
	const above = pointAt( rope, pivot ).toVar()
	const below = pointAt( rope, pivot.add( 1 ) ).toVar()
	const base = mix( above, below, at.sub( pivot ) ).toVar()
	const stem = normalize( below.sub( above ) ).toVar()

	const gust = gustAt( base, sim.time ).mul( sim.wind ).toVar()
	const flutter = sin( time.mul( chance( 2 ).mul( 4 ).add( 3 ) ).add( chance( 3 ).mul( 40 ) ) ).mul( gust.mul( 0.45 ).add( 0.08 ) ).toVar()
	const spin = slot.mul( 2.4 ).add( hash( rope.add( 7000000 ) ).mul( Math.PI * 2 ) ).add( flutter ).toVar()
	const sideways = normalize( cross( stem, vec3( 0.31, 0.12, 0.94 ) ) ).toVar()
	const outward = sideways.mul( cos( spin ) ).add( cross( stem, sideways ).mul( sin( spin ) ) )
	// The first leaves of a withe stand up and out over the limb it hangs from; the rest point down the stem.
	const hanging = smoothstep( 0, 0.22, along )
	const axis = normalize( stem.mul( mix( -0.5, 0.85, hanging ) ).add( outward.mul( mix( 0.9, 0.55, hanging ) ) ) )
	// Leaves shrink toward the tip of the withe.
	const size = chance( 4 ).mul( 0.5 ).add( 0.75 ).mul( mix( 1.05, 0.7, along ) )
	return { base, axis, size, along, flutter, rope }
}

const leafPosition = ( pointAt, sim ) => Fn( ( [progress] ) => {
	const { base, axis, size } = leafFrame( pointAt, sim )
	const reach = progress.mul( size ).mul( LEAF_LENGTH )
	// A willow leaf droops from its stalk.
	return base.add( axis.mul( reach ) ).sub( vec3( 0, progress.mul( reach ).mul( 0.3 ), 0 ) )
} )

// Pointed at both ends, and narrower as the leaf turns its edge to us in a gust.
const leafWidth = ( pointAt, sim ) => Fn( ( [width, progress] ) => {
	const { size, flutter } = leafFrame( pointAt, sim )
	const blade = max( sin( clamp( progress, 0, 1 ).mul( Math.PI ) ), 0 ).pow( 0.8 )
	return width.mul( blade ).mul( size ).mul( flutter.abs().mul( 1.4 ).oneMinus() ).mul( LEAF_WIDTH )
} )

// Deep olive inside the canopy, fresh green where the light reaches, gold where the sun shines through.
const leafColor = ( pointAt, sim ) => Fn( ( [, progress] ) => {
	const { base, along, rope } = leafFrame( pointAt, sim )
	// Each withe is a little lighter or darker than the next, and so is each leaf; tips are the yellowest.
	const shade = hash( rope.add( 9000000 ) ).mul( 0.45 ).add( 0.55 ).mul( chance( 5 ).mul( 0.35 ).add( 0.65 ) )
	const green = foliage( base, shade, along.mul( 0.6 ).add( chance( 6 ).mul( 0.4 ) ) )
	return vec4( hazed( green.mul( progress.mul( 0.4 ).add( 0.75 ) ), base ), 1 )
} )

//---------------------------------------------------------- SPRIGS

// A leaf that grows from a limb: up and out the way its sprig leans, bowing downwind in a gust.
const sprigFrame = sim => {
	const sprig = attribute( 'sprig', 'vec4' )
	const gust = gustAt( sprig.xyz, sim.time ).mul( sim.wind ).toVar()
	const flutter = sin( time.mul( chance( 2 ).mul( 4 ).add( 3 ) ).add( chance( 3 ).mul( 40 ) ) ).mul( gust.mul( 0.45 ).add( 0.08 ) ).toVar()
	const lean = sprig.w.add( flutter )
	const axis = normalize( vec3( cos( lean ), chance( 4 ).mul( 0.9 ).add( 0.25 ), sin( lean ) ).add( vec3( WIND ).mul( gust.mul( 0.5 ) ) ) )
	return { base: sprig.xyz, axis, size: chance( 5 ).mul( 0.5 ).add( 0.8 ), flutter }
}

const sprigPosition = sim => Fn( ( [progress] ) => {
	const { base, axis, size } = sprigFrame( sim )
	const reach = progress.mul( size ).mul( LEAF_LENGTH )
	return base.add( axis.mul( reach ) ).sub( vec3( 0, progress.mul( reach ).mul( 0.45 ), 0 ) )
} )

const sprigWidth = sim => Fn( ( [width, progress] ) => {
	const { size, flutter } = sprigFrame( sim )
	const blade = max( sin( clamp( progress, 0, 1 ).mul( Math.PI ) ), 0 ).pow( 0.8 )
	return width.mul( blade ).mul( size ).mul( flutter.abs().mul( 1.4 ).oneMinus() ).mul( LEAF_WIDTH )
} )

const sprigColor = sim => Fn( ( [, progress] ) => {
	const { base } = sprigFrame( sim )
	const green = foliage( base, chance( 6 ).mul( 0.45 ).add( 0.55 ), chance( 7 ).mul( 0.5 ) )
	return vec4( hazed( green.mul( progress.mul( 0.4 ).add( 0.75 ) ), base ), 1 )
} )

//---------------------------------------------------------- LIMBS

// Which way a limb's width runs on screen, kept for the fragment stage.
const limbAcross = varyingProperty( 'vec2', 'vLimbAcross' )

// MeshLine draws a limb as a flat stroke facing the camera. Knowing which way its width runs
// lets the fragment stage rebuild the round surface the stroke stands for.
const keepLimbFrame = Fn( ( [normal, direction] ) => {
	limbAcross.assign( vec2( direction.y.negate(), direction.x ) )
	return normal
} )

// Ridges of bark this wide, in world units, run along the limb in pieces this long.
const BARK_RIDGE = 0.085
const BARK_RUN = 0.55

// How deep the bark is furrowed at a spot: cracks between ridges that wander along the limb,
// merging and splitting, with a few breaks across them.
const furrowAt = grain => {
	const wander = mx_noise_float( grain.mul( vec2( 0.3, 0.55 ) ) ).mul( 1.5 ).add( mx_noise_float( grain.mul( vec2( 1.3, 1.1 ) ).add( 3.7 ) ).mul( 0.35 ) )
	const crack = smoothstep( 0.8, 0.98, sin( grain.x.add( wander ).mul( Math.PI ) ).abs() )
	// A finer set of cracks runs between the deep ones, and breaks cut across both.
	const hairline = smoothstep( 0.9, 1, sin( grain.x.mul( 2.3 ).add( wander.mul( 1.7 ) ).mul( Math.PI ) ).abs() ).mul( 0.45 )
	const split = smoothstep( 0.55, 0.8, mx_worley_noise_float( grain.mul( vec2( 0.45, 0.9 ) ) ) ).mul( 0.6 )
	return max( max( crack, hairline ), split )
}

// Old willow bark: grey-brown ridges, dark furrows, moss where the limb faces the sky, lit by
// the low sun from one side and by the sky from above.
const bark = Fn( ( [, , , side] ) => {
	// Per vertex: how far along the limb, in world units, and how thick the limb is there.
	const limb = varying( attribute( 'limb', 'vec2' ) )
	const across = clamp( side, -1, 1 ).toVar()
	// The stroke's width is the half of the limb we can see: unrolled, it gives a place on the bark.
	const grain = vec2( asin( across ).mul( limb.y ).div( BARK_RIDGE ), limb.x.div( BARK_RUN ) ).toVar()
	const furrow = furrowAt( grain ).toVar()
	// The ridges stand proud of the furrows: where the bark steps down, its surface tilts.
	const step = furrowAt( grain.add( vec2( 0.2, 0 ) ) ).sub( furrow ).mul( 0.7 )

	const outward = normalize( vec3( limbAcross.mul( across.add( step ) ), sqrt( max( across.mul( across ).oneMinus(), 0 ) ).add( 0.05 ) ) ).toVar()
	const sun = max( dot( outward, normalize( cameraViewMatrix.mul( vec4( SUN, 0 ) ).xyz ) ), 0 )
	const sky = dot( outward, cameraViewMatrix.mul( vec4( 0, 1, 0, 0 ) ).xyz ).mul( 0.5 ).add( 0.5 ).toVar()

	// Fibres run along the ridges: streaks of lighter and darker wood.
	const fibres = mx_noise_float( grain.mul( vec2( 5, 0.35 ) ) ).mul( 0.5 ).add( 0.5 )
	const ridge = mix( color( 0x57483a ), color( 0xa39078 ), fibres.mul( 0.6 ).add( mx_noise_float( grain.mul( 0.8 ) ).mul( 0.2 ).add( 0.2 ) ) )
	const moss = smoothstep( 0.05, 0.5, mx_noise_float( grain.mul( vec2( 0.25, 0.4 ) ).add( 7.3 ) ) ).mul( sky.mul( sky ) ).mul( furrow.mul( 0.7 ).oneMinus() )
	const wood = mix( mix( ridge, color( 0x150e08 ), furrow ), color( 0x62742e ), moss.mul( 0.55 ) )
	// The sky lights the bark from above, the low sun rakes it from one side.
	const light = color( 0xdfe4ee ).mul( sky.mul( 0.75 ).add( 0.4 ) ).add( color( 0xffc98d ).mul( sun.mul( 2.4 ) ) )
	return vec4( wood.mul( light ), 1 )
} )

export default class WillowExample {
	sim = createRopeUniforms()

	async init() {
		await stage3d.initRender( { background: 0xeec39a, far: 800 } )
		// Step back on a narrow screen, so the whole tree stays in view.
		const control = stage3d.orbit( 20 * MathUtils.clamp( 1.5 / stage3d.camera.aspect, 1, 1.45 ), {
			target: [0, 3.1, 0],
			theta: 1.25,
			phi: 1.49,
			minRadius: 6,
			maxRadius: 34,
			minPhi: 0.9,
			maxPhi: 1.54,
			autoRotate: 0.000015,
		} )

		// What the tree keeps from the sun: its shadow on the ground, and the beams in the air.
		const shade = createShade()
		createLake( this.sim, shade )
		const { limbs, anchors, sprigs } = growWillow( POINTS_PER_ROPE - 1 )
		this.createLimbs( limbs )
		this.createSprigs( sprigs )
		this.createFoliage( anchors )
		createWillowPipeline( { strength: 0.22, radius: 0.5, threshold: 0.9, shade } )

		this.hint = createDemoHint( hintText(), { accent: '#d9e07a', hideAfter: 8000 } )
		createDemoControls( [
			{
				id: 'wind',
				label: 'Wind',
				max: 200,
				step: 5,
				value: 100,
				format: strength => `${strength}%`,
				onInput: strength => { this.sim.wind.value = strength / 100 },
			}
		], { accent: '#d9e07a', label: 'Willow controls' } )

		this.pointer = new WindPointer( this.sim, control, () => this.hint.hide() )
		this.advance = createRopeStepper( this.sim, this.pointer, this.solve )
		// A few seconds of wind before the first frame, so the withes already lean into it.
		for ( let frame = 0; frame < 240; frame++ ) this.advance( 1 / 60 )
	}

	// Trunk, boughs and twigs: one batch of lines, each tapering from its foot to its tip.
	createLimbs( limbs ) {
		const taperAt = ( progress, lineIndex ) => MathUtils.lerp( limbs[lineIndex].foot, limbs[lineIndex].tip, progress ** 0.8 )
		// The trunk flares where it meets the ground.
		const widthAt = ( progress, lineIndex ) => taperAt( progress, lineIndex ) + ( lineIndex === 0 ? ( 1 - MathUtils.smoothstep( progress, 0, 0.26 ) ) * 0.6 : 0 )

		const line = new MeshLine()
			.lines( limbs.map( limb => limb.points ), false )
			.lineWidth( 1 )
			.widthCallback( ( progress, pointIndex, lineIndex ) => widthAt( progress, lineIndex ) )
			.normalFn( keepLimbFrame )
			.fragmentColorFn( bark )
			.autoResize()

		// The bark is laid out in world units: each of a point's four vertices carries how far
		// along its limb the point is, and how thick the limb is there, flare aside, so the
		// ridges run straight down into it.
		line.addVertexAttributes( { limb: 2 } )
		line.setVertexValues( 'limb', limbs.flatMap( ( { points }, lineIndex ) => {
			const reaches = [0]
			for ( let point = 3; point < points.length; point += 3 ) {
				reaches.push( reaches.at( -1 ) + Math.hypot( points[point] - points[point - 3], points[point + 1] - points[point - 2], points[point + 2] - points[point - 1] ) )
			}
			return reaches.flatMap( reach => Array( 4 ).fill( [reach, taperAt( reach / reaches.at( -1 ), lineIndex ) / 2] ).flat() )
		} ) )
		stage3d.add( castsShade( line ) )
	}

	// Leaves on the limbs themselves: where each grows is an instance attribute.
	createSprigs( sprigs ) {
		const leaves = new MeshLine()
			.instances( SPRIG_COUNT )
			.segments( 4 )
			.gpuPositionNode( sprigPosition( this.sim ) )
			.lineWidth( 1 )
			.widthFn( sprigWidth( this.sim ) )
			.colorFn( sprigColor( this.sim ) )
			.autoResize()
		leaves.addInstanceAttributes( { sprig: 4 } )
		leaves.setInstanceValues( 'sprig', sprigs )
		stage3d.add( castsShade( leaves ) )
	}

	// One instance per withe, and one per leaf: both follow the points the solver moves.
	createFoliage( anchors ) {
		const { solve, pointAt } = createRopeSolver( seedRopes( anchors ), this.sim )
		this.solve = solve

		stage3d.add( castsShade( new MeshLine()
			.instances( WITHE_COUNT )
			.segments( 26 )
			.gpuPositionNode( ropePosition( pointAt ) )
			.lineWidth( 1 )
			.widthFn( Fn( ( [width, progress] ) => width.mul( mix( 0.024, 0.008, progress ) ) ) )
			.colorFn( witheColor( pointAt ) )
			.autoResize() ) )

		stage3d.add( castsShade( new MeshLine()
			.instances( WITHE_COUNT * LEAVES_PER_WITHE )
			.segments( 4 )
			.gpuPositionNode( leafPosition( pointAt, this.sim ) )
			.lineWidth( 1 )
			.widthFn( leafWidth( pointAt, this.sim ) )
			.colorFn( leafColor( pointAt, this.sim ) )
			.autoResize() ) )
	}

	update = dt => {
		const frameDt = dt * 0.001
		this.pointer.update( frameDt )
		this.advance( frameDt )
	}

	// The hint's wording depends on the viewport.
	onResize = () => this.hint.setText( hintText() )
}
