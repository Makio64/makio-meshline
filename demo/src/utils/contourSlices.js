/** Horizontal cuts of a triangle mesh: at each height, the closed outlines where the plane meets it. */

// Points closer than this are one vertex: a model's parts share seams that their buffers do not.
const WELD = 1e-3

function weldVertices( positions ) {
	const ids = new Map()
	return Uint32Array.from( { length: positions.length / 3 }, ( _, vertex ) => {
		const key = [0, 1, 2].map( axis => Math.round( positions[vertex * 3 + axis] / WELD ) ).join()
		if ( !ids.has( key ) ) ids.set( key, vertex )
		return ids.get( key )
	} )
}

// Where the plane crosses each mesh edge, and which crossings a triangle joins, for every plane.
function crossTriangles( { positions, normals, index }, heights ) {
	const welded = weldVertices( positions )
	const step = heights[1] - heights[0]
	const planes = heights.map( () => ( { crossings: [], byEdge: new Map() } ) )
	// The welded vertex's height, so that every triangle around it puts it on the same side of a plane.
	const level = vertex => positions[welded[vertex] * 3 + 1]

	const crossing = ( plane, height, from, to ) => {
		const [a, b] = welded[from] < welded[to] ? [from, to] : [to, from]
		const key = welded[a] * positions.length + welded[b]
		// An edge that a third triangle shares gets a second point: an outline passes only once through each.
		const known = plane.byEdge.get( key )
		if ( known?.links.length < 2 ) return known
		const t = ( height - level( a ) ) / ( level( b ) - level( a ) )
		const blend = ( array, axis ) => array[a * 3 + axis] + ( array[b * 3 + axis] - array[a * 3 + axis] ) * t
		const point = { x: blend( positions, 0 ), z: blend( positions, 2 ), normal: [0, 1, 2].map( axis => blend( normals, axis ) ), links: [] }
		plane.byEdge.set( key, point )
		plane.crossings.push( point )
		return point
	}

	for ( let i = 0; i < index.length; i += 3 ) {
		const corners = [index[i], index[i + 1], index[i + 2]]
		const levels = corners.map( level )
		const first = Math.max( 0, Math.ceil( ( Math.min( ...levels ) - heights[0] ) / step ) )
		const last = Math.min( heights.length - 1, Math.floor( ( Math.max( ...levels ) - heights[0] ) / step ) )
		for ( let p = first; p <= last; p++ ) {
			// A vertex on the plane counts as above it, so a crossed triangle always has two crossed edges.
			const ends = []
			for ( let corner = 0; corner < 3; corner++ ) {
				const next = ( corner + 1 ) % 3
				if ( ( levels[corner] >= heights[p] ) !== ( levels[next] >= heights[p] ) ) ends.push( crossing( planes[p], heights[p], corners[corner], corners[next] ) )
			}
			if ( ends.length !== 2 || ends[0] === ends[1] ) continue
			ends[0].links.push( ends[1] )
			ends[1].links.push( ends[0] )
		}
	}
	return planes.map( plane => plane.crossings )
}

const distance = ( a, b ) => Math.sqrt( ( a.x - b.x ) ** 2 + ( a.z - b.z ) ** 2 )

// A cut through an open seam leaves crossings with one link: join them, the closest pair first.
function closeSeams( crossings, seam ) {
	const ends = crossings.filter( ( { links } ) => links.length === 1 )
	const pairs = []
	ends.forEach( ( a, i ) => {
		for ( let j = i + 1; j < ends.length; j++ ) {
			const gap = distance( a, ends[j] )
			if ( gap < seam ) pairs.push( { a, b: ends[j], gap } )
		}
	} )
	for ( const { a, b } of pairs.sort( ( p, q ) => p.gap - q.gap ) ) {
		if ( a.links.length > 1 || b.links.length > 1 || a.links[0] === b ) continue
		a.links.push( b )
		b.links.push( a )
	}
	return crossings
}

// Follow the links from crossing to crossing, all the way around each outline.
function linkChains( crossings ) {
	const used = new Set()
	const walk = start => {
		const chain = []
		for ( let at = start; at; at = at.links.find( link => !used.has( link ) ) ) {
			used.add( at )
			chain.push( at )
		}
		return chain
	}
	// The ends that found no other come first, or their chain would be walked from its middle.
	return crossings.toSorted( ( a, b ) => a.links.length - b.links.length ).map( start => used.has( start ) ? [] : walk( start ) )
}

const signedArea = chain => chain.reduce( ( sum, { x, z }, i ) => {
	const next = chain[( i + 1 ) % chain.length]
	return sum + x * next.z - next.x * z
}, 0 ) / 2

/** `count` points evenly spaced along a closed chain, turning the same way and starting on the same side. */
function resample( chain, count ) {
	if ( signedArea( chain ) < 0 ) chain.reverse()
	const start = chain.reduce( ( best, { x }, i ) => x > chain[best].x ? i : best, 0 )
	const loop = [...chain.slice( start ), ...chain.slice( 0, start + 1 )]
	const lengths = loop.map( ( point, i ) => i ? distance( point, loop[i - 1] ) : 0 )
	const perimeter = lengths.reduce( ( a, b ) => a + b )

	let segment = 1
	let passed = 0
	return Array.from( { length: count }, ( _, i ) => {
		const target = i / count * perimeter
		while ( segment < loop.length - 1 && passed + lengths[segment] < target ) passed += lengths[segment++]
		const [a, b] = [loop[segment - 1], loop[segment]]
		const t = lengths[segment] > 0 ? ( target - passed ) / lengths[segment] : 0
		const normal = a.normal.map( ( value, axis ) => value + ( b.normal[axis] - value ) * t )
		const size = Math.hypot( ...normal ) || 1
		return { x: a.x + ( b.x - a.x ) * t, z: a.z + ( b.z - a.z ) * t, normal: normal.map( value => value / size ) }
	} )
}

/**
 * Cut the mesh `{ positions, normals, index }` by the evenly spaced planes `y = heights[i]`.
 * One plane can cross a statue several times (a leg, the other leg, an arm), so each height gives
 * a list of outlines, longest first: `{ y, perimeter, points }` with `samples` points `{ x, z, normal }`.
 * Outlines shorter than `shortest` are left out, and only the `most` longest are kept.
 */
export function sliceMesh( mesh, heights, { samples = 128, shortest = 0.4, most = 4, seam = 0.3 } = {} ) {
	return crossTriangles( mesh, heights ).map( ( crossings, plane ) => linkChains( closeSeams( crossings, seam ) )
		.map( chain => ( { chain, perimeter: chain.reduce( ( sum, point, i ) => sum + distance( point, chain[( i + 1 ) % chain.length] ), 0 ) } ) )
		.filter( ( { chain, perimeter } ) => chain.length > 2 && perimeter >= shortest )
		.sort( ( a, b ) => b.perimeter - a.perimeter )
		.slice( 0, most )
		.map( ( { chain, perimeter } ) => ( { y: heights[plane], perimeter, points: resample( chain, samples ) } ) ) )
}
