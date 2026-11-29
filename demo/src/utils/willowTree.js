/**
 * The skeleton of the Willow demo, grown once on the CPU: a trunk, boughs arching out of it,
 * twigs off the boughs, and the points along them that the withes hang from.
 */
import { CatmullRomCurve3, Vector3 } from 'three/webgpu'

import { random, seedRandom } from '@/makio/utils/random'
import { times } from '@/utils/points'

// The same tree on every visit.
const TREE_SEED = 'ooWiNdThroughTheWeepingWiLLowAtDuskByTheStiLLPond64'

export const WITHE_COUNT = 1300
// Leaves that grow straight from the limbs and cover their backs.
export const SPRIG_COUNT = 3600
/** The height of the ground the tree stands on, above the water around it. */
export const MOUND = 0.45
const BOUGHS = 11
const TWIGS_PER_BOUGH = 4
const TRUNK_TOP = MOUND + 5.4
// Withes stop short of the grass, some well short, so the trunk shows under the curtain.
const GROUND_CLEARANCE = [MOUND + 0.4, MOUND + 2.6]
const WITHE_LENGTH = [3.6, 7.2]

const _point = new Vector3()

const curveOf = points => new CatmullRomCurve3( points.map( point => new Vector3( ...point ) ) )
const sampled = ( curve, count ) => new Float32Array( curve.getPoints( count - 1 ).flatMap( point => point.toArray() ) )

// A limb leaves `start` toward `angle`, climbs by `rise` at its highest, then weeps: `droop` is
// how much of that height it has lost at its tip.
function limb( start, angle, reach, rise, droop ) {
	const bend = random( -0.4, 0.4 )
	return curveOf( times( 8, index => {
		const along = index / 7
		const heading = angle + bend * along
		const out = reach * along ** 0.85
		return [
			start.x + Math.cos( heading ) * out,
			start.y + rise * ( Math.sin( Math.min( along / 0.6, 1 ) * Math.PI / 2 ) - droop * Math.max( along - 0.6, 0 ) ** 2 / 0.16 ),
			start.z + Math.sin( heading ) * out,
		]
	} ) )
}

/**
 * Returns `limbs`, the points of each one with the width at its foot and tip, `anchors`, four
 * floats per withe (where it hangs from and the length of one of its `linksPerWithe` links),
 * and `sprigs`, four floats per leaf on the limbs (where it grows and the way it leans).
 */
export function growWillow( linksPerWithe ) {
	seedRandom( TREE_SEED )

	const trunk = curveOf( [[0, MOUND - 0.2, 0], [0.14, MOUND + 1.4, 0.06], [-0.12, MOUND + 2.9, -0.1], [0.16, MOUND + 4.2, 0.12], [0.08, TRUNK_TOP, 0]] )
	const limbs = [{ points: sampled( trunk, 64 ), foot: 1.05, tip: 0.5 }]
	// What withes hang from, with how much of the tree's foliage each carries.
	const perches = []

	for ( let index = 0; index < BOUGHS; index++ ) {
		// Every third bough climbs to fill the crown; the others arch out over the meadow.
		const isCrown = index % 3 === 2
		const angle = index / BOUGHS * Math.PI * 2 + random( -0.25, 0.25 )
		const start = trunk.getPoint( isCrown ? random( 0.88, 1 ) : random( 0.7, 0.96 ) )
		const reach = isCrown ? random( 2, 3 ) : random( 4.2, 5.8 )
		const bough = limb( start, angle, reach, isCrown ? random( 3, 3.7 ) : random( 1.9, 2.9 ), isCrown ? 0.2 : 0.45 )
		limbs.push( { points: sampled( bough, 18 ), foot: isCrown ? 0.28 : 0.36, tip: 0.04 } )
		perches.push( { curve: bough, from: 0.3, weight: reach } )

		// Twigs spring from the top of the bough and weep over it, hiding it under their withes.
		for ( let twig = 0; twig < TWIGS_PER_BOUGH; twig++ ) {
			const along = 0.3 + twig * 0.18 + random( -0.05, 0.05 )
			const side = twig % 2 ? 1 : -1
			const length = random( 1.6, 2.6 ) * ( 1 - along * 0.25 )
			const branch = limb( bough.getPoint( along ), angle + side * random( 0.5, 1.2 ), length, length * 0.55, 0.9 )
			limbs.push( { points: sampled( branch, 10 ), foot: 0.1, tip: 0.025 } )
			perches.push( { curve: branch, from: 0.1, weight: length } )
		}
	}

	const totalWeight = perches.reduce( ( sum, perch ) => sum + perch.weight, 0 )
	const anchors = new Float32Array( WITHE_COUNT * 4 )
	for ( let withe = 0; withe < WITHE_COUNT; withe++ ) {
		// More foliage on long limbs, and more toward their ends.
		let pick = random( 0, totalWeight )
		const perch = perches.find( candidate => ( pick -= candidate.weight ) <= 0 ) ?? perches[0]
		perch.curve.getPoint( 1 - random() ** 1.5 * ( 1 - perch.from ), _point )
		_point.x += random( -0.16, 0.16 )
		_point.y += random( -0.05, 0.2 )
		_point.z += random( -0.16, 0.16 )

		const length = Math.max( Math.min( _point.y - random( ...GROUND_CLEARANCE ), random( ...WITHE_LENGTH ) ), 1 )
		anchors.set( [_point.x, _point.y, _point.z, length / linksPerWithe], withe * 4 )
	}

	// Sprigs sit anywhere along the limbs: where each one grows, and the way it leans.
	const sprigs = new Float32Array( SPRIG_COUNT * 4 )
	for ( let sprig = 0; sprig < SPRIG_COUNT; sprig++ ) {
		let pick = random( 0, totalWeight )
		const perch = perches.find( candidate => ( pick -= candidate.weight ) <= 0 ) ?? perches[0]
		perch.curve.getPoint( random( perch.from * 0.6, 1 ), _point )
		sprigs.set( [_point.x + random( -0.12, 0.12 ), _point.y + random( -0.05, 0.12 ), _point.z + random( -0.12, 0.12 ), random( 0, Math.PI * 2 )], sprig * 4 )
	}

	return { limbs, anchors, sprigs }
}
