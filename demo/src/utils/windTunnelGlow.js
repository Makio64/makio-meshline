/** Light of the Wind Tunnel's smoke: a coarse volume of the glow its trails give off around the car, gathered by compute every frame. None of it is MeshLine API. */
import { atomicAdd, exp, float, Fn, If, instanceIndex, int, ivec2, ivec3, length, Loop, max, min, smoothstep, storage, texture, texture3D, textureStore, uint, vec2, vec3, vec4 } from 'three/tsl'
import { HalfFloatType, Storage3DTexture, StorageBufferAttribute, StorageTexture } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'

// The box around the car that holds the light, in metres, and its cells: about 6 cm each.
const MIN = [-1.6, 0, -3.2]
const MAX = [1.6, 1.92, 3.2]
const CELLS = [52, 32, 104]
const CELL_COUNT = CELLS[0] * CELLS[1] * CELLS[2]
const SIZE = MAX.map( ( high, axis ) => high - MIN[axis] )
// Atomics only add integers, so the light is summed in fixed point.
const SCALE = 4096
// A 1 2 1 binomial on each axis: the light of a cell spreads over its neighbours, as a glow does.
const SPREAD = [1, 2, 1]
// Samples a ray takes through the box when it gathers the light the air scatters.
const RAY_STEPS = 16
// The floor under the box gets a map of its own: each column of cells summed, the smoke near the floor
// counting most (e times less every POOL_RISE metres up), then spread POOL_SPREAD metres (a Gaussian's
// sigma) around, as the light of smoke a little way up spreads before it lands.
const POOL_RISE = 0.35
const POOL_SPREAD = 0.2
// How much of the box's width (x) and length (z) the pool takes to fade out at each side: about 40 cm and 1 m.
const FLOOR_FADE = [0.12, 0.15]
const FLOOR_CELLS = CELLS[0] * CELLS[2]
const COLUMN_CELLS = Math.min( CELLS[1], Math.ceil( POOL_RISE * 4 / ( SIZE[1] / CELLS[1] ) ) )
const SIGMA = POOL_SPREAD / ( SIZE[0] / CELLS[0] )
const RADIUS = Math.ceil( SIGMA * 2.5 )
const SPREAD_TOTAL = Array.from( { length: RADIUS * 2 + 1 }, ( _, k ) => Math.exp( -0.5 * ( ( k - RADIUS ) / SIGMA ) ** 2 ) ).reduce( ( sum, weight ) => sum + weight )

/**
 * The glow of the smoke around the car. Call `add( position, light )` from a compute kernel for each
 * sample of smoke, run `passes` after it, and read the light around any point with `gather( position )`,
 * the light the air scatters along a ray with `along( from, to, jitter )`, or the light on the floor
 * with `floor( position )`.
 *
 * Returns `{ add, passes, gather, along, floor }`.
 */
export function createSmokeGlow() {
	const sums = stage3d.own( new StorageBufferAttribute( new Uint32Array( CELL_COUNT * 3 ), 1 ) )
	const adding = storage( sums, 'uint', CELL_COUNT * 3 ).toAtomic()
	const summed = storage( sums, 'uint', CELL_COUNT * 3 )

	const volume = stage3d.own( new Storage3DTexture( ...CELLS ) )
	volume.type = HalfFloatType

	const cellIndex = ( x, y, z ) => z.mul( CELLS[0] * CELLS[1] ).add( y.mul( CELLS[0] ) ).add( x )

	// One thread per cell: blur the sums into the volume, fading out towards the walls of the box, so that
	// what reads it never sees where the box ends.
	const resolve = stage3d.own( Fn( () => {
		const x = int( instanceIndex.mod( CELLS[0] ) ).toVar()
		const y = int( instanceIndex.div( CELLS[0] ).mod( CELLS[1] ) ).toVar()
		const z = int( instanceIndex.div( CELLS[0] * CELLS[1] ) ).toVar()
		const near = ( value, offset, cells ) => max( min( value.add( offset ), int( cells - 1 ) ), int( 0 ) )

		const light = vec3( 0 ).toVar()
		for ( const dz of [-1, 0, 1] ) {
			for ( const dy of [-1, 0, 1] ) {
				for ( const dx of [-1, 0, 1] ) {
					const index = uint( cellIndex( near( x, dx, CELLS[0] ), near( y, dy, CELLS[1] ), near( z, dz, CELLS[2] ) ) ).mul( 3 ).toVar()
					const weight = SPREAD[dx + 1] * SPREAD[dy + 1] * SPREAD[dz + 1] / ( 64 * SCALE )
					light.addAssign( vec3( float( summed.element( index ) ), float( summed.element( index.add( 1 ) ) ), float( summed.element( index.add( 2 ) ) ) ).mul( weight ) )
				}
			}
		}
		const uvw = vec3( float( x ), float( y ), float( z ) ).add( 0.5 ).div( vec3( ...CELLS ) )
		const walls = smoothstep( 0, 0.04, uvw ).mul( smoothstep( 1, 0.96, uvw ) )
		textureStore( volume, ivec3( x, y, z ), vec4( light.mul( walls.x.mul( walls.y ).mul( walls.z ) ), 1 ) )
	} )().compute( CELL_COUNT ) )

	// The floor's map: one thread per column of cells sums it, then two passes spread it along x, then z.
	const columns = storage( stage3d.own( new StorageBufferAttribute( new Float32Array( FLOOR_CELLS * 4 ), 4 ) ), 'vec4', FLOOR_CELLS )
	const spreadX = storage( stage3d.own( new StorageBufferAttribute( new Float32Array( FLOOR_CELLS * 4 ), 4 ) ), 'vec4', FLOOR_CELLS )
	const pool = stage3d.own( new StorageTexture( CELLS[0], CELLS[2] ) )
	pool.type = HalfFloatType

	const column = stage3d.own( Fn( () => {
		const x = int( instanceIndex.mod( CELLS[0] ) ).toVar()
		const z = int( instanceIndex.div( CELLS[0] ) ).toVar()
		const light = vec3( 0 ).toVar()
		Loop( COLUMN_CELLS, ( { i } ) => {
			const index = uint( cellIndex( x, i, z ) ).mul( 3 ).toVar()
			const weight = exp( float( i ).add( 0.5 ).mul( -SIZE[1] / CELLS[1] / POOL_RISE ) ).div( SCALE )
			light.addAssign( vec3( float( summed.element( index ) ), float( summed.element( index.add( 1 ) ) ), float( summed.element( index.add( 2 ) ) ) ).mul( weight ) )
		} )
		columns.element( instanceIndex ).assign( vec4( light, 0 ) )
	} )().compute( FLOOR_CELLS ) )

	// One thread per floor cell: the Gaussian along one axis, whose cells lie `stride` apart. Cells past the
	// edge of the map count as dark, so the pool fades out there instead of smearing the last row.
	const spread = ( read, along, cells, stride, write ) => stage3d.own( Fn( () => {
		const at = along().toVar()
		const light = vec4( 0 ).toVar()
		Loop( { start: -RADIUS, end: RADIUS + 1 }, ( { i } ) => {
			If( at.add( i ).greaterThanEqual( 0 ).and( at.add( i ).lessThan( cells ) ), () => {
				const weight = exp( float( i ).mul( float( i ) ).mul( -0.5 / ( SIGMA * SIGMA ) ) )
				light.addAssign( read.element( int( instanceIndex ).add( i.mul( stride ) ) ).mul( weight ) )
			} )
		} )
		write( light.div( SPREAD_TOTAL ) )
	} )().compute( FLOOR_CELLS ) )
	const alongX = spread( columns, () => int( instanceIndex.mod( CELLS[0] ) ), CELLS[0], 1, light => spreadX.element( instanceIndex ).assign( light ) )
	const alongZ = spread( spreadX, () => int( instanceIndex.div( CELLS[0] ) ), CELLS[2], CELLS[0], light => {
		textureStore( pool, ivec2( int( instanceIndex.mod( CELLS[0] ) ), int( instanceIndex.div( CELLS[0] ) ) ), vec4( light.rgb, 1 ) )
	} )

	// Emptied in a pass of its own: the passes above still read every cell.
	const clear = stage3d.own( Fn( () => {
		const index = instanceIndex.mul( 3 )
		for ( let channel = 0; channel < 3; channel++ ) summed.element( index.add( channel ) ).assign( 0 )
	} )().compute( CELL_COUNT ) )

	// Where `position` falls in the box, from 0 to 1 on each axis.
	const inBox = position => position.sub( vec3( ...MIN ) ).div( vec3( ...SIZE ) )
	// The light at a point of the box. Plain level reads: the rays of `along` take them where pixels part ways.
	const read = uvw => texture3D( volume, uvw ).level( 0 ).rgb

	return {
		passes: [resolve, column, alongX, alongZ, clear],

		/** Inside a compute kernel: add `light`, a non-negative colour, to the cell at `position`. */
		add( position, light ) {
			const cell = position.sub( vec3( ...MIN ) ).div( vec3( ...SIZE ) ).mul( vec3( ...CELLS ) ).floor().toVar()
			const inside = cell.x.greaterThanEqual( 0 ).and( cell.y.greaterThanEqual( 0 ) ).and( cell.z.greaterThanEqual( 0 ) )
				.and( cell.x.lessThan( CELLS[0] ) ).and( cell.y.lessThan( CELLS[1] ) ).and( cell.z.lessThan( CELLS[2] ) )
			If( inside, () => {
				const index = uint( cellIndex( uint( cell.x ), uint( cell.y ), uint( cell.z ) ) ).mul( 3 ).toVar()
				const fixed = light.mul( SCALE ).toVar()
				atomicAdd( adding.element( index ), uint( fixed.x ) )
				atomicAdd( adding.element( index.add( 1 ) ), uint( fixed.y ) )
				atomicAdd( adding.element( index.add( 2 ) ), uint( fixed.z ) )
			} )
		},

		/** The light around `position`. */
		gather: position => read( inBox( position ) ),

		/**
		 * The light the air scatters towards `from` along the segment to `to`: the glow summed over the part
		 * of it inside the box. `jitter`, between 0 and 1, shifts the samples along it, so they blend instead of banding.
		 */
		along( from, to, jitter ) {
			// In the box's own measure, where it spans 0 to 1 on each axis.
			const origin = inBox( from ).toVar()
			const delta = inBox( to ).sub( origin ).toVar()
			// Where the segment enters and leaves the box, as fractions of it. A ray along an axis divides by a tiny number, never by 0.
			const safe = delta.abs().max( 1e-6 ).mul( delta.sign().add( 0.1 ).sign() )
			const near = origin.negate().div( safe ).toVar()
			const far = origin.oneMinus().div( safe ).toVar()
			const enter = min( near, far ).toVar()
			const leave = max( near, far ).toVar()
			const start = max( max( enter.x, enter.y ), max( enter.z, 0 ) ).toVar()
			const span = min( min( leave.x, leave.y ), min( leave.z, 1 ) ).sub( start ).max( 0 ).toVar()

			const light = vec3( 0 ).toVar()
			If( span.greaterThan( 0 ), () => {
				const first = origin.add( delta.mul( start.add( span.mul( jitter ).div( RAY_STEPS ) ) ) ).toVar()
				const step = delta.mul( span.div( RAY_STEPS ) ).toVar()
				Loop( RAY_STEPS, ( { i } ) => {
					light.addAssign( read( first.add( step.mul( float( i ) ) ) ) )
				} )
			} )
			return light.mul( span.mul( length( to.sub( from ) ) ).div( RAY_STEPS ) )
		},

		/** The light the smoke throws on the floor at `position`, brightest under the smoke that flies lowest. */
		floor( position ) {
			const uv = vec2( position.x, position.z ).sub( vec2( MIN[0], MIN[2] ) ).div( vec2( SIZE[0], SIZE[2] ) ).toVar()
			// The smoke beyond the box lights nothing, so the pool fades out over the last FLOOR_FADE of each side: a
			// short fade would draw the edge of the box on the floor, along the sills and behind the tail.
			const fade = ( t, margin ) => smoothstep( 0, margin, t ).mul( smoothstep( 1, 1 - margin, t ) )
			return texture( pool, uv ).rgb.mul( fade( uv.x, FLOOR_FADE[0] ) ).mul( fade( uv.y, FLOOR_FADE[1] ) )
		},
	}
}
