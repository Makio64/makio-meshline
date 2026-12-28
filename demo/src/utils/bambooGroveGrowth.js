import { isMobile } from '@/makio/utils/detect'
import { random, randomInt } from '@/makio/utils/random'
import { PATH_RADIUS } from '@/utils/bambooGroveGround'

// Clumps stand in the grove, inside the path. Outside of it a forest goes on into the mist.
const CLUMP_COUNT = 15
const GROVE_RADIUS = PATH_RADIUS - 4
const FOREST_CULMS = isMobile ? 200 : 460
const FOREST_START = PATH_RADIUS + 2.6
const FOREST_END = 48
// Past this distance a culm is a pale line in the mist: no nodes, no twigs, only a few leaves.
const DETAIL_END = 25

// Unit vector from an azimuth around Y and an elevation above the horizon.
const unitVector = ( azimuth, elevation ) => [
	Math.cos( azimuth ) * Math.cos( elevation ),
	Math.sin( elevation ),
	Math.sin( azimuth ) * Math.cos( elevation ),
]

// Where the culm stands at height `y`, before any wind.
const restPoint = ( stalk, y ) => {
	const fraction = y / stalk.height
	const leanAmount = stalk.lean * fraction * fraction
	return [stalk.x + stalk.leanDirX * leanAmount, y, stalk.z + stalk.leanDirZ * leanAmount]
}

// Bamboo leaves grow in palmate sprays: a fan of blades that hang from a shared node of the twig.
function addLeafSpray( leaves, stalk, origin, { azimuth: baseAzimuth, pitch: basePitch, fanCount, scale } ) {
	const spread = 0.4 + fanCount * 0.09
	for ( let i = 0; i < fanCount; i++ ) {
		const u = i / ( fanCount - 1 ) * 2 - 1
		const azimuth = baseAzimuth + u * spread + random( -0.14, 0.14 )
		const pitch = basePitch - Math.abs( u ) * 0.2 + random( -0.16, 0.12 )
		leaves.push( {
			origin,
			direction: unitVector( azimuth, pitch ),
			length: scale * ( 1 - Math.abs( u ) * 0.25 ) * random( 0.8, 1.2 ),
			flutter: random( 0, Math.PI * 2 ),
			phase: stalk.phase + u * 0.11,
			droop: random( 0.25, 0.6 ),
			curl: random( -0.16, 0.16 ),
			tint: random( 0, 1 ),
		} )
	}
}

function addTwig( { twigs, leaves }, stalk, start, side, sprays ) {
	const azimuth = random( 0, Math.PI * 2 )
	const direction = unitVector( azimuth, random( 0.05, 0.6 ) )
	const length = random( 0.6, 1.7 ) * ( 1.2 - start[1] / stalk.height * 0.5 )
	const end = start.map( ( value, axis ) => value + direction[axis] * length )
	twigs.push( { start, end, phase: stalk.phase } )

	// Sprays along the twig, and one at its tip.
	for ( let i = 1; i <= sprays; i++ ) {
		const along = i / sprays
		addLeafSpray( leaves, stalk, start.map( ( value, axis ) => value + ( end[axis] - value ) * along ), {
			azimuth: azimuth + ( along < 1 ? ( i % 2 ? side : -side ) * random( 0.5, 1.1 ) : random( -0.2, 0.2 ) ),
			pitch: random( -0.75, -0.1 ),
			fanCount: randomInt( 3, 5 ),
			scale: random( 0.34, 0.56 ),
		} )
	}
}

function addCulm( grove, x, z, { leanAngle = random( 0, Math.PI * 2 ), detailed = true, lush = false } = {} ) {
	const stalk = {
		x,
		z,
		height: random( 9, 16 ),
		width: random( 0.07, 0.16 ),
		lean: random( 0.2, 1.3 ),
		leanDirX: Math.cos( leanAngle ),
		leanDirZ: Math.sin( leanAngle ),
		phase: random( 0, Math.PI * 2 ),
	}
	grove.stalks.push( stalk )

	const leafy = random( 0.36, 0.5 )
	if ( detailed ) {
		// Internodes grow longer up the culm.
		let y = random( 0.25, 0.7 )
		for ( let gap = random( 0.55, 0.75 ); y < stalk.height - 0.4; y += gap, gap = Math.min( gap * 1.07, 1.2 ) ) {
			grove.nodes.push( { stalk, y } )

			// Branches and foliage fill the upper part of the culm only.
			if ( y / stalk.height < leafy ) continue
			const twigs = lush && y / stalk.height > 0.6 ? randomInt( 1, 2 ) : 1
			for ( let twig = 0; twig < twigs; twig++ ) addTwig( grove, stalk, restPoint( stalk, y ), random() < 0.5 ? 1 : -1, lush ? 3 : 2 )
		}
	}

	// A crown of leaf sprays fanning out from the tip. Far off, it is all the leaves there are.
	const sprays = detailed ? 2 : 4
	const crownAngle = random( 0, Math.PI * 2 )
	for ( let spray = 0; spray < sprays; spray++ ) {
		addLeafSpray( grove.leaves, stalk, restPoint( stalk, stalk.height * ( detailed ? 1 : random( 0.5, 1 ) ) ), {
			azimuth: crownAngle + spray * Math.PI * 2 / sprays + random( -0.4, 0.4 ),
			pitch: random( -0.5, 0.2 ),
			fanCount: randomInt( 3, 5 ),
			scale: detailed ? random( 0.4, 0.6 ) : random( 0.7, 1.1 ),
		} )
	}
}

/** Grows the grove and the forest around it. Returns one flat list of records per MeshLine layer. */
export function growBamboo() {
	const grove = { stalks: [], nodes: [], twigs: [], leaves: [] }

	// In a clump the culms lean outward from its centre.
	for ( let clump = 0; clump < CLUMP_COUNT; clump++ ) {
		const angle = random( 0, Math.PI * 2 )
		const radius = Math.sqrt( random( 0, 1 ) ) * GROVE_RADIUS
		const culms = randomInt( 3, 7 )
		for ( let culm = 0; culm < culms; culm++ ) {
			const around = random( 0, Math.PI * 2 )
			const away = random( 0.15, 1.1 )
			addCulm( grove, Math.cos( angle ) * radius + Math.cos( around ) * away, Math.sin( angle ) * radius + Math.sin( around ) * away, { leanAngle: around + random( -0.4, 0.4 ), lush: !isMobile } )
		}
	}

	for ( let culm = 0; culm < FOREST_CULMS; culm++ ) {
		const angle = random( 0, Math.PI * 2 )
		const radius = Math.sqrt( random( FOREST_START ** 2, FOREST_END ** 2 ) )
		addCulm( grove, Math.cos( angle ) * radius, Math.sin( angle ) * radius, { detailed: radius < DETAIL_END } )
	}

	return grove
}
