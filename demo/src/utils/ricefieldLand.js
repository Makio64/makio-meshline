/**
 * Ricefield land: the paddies of the plain, out to where the mist takes them, the canals
 * between them, and the ground the village takes from the rice.
 * The plain is rows of blocks, and a quadtree cuts each block into paddies. The block in the
 * middle is the field the camera orbits. None of it is MeshLine API: the demo plants the paddies.
 */
import { smoothstep, texture as sampled } from 'three/tsl'
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RedFormat } from 'three/webgpu'

import QuadTree from '@/makio/generative/QuadTree'
import { isMobile } from '@/makio/utils/detect'
import random from '@/makio/utils/random'

export const FIELD_WIDTH = 64
export const FIELD_HEIGHT = 64
// The plain reaches this far from the middle, and no further: the mist has taken all of it
// by then (see mistOver() in ricefieldScenery.js), so nothing is planted or built past it.
export const LAND_REACH = isMobile ? 170 : 200
// Within RICE_DETAIL of the middle every stalk is planted, so the field keeps them all.
// Past it the rice thins: RICE_FALLOFF further out it stands twice as far apart, then
// further and further, up to MAX_THINNING times, and each stalk is drawn wider to make up for it.
export const RICE_DETAIL = 42
export const RICE_FALLOFF = isMobile ? 16 : 40
export const MAX_THINNING = 9

// A paddy's rice and border both stop this far from the edge of its quadtree cell: a canal
// twice as wide runs between two paddies.
const PADDY_MARGIN = 0.8
const BLOCK_MIN = 48
const BLOCK_MAX = 84
const CANOPY_SIZE = 512
const GROUND_SIZE = isMobile ? 512 : 1024
// A paddy is shaded by 0.4 to 1.2 and ripens by -0.35 to 0.35: both fit a texel as 0 to 1.
const MAX_DARKNESS = 1.5
const MAX_RIPENESS = 0.35

/** How many times further apart than in the middle the rice stands, `distance` from it. */
export const thinningAt = distance => Math.min( 1 + ( Math.max( 0, distance - RICE_DETAIL ) / RICE_FALLOFF ) ** 2, MAX_THINNING )

/** Spans of a random length that tile the plain from edge to edge, around the span [from, to]. */
function spans( [from, to] ) {
	const edges = [from, to]
	while ( edges[0] > -LAND_REACH ) edges.unshift( edges[0] - random( BLOCK_MIN, BLOCK_MAX ) )
	while ( edges.at( -1 ) < LAND_REACH ) edges.push( edges.at( -1 ) + random( BLOCK_MIN, BLOCK_MAX ) )
	return edges.slice( 1 ).map( ( end, i ) => [edges[i], end] )
}

/**
 * The paddies of the plain. Each is centered on [x, z], `width` by `height` inside its
 * margin, and plants its rice `thinning` times further apart than the field does: 1 for
 * the paddies that keep every stalk. A paddy ripens at its own pace, from green to gold:
 * its `ripeness` and its `darkness` tint every stalk in it.
 */
export function createPaddies() {
	const paddies = []
	const field = [-FIELD_WIDTH / 2, FIELD_WIDTH / 2]
	for ( const [z0, z1] of spans( [-FIELD_HEIGHT / 2, FIELD_HEIGHT / 2] ) ) {
		// Every other row starts its blocks anywhere, so no lane crosses the plain both ways.
		const middle = random( field[0], field[1] )
		const half = random( BLOCK_MIN, BLOCK_MAX ) / 2
		for ( const [x0, x1] of spans( z0 === -FIELD_HEIGHT / 2 ? field : [middle - half, middle + half] ) ) {
			for ( const cell of new QuadTree( x1 - x0, z1 - z0, { jitter: 0.4, total: 14 } ).compute() ) {
				const x = x0 + cell.x + cell.width / 2
				const z = z0 + cell.y + cell.height / 2
				const distance = Math.sqrt( x * x + z * z )
				if ( distance > LAND_REACH ) continue
				paddies.push( {
					x,
					z,
					width: cell.width - PADDY_MARGIN * 2,
					height: cell.height - PADDY_MARGIN * 2,
					thinning: thinningAt( distance ),
					// About half of the paddies keep the base color, the others are shaded by 0.4 to 1.2.
					darkness: random() > 0.5 ? random( 0.4, 1.2 ) : 1,
					ripeness: random( -MAX_RIPENESS, MAX_RIPENESS ),
				} )
			}
		}
	}
	return paddies
}

/**
 * The canals between the paddies, as a web a lane can follow. Its nodes are the corners of
 * the cells the paddies were cut from, and a link runs along a canal from one corner to the
 * next. `canals.at( node )` is where a node lies, as [x, z]. `canals.nearest( x, z, open )` is
 * the node closest to a point among those `open( node )` accepts. `canals.route( from,
 * arrived, cost )` follows the cheapest links from `from` until `arrived( node )`, where
 * `cost( a, b, length )` prices the link from a to b, and returns the nodes on the way, or
 * null when there is none.
 */
export function createCanals( paddies ) {
	const nodes = []
	const byPlace = new Map()
	const rows = new Map()
	const columns = new Map()
	// Two cells that share a corner have computed it each their own way: a centimeter tells them alike.
	const snap = value => Math.round( value * 100 )
	const onLine = ( lines, key, node ) => lines.get( key )?.push( node ) ?? lines.set( key, [node] )
	const corner = ( x, z ) => {
		const place = snap( x ) + ',' + snap( z )
		if ( byPlace.has( place ) ) return
		byPlace.set( place, nodes.length )
		onLine( rows, snap( z ), nodes.length )
		onLine( columns, snap( x ), nodes.length )
		nodes.push( [x, z] )
	}
	const cells = paddies.map( ( { x, z, width, height } ) => [x - width / 2 - PADDY_MARGIN, z - height / 2 - PADDY_MARGIN, x + width / 2 + PADDY_MARGIN, z + height / 2 + PADDY_MARGIN] )
	for ( const [x0, z0, x1, z1] of cells ) for ( const x of [x0, x1] ) for ( const z of [z0, z1] ) corner( x, z )

	// One side of a cell is a link between every two corners that follow each other along it:
	// its own, and those of the smaller cells that end against it.
	const links = nodes.map( () => new Map() )
	const side = ( line, axis, from, to ) => {
		const along = ( line ?? [] ).filter( node => nodes[node][axis] > from - 0.01 && nodes[node][axis] < to + 0.01 ).sort( ( a, b ) => nodes[a][axis] - nodes[b][axis] )
		for ( let i = 1; i < along.length; i++ ) {
			const length = nodes[along[i]][axis] - nodes[along[i - 1]][axis]
			links[along[i - 1]].set( along[i], length )
			links[along[i]].set( along[i - 1], length )
		}
	}
	for ( const [x0, z0, x1, z1] of cells ) {
		for ( const z of [z0, z1] ) side( rows.get( snap( z ) ), 0, x0, x1 )
		for ( const x of [x0, x1] ) side( columns.get( snap( x ) ), 1, z0, z1 )
	}

	return {
		at: node => nodes[node],
		nearest( x, z, open = () => true ) {
			let nearest = -1
			let least = Infinity
			nodes.forEach( ( [nx, nz], node ) => {
				const distance = ( nx - x ) ** 2 + ( nz - z ) ** 2
				if ( distance < least && open( node ) ) {
					least = distance
					nearest = node
				}
			} )
			return nearest
		},
		route( from, arrived, cost = ( a, b, length ) => length ) {
			const spent = new Map( [[from, 0]] )
			const cameFrom = new Map()
			// A heap of [spent, node], the cheapest first.
			const heap = [[0, from]]
			const sift = ( i, down ) => {
				for ( ;; ) {
					const next = down ? [i * 2 + 1, i * 2 + 2].filter( child => child < heap.length ).sort( ( a, b ) => heap[a][0] - heap[b][0] )[0] : ( i - 1 ) >> 1
					if ( next === undefined || next < 0 || ( down ? heap[i][0] <= heap[next][0] : heap[next][0] <= heap[i][0] ) ) return
					[heap[i], heap[next]] = [heap[next], heap[i]]
					i = next
				}
			}
			while ( heap.length ) {
				const [reached, node] = heap[0]
				const last = heap.pop()
				if ( heap.length ) {
					heap[0] = last
					sift( 0, true )
				}
				if ( reached > spent.get( node ) ) continue
				if ( arrived( node ) ) {
					const way = [node]
					while ( cameFrom.has( way[0] ) ) way.unshift( cameFrom.get( way[0] ) )
					return way
				}
				for ( const [next, length] of links[node] ) {
					const total = reached + cost( node, next, length )
					if ( total < ( spent.get( next ) ?? Infinity ) ) {
						spent.set( next, total )
						cameFrom.set( next, node )
						heap.push( [total, next] )
						sift( heap.length - 1, false )
					}
				}
			}
			return null
		},
	}
}

/**
 * The far rice seen from above, as a texture the water wears under it. Rice that is planted
 * thin lets the water show between its tufts, and the plain must not pale where the stalks
 * are few. R is how much of the water the canopy hides: nothing under the paddies that keep
 * every stalk, most of it far out. G is the ripeness of the paddy and B its shade.
 */
export function createCanopy( paddies ) {
	const size = CANOPY_SIZE
	const scale = size / ( LAND_REACH * 2 )
	const toTexel = value => ( value + LAND_REACH ) * scale
	const painted = new Uint8Array( size * size * 4 )
	for ( const { x, z, width, height, thinning, darkness, ripeness } of paddies ) {
		const hides = ( 1 - thinning ** -1.5 ) * 0.9
		if ( hides === 0 ) continue
		const [x0, x1, z0, z1] = [x - width / 2, x + width / 2, z - height / 2, z + height / 2].map( toTexel )
		for ( let row = Math.max( 0, Math.floor( z0 ) ); row < Math.min( size, z1 ); row++ ) {
			for ( let column = Math.max( 0, Math.floor( x0 ) ); column < Math.min( size, x1 ); column++ ) {
				// The share of the texel the paddy covers: the canals between paddies stay water.
				const share = ( Math.min( x1, column + 1 ) - Math.max( x0, column ) ) * ( Math.min( z1, row + 1 ) - Math.max( z0, row ) )
				const i = ( row * size + column ) * 4
				painted[i] = share * hides * 255
				painted[i + 1] = ( ripeness / MAX_RIPENESS * 0.5 + 0.5 ) * 255
				painted[i + 2] = darkness / MAX_DARKNESS * 255
			}
		}
	}

	const texture = new DataTexture( painted, size, size )
	texture.magFilter = LinearFilter
	texture.minFilter = LinearMipmapLinearFilter
	texture.generateMipmaps = true
	texture.needsUpdate = true
	return { texture, extent: LAND_REACH * 2, dispose: () => texture.dispose() }
}

/**
 * The ground the village takes from the plain, as a texture over the whole of it: 1 where a
 * mound or a lane lies, 0 where the rice may grow. `ground.covers( point )` is that, as a
 * node, at the x and z of a world position: the bunds and the canopy of the rice keep off
 * what it covers. `ground.isTaken( x, z )` is the same on the CPU, for the planting, which
 * leaves out the stalks that would stand there. `ground.take( claims )` paints the texture
 * anew. A claim is `{ area }`, a closed outline of [x, z] points, or `{ path, radius }`, the
 * ground within `radius` of a line through [x, z] points. All of it is in world units.
 */
export function createGround() {
	const size = GROUND_SIZE
	const extent = LAND_REACH * 2
	const scale = size / extent
	const toTexel = ( [x, z] ) => [( x + LAND_REACH ) * scale, ( z + LAND_REACH ) * scale]
	const taken = new Uint8Array( size * size )
	const texture = new DataTexture( taken, size, size, RedFormat )
	texture.magFilter = texture.minFilter = LinearFilter
	texture.needsUpdate = true

	// Every texel whose middle is inside the outline, row by row.
	const fill = outline => {
		const rows = outline.map( point => point[1] )
		for ( let row = Math.max( 0, Math.floor( Math.min( ...rows ) ) ); row <= Math.min( size - 1, Math.max( ...rows ) ); row++ ) {
			const y = row + 0.5
			const crossings = []
			outline.forEach( ( [x0, y0], i ) => {
				const [x1, y1] = outline[( i + 1 ) % outline.length]
				if ( ( y0 <= y ) !== ( y1 <= y ) ) crossings.push( x0 + ( y - y0 ) / ( y1 - y0 ) * ( x1 - x0 ) )
			} )
			crossings.sort( ( a, b ) => a - b )
			for ( let i = 0; i + 1 < crossings.length; i += 2 ) {
				for ( let column = Math.max( 0, Math.ceil( crossings[i] - 0.5 ) ); column <= Math.min( size - 1, crossings[i + 1] - 0.5 ); column++ ) taken[row * size + column] = 255
			}
		}
	}
	// Every texel within `radius` of the segment from a to b.
	const stroke = ( [ax, ay], [bx, by], radius ) => {
		const abx = bx - ax
		const aby = by - ay
		const lengthSq = Math.max( abx * abx + aby * aby, 0.0001 )
		const radiusSq = radius * radius
		for ( let row = Math.max( 0, Math.floor( Math.min( ay, by ) - radius ) ); row <= Math.min( size - 1, Math.max( ay, by ) + radius ); row++ ) {
			const py = row + 0.5
			for ( let column = Math.max( 0, Math.floor( Math.min( ax, bx ) - radius ) ); column <= Math.min( size - 1, Math.max( ax, bx ) + radius ); column++ ) {
				const px = column + 0.5
				const along = Math.min( 1, Math.max( 0, ( ( px - ax ) * abx + ( py - ay ) * aby ) / lengthSq ) )
				const dx = px - ax - abx * along
				const dy = py - ay - aby * along
				if ( dx * dx + dy * dy < radiusSq ) taken[row * size + column] = 255
			}
		}
	}

	return {
		texture,
		take( claims ) {
			taken.fill( 0 )
			for ( const { area, path, radius } of claims ) {
				if ( area ) fill( area.map( toTexel ) )
				else path.map( toTexel ).forEach( ( point, i, points ) => i && stroke( points[i - 1], point, radius * scale ) )
			}
			texture.needsUpdate = true
		},
		isTaken: ( x, z ) => taken[Math.floor( ( z + LAND_REACH ) * scale ) * size + Math.floor( ( x + LAND_REACH ) * scale )] > 0,
		// The texture is filtered: its edge is a soft step half a texel wide.
		covers: point => smoothstep( 0.35, 0.65, sampled( texture, point.div( extent ).add( 0.5 ) ).r ),
		dispose: () => texture.dispose(),
	}
}
