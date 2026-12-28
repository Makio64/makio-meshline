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
import { MeshLine, storagePositions } from 'makio-meshline'
import { asin, attribute, cameraViewMatrix, clamp, color, cos, cross, dot, float, floor, Fn, hash, instanceIndex, length, max, min, mix, normalize, sin, smoothstep, sqrt, storage, texture, time, uint, varying, varyingProperty, vec2, vec3, vec4 } from 'three/tsl'
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, MathUtils, RepeatWrapping, StorageBufferAttribute } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile } from '@/makio/utils/detect'
import { createDemoControls } from '@/utils/demoControls'
import { createDemoHint } from '@/utils/demoHint'
import { createRopeSolver, createRopeStepper, createRopeUniforms, gustAt, POINTS_PER_ROPE, seedRopes, WIND } from '@/utils/willowPhysics'
import { createWillowPipeline } from '@/utils/willowPipeline'
import { coarsePointer, WindPointer } from '@/utils/willowPointer'
import { createLake, hazed, intoSun, SUN, VIEW_ONLY } from '@/utils/willowScenery'
import { castsShade, createShade } from '@/utils/willowShade'
import { growWillow, SPRIG_COUNT, WITHE_COUNT } from '@/utils/willowTree'

const LEAVES_PER_WITHE = 22
const leafSegmentCount = () => isMobile ? ( stage3d.isWebGPU ? 3 : 2 ) : 4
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
	const axis = normalize( stem.mul( mix( -0.5, 0.85, hanging ) ).add( outward.mul( mix( 0.9, 0.55, hanging ) ) ) ).toVar()
	// Leaves shrink toward the tip of the withe.
	const size = chance( 4 ).mul( 0.5 ).add( 0.75 ).mul( mix( 1.05, 0.7, along ) ).toVar()
	return { base, axis, size, along, flutter, rope }
}

const leafPosition = ( { base, axis, size } ) => progress => {
	const reach = progress.mul( size ).mul( LEAF_LENGTH )
	// A willow leaf droops from its stalk.
	return base.add( axis.mul( reach ) ).sub( vec3( 0, progress.mul( reach ).mul( 0.3 ), 0 ) )
}

// Pointed at both ends, and narrower as the leaf turns its edge to us in a gust.
const leafWidth = ( { size, flutter } ) => ( width, progress ) => {
	const blade = max( sin( clamp( progress, 0, 1 ).mul( Math.PI ) ), 0 ).pow( 0.8 )
	return width.mul( blade ).mul( size ).mul( flutter.abs().mul( 1.4 ).oneMinus() ).mul( LEAF_WIDTH )
}

// Deep olive inside the canopy, fresh green where the light reaches, gold where the sun shines through.
const leafColor = ( { base, along, rope } ) => ( _color, progress ) => {
	// Each withe is a little lighter or darker than the next, and so is each leaf; tips are the yellowest.
	const shade = hash( rope.add( 9000000 ) ).mul( 0.45 ).add( 0.55 ).mul( chance( 5 ).mul( 0.35 ).add( 0.65 ) )
	const green = foliage( base, shade, along.mul( 0.6 ).add( chance( 6 ).mul( 0.4 ) ) )
	return vec4( hazed( green.mul( progress.mul( 0.4 ).add( 0.75 ) ), base ), 1 )
}

//---------------------------------------------------------- SPRIGS

// A leaf that grows from a limb: up and out the way its sprig leans, bowing downwind in a gust.
const sprigFrame = sim => {
	const sprig = attribute( 'sprig', 'vec4' )
	const gust = gustAt( sprig.xyz, sim.time ).mul( sim.wind ).toVar()
	const flutter = sin( time.mul( chance( 2 ).mul( 4 ).add( 3 ) ).add( chance( 3 ).mul( 40 ) ) ).mul( gust.mul( 0.45 ).add( 0.08 ) ).toVar()
	const lean = sprig.w.add( flutter )
	const axis = normalize( vec3( cos( lean ), chance( 4 ).mul( 0.9 ).add( 0.25 ), sin( lean ) ).add( vec3( WIND ).mul( gust.mul( 0.5 ) ) ) ).toVar()
	return { base: sprig.xyz.toVar(), axis, size: chance( 5 ).mul( 0.5 ).add( 0.8 ).toVar(), flutter }
}

const sprigPosition = ( { base, axis, size } ) => progress => {
	const reach = progress.mul( size ).mul( LEAF_LENGTH )
	return base.add( axis.mul( reach ) ).sub( vec3( 0, progress.mul( reach ).mul( 0.45 ), 0 ) )
}

const sprigWidth = ( { size, flutter } ) => ( width, progress ) => {
	const blade = max( sin( clamp( progress, 0, 1 ).mul( Math.PI ) ), 0 ).pow( 0.8 )
	return width.mul( blade ).mul( size ).mul( flutter.abs().mul( 1.4 ).oneMinus() ).mul( LEAF_WIDTH )
}

const sprigColor = ( { base } ) => ( _color, progress ) => {
	const green = foliage( base, chance( 6 ).mul( 0.45 ).add( 0.55 ), chance( 7 ).mul( 0.5 ) )
	return vec4( hazed( green.mul( progress.mul( 0.4 ).add( 0.75 ) ), base ), 1 )
}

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
const BARK_TILE_X = 12
const BARK_TILE_Y = 12
const BARK_TEX_SIZE = 256

const clamp01 = value => value < 0 ? 0 : value > 1 ? 1 : value

function hash2i( x, y, seed ) {
	let h = Math.imul( x, 374761393 ) ^ Math.imul( y, 668265263 ) ^ Math.imul( seed, 1274126177 )
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 )
	return ( ( h ^ ( h >>> 16 ) ) >>> 0 ) / 4294967296
}

// Periodic 2D gradient noise in roughly [-1, 1], matching mx_noise_float over a [px, py] tile.
function periodicPerlin( gx, gy, px, py, seed ) {
	const sx = ( ( gx * px / BARK_TILE_X ) % px + px ) % px
	const sy = ( ( gy * py / BARK_TILE_Y ) % py + py ) % py
	const ix = Math.floor( sx )
	const iy = Math.floor( sy )
	const fx = sx - ix
	const fy = sy - iy
	const ux = fx * fx * fx * ( fx * ( fx * 6 - 15 ) + 10 )
	const uy = fy * fy * fy * ( fy * ( fy * 6 - 15 ) + 10 )
	const grad = ( cx, cy, dx, dy ) => {
		const angle = hash2i( ( cx % px + px ) % px, ( cy % py + py ) % py, seed ) * Math.PI * 2
		return ( Math.cos( angle ) * dx + Math.sin( angle ) * dy ) * 1.414
	}
	const n00 = grad( ix, iy, fx, fy )
	const n10 = grad( ix + 1, iy, fx - 1, fy )
	const n01 = grad( ix, iy + 1, fx, fy - 1 )
	const n11 = grad( ix + 1, iy + 1, fx - 1, fy - 1 )
	const nx0 = n00 + ( n10 - n00 ) * ux
	const nx1 = n01 + ( n11 - n01 ) * ux
	return nx0 + ( nx1 - nx0 ) * uy
}

// Periodic 2D Worley distance over [px, py] cells, matching mx_worley_noise_float.
function periodicWorley( gx, gy, px, py, seed ) {
	const sx = ( ( gx * px / BARK_TILE_X ) % px + px ) % px
	const sy = ( ( gy * py / BARK_TILE_Y ) % py + py ) % py
	const ix = Math.floor( sx )
	const iy = Math.floor( sy )
	let minDistSq = 9
	for ( let oy = -1; oy <= 1; oy++ ) {
		const cy = ( ( iy + oy ) % py + py ) % py
		for ( let ox = -1; ox <= 1; ox++ ) {
			const cx = ( ( ix + ox ) % px + px ) % px
			const jx = ix + ox + hash2i( cx, cy, seed ) - sx
			const jy = iy + oy + hash2i( cx, cy, seed + 17 ) - sy
			const dSq = jx * jx + jy * jy
			if ( dSq < minDistSq ) minDistSq = dSq
		}
	}
	return Math.sqrt( minDistSq )
}

function furrowCpu( gx, gy ) {
	const wander = periodicPerlin( gx, gy, 4, 7, 11 ) * 1.5 + periodicPerlin( gx + 3.7, gy + 3.7, 16, 13, 23 ) * 0.35
	const crack = MathUtils.smoothstep( Math.abs( Math.sin( ( gx + wander ) * Math.PI ) ), 0.8, 0.98 )
	const hairline = MathUtils.smoothstep( Math.abs( Math.sin( ( gx * ( 14 / 6 ) + wander * 1.7 ) * Math.PI ) ), 0.9, 1 ) * 0.45
	const split = MathUtils.smoothstep( periodicWorley( gx, gy, 5, 11, 37 ), 0.55, 0.8 ) * 0.6
	return Math.max( crack, hairline, split )
}

// Bake procedural bark furrow, height step, wood fibres and moss into one tileable RGBA texture.
function createBarkTexture() {
	const size = BARK_TEX_SIZE
	const data = new Uint8Array( size * size * 4 )
	for ( let y = 0; y < size; y++ ) {
		const gy = y / size * BARK_TILE_Y
		for ( let x = 0; x < size; x++ ) {
			const gx = x / size * BARK_TILE_X
			const furrow = furrowCpu( gx, gy )
			const step = furrowCpu( gx + 0.2, gy ) - furrow
			const fibres = periodicPerlin( gx, gy, 60, 4, 53 ) * 0.5 + 0.5
			const ridge = fibres * 0.6 + periodicPerlin( gx, gy, 10, 10, 71 ) * 0.2 + 0.2
			const moss = MathUtils.smoothstep( periodicPerlin( gx + 7.3, gy + 7.3, 3, 5, 89 ), 0.05, 0.5 )
			const i = ( y * size + x ) * 4
			data[i] = clamp01( furrow ) * 255
			data[i + 1] = clamp01( step * 0.5 + 0.5 ) * 255
			data[i + 2] = clamp01( ridge ) * 255
			data[i + 3] = clamp01( moss ) * 255
		}
	}
	const map = stage3d.own( new DataTexture( data, size, size ) )
	map.wrapS = map.wrapT = RepeatWrapping
	map.magFilter = LinearFilter
	map.minFilter = LinearMipmapLinearFilter
	map.generateMipmaps = true
	map.needsUpdate = true
	return map
}

// Old willow bark: grey-brown ridges, dark furrows, moss where the limb faces the sky, lit by
// the low sun from one side and by the sky from above.
const bark = barkMap => Fn( ( [, , , side] ) => {
	// Per vertex: how far along the limb, in world units, and how thick the limb is there.
	const limb = varying( attribute( 'limb', 'vec2' ) )
	const across = clamp( side, -1, 1 ).toVar()
	// The stroke's width is the half of the limb we can see: unrolled, it gives a place on the bark.
	const grain = vec2( asin( across ).mul( limb.y ).div( BARK_RIDGE ), limb.x.div( BARK_RUN ) )
	const barkSample = texture( barkMap, grain.div( vec2( BARK_TILE_X, BARK_TILE_Y ) ) ).toVar()
	const furrow = barkSample.r.toVar()
	// The ridges stand proud of the furrows: where the bark steps down, its surface tilts.
	const step = barkSample.g.sub( 0.5 ).mul( 1.4 )

	const outward = normalize( vec3( limbAcross.mul( across.add( step ) ), sqrt( max( across.mul( across ).oneMinus(), 0 ) ).add( 0.05 ) ) ).toVar()
	const sun = max( dot( outward, normalize( cameraViewMatrix.mul( vec4( SUN, 0 ) ).xyz ) ), 0 )
	const sky = dot( outward, cameraViewMatrix.mul( vec4( 0, 1, 0, 0 ) ).xyz ).mul( 0.5 ).add( 0.5 ).toVar()

	const ridge = mix( color( 0x57483a ), color( 0xa39078 ), barkSample.b )
	const moss = barkSample.a.mul( sky.mul( sky ) ).mul( furrow.mul( 0.7 ).oneMinus() )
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
		this.advance = createRopeStepper( this.sim, this.pointer, isLast => {
			if ( isLast && this.leafPasses ) stage3d.renderer.compute( this.leafPasses )
			else this.solve()
		} )
		// A few seconds of wind before the first frame, so the withes already lean into it.
		for ( let frame = 0; frame < 240; frame++ ) this.advance( 1 / 60 )
		if ( this.leafCompute ) {
			stage3d.renderer.compute( this.leafCompute )
			this.leafPasses = [...this.ropePasses, this.leafCompute]
		}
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
			.fragmentColorFn( bark( createBarkTexture() ) )
			.autoResize()

		// The bark is laid out in world units: each of a point's four vertices carries how far
		// along its limb the point is, and how thick the limb is there, flare aside, so the
		// ridges run straight down into it.
		line.addVertexAttributes( { limb: 2 } )
		line.setVertexValues( 'limb', limbs.flatMap( ( { points }, lineIndex ) => {
			const reaches = [0]
			for ( let point = 3; point < points.length; point += 3 ) {
				const dx = points[point] - points[point - 3]
				const dy = points[point + 1] - points[point - 2]
				const dz = points[point + 2] - points[point - 1]
				reaches.push( reaches.at( -1 ) + Math.sqrt( dx * dx + dy * dy + dz * dz ) )
			}
			return reaches.flatMap( reach => Array( 4 ).fill( [reach, taperAt( reach / reaches.at( -1 ), lineIndex ) / 2] ).flat() )
		} ) )
		stage3d.add( castsShade( line ) )
	}

	// Leaves on the limbs themselves: where each grows is an instance attribute.
	createSprigs( sprigs ) {
		const sprig = sprigFrame( this.sim )
		const leaves = new MeshLine()
			.instances( SPRIG_COUNT )
			.segments( leafSegmentCount() )
			.gpuPositionNode( sprigPosition( sprig ) )
			.lineWidth( 1 )
			.widthFn( sprigWidth( sprig ) )
			.colorFn( sprigColor( sprig ) )
			.autoResize()
		leaves.addInstanceAttributes( { sprig: 4 } )
		leaves.setInstanceValues( 'sprig', sprigs )
		if ( isMobile && !stage3d.isWebGPU ) {
			leaves.layers.set( VIEW_ONLY )
			stage3d.add( leaves )
		} else {
			stage3d.add( castsShade( leaves ) )
		}
	}

	// One instance per withe, and one per leaf: both follow the points the solver moves.
	createFoliage( anchors ) {
		const { passes, solve, pointAt } = createRopeSolver( seedRopes( anchors ), this.sim )
		this.ropePasses = passes
		this.solve = solve

		stage3d.add( castsShade( new MeshLine()
			.instances( WITHE_COUNT )
			.segments( 26 )
			.gpuPositionNode( ropePosition( pointAt ) )
			.lineWidth( 1 )
			.widthFn( Fn( ( [width, progress] ) => width.mul( mix( 0.024, 0.008, progress ) ) ) )
			.colorFn( witheColor( pointAt ) )
			.autoResize() ) )

		const leafSegments = leafSegmentCount()
		const leafPointsCount = leafSegments + 1
		const leafCount = WITHE_COUNT * LEAVES_PER_WITHE
		if ( stage3d.isWebGPU ) {
			// Precompute leaf curves and shading attributes once per frame on compute instead of 5x per vertex.
			const leafPointsAttr = stage3d.own( new StorageBufferAttribute( leafCount * leafPointsCount, 4 ) )
			const leafMetaAttr = stage3d.own( new StorageBufferAttribute( leafCount, 4 ) )
			const leafPoints = storage( leafPointsAttr, 'vec4', leafCount * leafPointsCount )
			const leafMeta = storage( leafMetaAttr, 'vec4', leafCount )
			const leafCompute = stage3d.own( Fn( () => {
				const { base, axis, size, along, flutter, rope } = leafFrame( pointAt, this.sim )
				const baseIdx = uint( instanceIndex ).mul( leafPointsCount ).toVar()
				for ( let s = 0; s < leafPointsCount; s++ ) {
					const t = s / leafSegments
					const reach = size.mul( t * LEAF_LENGTH )
					const point = base.add( axis.mul( reach ) ).sub( vec3( 0, reach.mul( t * 0.3 ), 0 ) )
					leafPoints.element( baseIdx.add( s ) ).assign( vec4( point, 1 ) )
				}
				const shade = hash( rope.add( 9000000 ) ).mul( 0.45 ).add( 0.55 ).mul( chance( 5 ).mul( 0.35 ).add( 0.65 ) )
				const warmth = along.mul( 0.6 ).add( chance( 6 ).mul( 0.4 ) )
				const widthScale = size.mul( flutter.abs().mul( 1.4 ).oneMinus() ).mul( LEAF_WIDTH )
				leafMeta.element( instanceIndex ).assign( vec4( widthScale, shade, warmth, 0 ) )
			} )().compute( leafCount ) )
			this.leafCompute = leafCompute

			const leafPointsRead = storage( leafPointsAttr, 'vec4', leafCount * leafPointsCount ).toReadOnly()
			const leafMetaRead = storage( leafMetaAttr, 'vec4', leafCount ).toReadOnly()
			const meta = leafMetaRead.element( instanceIndex ).toVar( 'leafMeta' )
			stage3d.add( castsShade( new MeshLine()
				.instances( leafCount )
				.segments( leafSegments )
				.gpuPositionNode( storagePositions( leafPointsAttr, { pointsPerLine: leafPointsCount, snap: true } ) )
				.lineWidth( 1 )
				.widthFn( ( width, progress ) => width.mul( max( sin( clamp( progress, 0, 1 ).mul( Math.PI ) ), 0 ).pow( 0.8 ) ).mul( meta.x ) )
				.colorFn( ( _color, progress ) => {
					const base = leafPointsRead.element( uint( instanceIndex ).mul( leafPointsCount ) ).xyz.toVar()
					const green = foliage( base, meta.y, meta.z )
					return vec4( hazed( green.mul( progress.mul( 0.4 ).add( 0.75 ) ), base ), 1 )
				} )
				.autoResize() ) )
			return
		}

		const leaf = leafFrame( pointAt, this.sim )
		stage3d.add( castsShade( new MeshLine()
			.instances( leafCount )
			.segments( leafSegments )
			.gpuPositionNode( leafPosition( leaf ) )
			.lineWidth( 1 )
			.widthFn( leafWidth( leaf ) )
			.colorFn( leafColor( leaf ) )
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
