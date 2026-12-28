/** Light of the Wind Tunnel's smoke: a coarse volume of the glow its trails give off around the car, gathered by compute every frame. None of it is MeshLine API. */
import { atomicAdd, clamp, float, Fn, If, instanceIndex, int, ivec2, ivec3, length, localId, Loop, max, min, smoothstep, storage, texture, texture3D, textureStore, uint, vec2, vec3, vec4, workgroupArray, workgroupBarrier, workgroupId } from 'three/tsl'
import { HalfFloatType, Storage3DTexture, StorageBufferAttribute, StorageTexture } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile } from '@/makio/utils/detect'

// The box around the car that holds the light, in metres, and its cells: about 6 cm each (coarser on mobile).
const MIN = [-1.6, 0, -3.2]
const MAX = [1.6, 1.92, 3.2]
const CELLS = isMobile ? [40, 24, 80] : [52, 32, 104]
const CELL_COUNT = CELLS[0] * CELLS[1] * CELLS[2]
const SIZE = MAX.map( ( high, axis ) => high - MIN[axis] )
const INV_SIZE = SIZE.map( size => 1 / size )
// Atomics only add integers, so the light is summed in fixed point.
const SCALE = 4096
// A 1 2 1 binomial on each axis: the light of a cell spreads over its neighbours, as a glow does.
const SPREAD = [1, 2, 1]
// Samples a ray takes through the box when it gathers the light the air scatters.
const RAY_STEPS = isMobile ? 10 : 16
const INV_RAY_STEPS = 1 / RAY_STEPS
// The floor under the box gets a map of its own: each column of cells summed, the smoke near the floor
// counting most (e times less every POOL_RISE metres up), then spread POOL_SPREAD metres (a Gaussian's
// sigma) around, as the light of smoke a little way up spreads before it lands.
const POOL_RISE = 0.35
const POOL_SPREAD = 0.2
// How much of the box's width (x) and length (z) the pool takes to fade out at each side: about 40 cm and 1 m.
const FLOOR_FADE = [0.12, 0.15]
const FLOOR_CELLS = CELLS[0] * CELLS[2]
const COLUMN_CELLS = Math.min( CELLS[1], Math.ceil( POOL_RISE * 4 / ( SIZE[1] / CELLS[1] ) ) )
const COLUMN_STEP = -SIZE[1] / CELLS[1] / POOL_RISE
const COLUMN_START_WEIGHT = Math.exp( 0.5 * COLUMN_STEP ) / SCALE
const COLUMN_DECAY = Math.exp( COLUMN_STEP )
const SIGMA = POOL_SPREAD / ( SIZE[0] / CELLS[0] )
const RADIUS = Math.ceil( SIGMA * 2.5 )
const SPREAD_WEIGHTS = Array.from( { length: RADIUS + 1 }, ( _, k ) => Math.exp( -0.5 * ( k / SIGMA ) ** 2 ) )
const INV_SPREAD_TOTAL = 1 / ( SPREAD_WEIGHTS[0] + 2 * SPREAD_WEIGHTS.slice( 1 ).reduce( ( sum, weight ) => sum + weight, 0 ) )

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

	// Cooperative 4x4x4 workgroup shared-memory tile blur: load the 6x6x6 neighborhood (216 cells) once
	// per workgroup (~3.4 global loads/thread vs 81), then evaluate the [1, 2, 1]^3 stencil from shared memory.
	const resolveTile = workgroupArray( 'vec3', 216 )
	const resolve = stage3d.own( Fn( () => {
		const lx = int( localId.x ).toConst()
		const ly = int( localId.y ).toConst()
		const lz = int( localId.z ).toConst()
		const t = lz.mul( int( 16 ) ).add( ly.mul( int( 4 ) ) ).add( lx ).toConst()
		const bx = int( workgroupId.x ).mul( int( 4 ) ).toConst()
		const by = int( workgroupId.y ).mul( int( 4 ) ).toConst()
		const bz = int( workgroupId.z ).mul( int( 4 ) ).toConst()

		for ( let pass = 0; pass < 4; pass++ ) {
			const idx = t.add( int( pass * 64 ) ).toConst()
			const load = () => {
				const tx = idx.mod( int( 6 ) ).toConst()
				const ty = idx.div( int( 6 ) ).mod( int( 6 ) ).toConst()
				const tz = idx.div( int( 36 ) ).toConst()
				const gx = clamp( bx.add( tx ).sub( int( 1 ) ), int( 0 ), int( CELLS[0] - 1 ) )
				const gy = clamp( by.add( ty ).sub( int( 1 ) ), int( 0 ), int( CELLS[1] - 1 ) )
				const gz = clamp( bz.add( tz ).sub( int( 1 ) ), int( 0 ), int( CELLS[2] - 1 ) )
				const gIdx = uint( cellIndex( gx, gy, gz ) ).mul( uint( 3 ) ).toConst()
				resolveTile.element( idx ).assign( vec3( float( summed.element( gIdx ) ), float( summed.element( gIdx.add( uint( 1 ) ) ) ), float( summed.element( gIdx.add( uint( 2 ) ) ) ) ).div( SCALE ) )
			}
			if ( pass < 3 ) load()
			else If( idx.lessThan( int( 216 ) ), load )
		}
		workgroupBarrier()

		const x = bx.add( lx ).toConst()
		const y = by.add( ly ).toConst()
		const z = bz.add( lz ).toConst()
		If( x.lessThan( int( CELLS[0] ) ).and( y.lessThan( int( CELLS[1] ) ) ).and( z.lessThan( int( CELLS[2] ) ) ), () => {
			const cx = lx.add( int( 1 ) ).toConst()
			const cy = ly.add( int( 1 ) ).toConst()
			const cz = lz.add( int( 1 ) ).toConst()
			const light = vec3( 0 ).toVar()
			for ( const dz of [-1, 0, 1] ) {
				const zBase = ( dz === 0 ? cz : cz.add( int( dz ) ) ).mul( int( 36 ) ).toConst()
				for ( const dy of [-1, 0, 1] ) {
					const yzBase = zBase.add( ( dy === 0 ? cy : cy.add( int( dy ) ) ).mul( int( 6 ) ) ).toConst()
					for ( const dx of [-1, 0, 1] ) {
						const tileIdx = dx === 0 ? yzBase.add( cx ) : yzBase.add( cx.add( int( dx ) ) )
						const weight = SPREAD[dx + 1] * SPREAD[dy + 1] * SPREAD[dz + 1] / 64
						light.addAssign( resolveTile.element( tileIdx ).mul( weight ) )
					}
				}
			}
			const uvw = vec3( float( x ), float( y ), float( z ) ).add( 0.5 ).div( vec3( ...CELLS ) )
			const walls = smoothstep( 0, 0.04, uvw ).mul( smoothstep( 1, 0.96, uvw ) )
			textureStore( volume, ivec3( x, y, z ), vec4( light.mul( walls.x.mul( walls.y ).mul( walls.z ) ), 1 ) )
		} )
	} )().computeKernel( [4, 4, 4] ) )
	resolve.dispatchSize = [Math.ceil( CELLS[0] / 4 ), Math.ceil( CELLS[1] / 4 ), Math.ceil( CELLS[2] / 4 )]

	// The floor's map: one thread per column of cells sums it, then two passes spread it along x, then z.
	const columns = storage( stage3d.own( new StorageBufferAttribute( new Float32Array( FLOOR_CELLS * 4 ), 4 ) ), 'vec4', FLOOR_CELLS )
	const spreadX = storage( stage3d.own( new StorageBufferAttribute( new Float32Array( FLOOR_CELLS * 4 ), 4 ) ), 'vec4', FLOOR_CELLS )
	const pool = stage3d.own( new StorageTexture( CELLS[0], CELLS[2] ) )
	pool.type = HalfFloatType

	const column = stage3d.own( Fn( () => {
		const x = int( instanceIndex.mod( CELLS[0] ) ).toVar()
		const z = int( instanceIndex.div( CELLS[0] ) ).toVar()
		const light = vec3( 0 ).toVar()
		const weight = float( COLUMN_START_WEIGHT ).toVar()
		Loop( COLUMN_CELLS, ( { i } ) => {
			const index = uint( cellIndex( x, i, z ) ).mul( 3 ).toVar()
			light.addAssign( vec3( float( summed.element( index ) ), float( summed.element( index.add( 1 ) ) ), float( summed.element( index.add( 2 ) ) ) ).mul( weight ) )
			weight.mulAssign( COLUMN_DECAY )
		} )
		columns.element( instanceIndex ).assign( vec4( light, 0 ) )
	} )().compute( FLOOR_CELLS ) )

	// One thread per floor cell: the Gaussian along one axis, whose cells lie `stride` apart. Cells past the
	// edge of the map count as dark, so the pool fades out there instead of smearing the last row.
	const spread = ( read, along, cells, stride, write ) => stage3d.own( Fn( () => {
		const at = along().toVar()
		const base = int( instanceIndex ).toConst()
		const light = read.element( base ).mul( SPREAD_WEIGHTS[0] ).toVar()
		for ( let k = 1; k <= RADIUS; k++ ) {
			const weight = SPREAD_WEIGHTS[k]
			const offset = k * stride
			If( at.add( k ).lessThan( cells ), () => {
				light.addAssign( read.element( base.add( offset ) ).mul( weight ) )
			} )
			If( at.sub( k ).greaterThanEqual( 0 ), () => {
				light.addAssign( read.element( base.sub( offset ) ).mul( weight ) )
			} )
		}
		write( light.mul( INV_SPREAD_TOTAL ) )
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
	const inBox = position => position.sub( vec3( ...MIN ) ).mul( vec3( ...INV_SIZE ) )
	// The light at a point of the box. Plain level reads: the rays of `along` take them where pixels part ways.
	const read = uvw => texture3D( volume, uvw ).level( 0 ).rgb

	return {
		passes: [resolve, column, alongX, alongZ, clear],

		/** Inside a compute kernel: add `light`, a non-negative colour, to the cell at `position`. */
		add( position, light ) {
			const cell = position.sub( vec3( ...MIN ) ).mul( vec3( ...INV_SIZE ) ).mul( vec3( ...CELLS ) ).floor().toVar()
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
				const step = delta.mul( span.mul( INV_RAY_STEPS ) ).toVar()
				const samplePos = origin.add( delta.mul( start ) ).add( step.mul( jitter ) ).toVar()
				Loop( RAY_STEPS, () => {
					light.addAssign( read( samplePos ) )
					samplePos.addAssign( step )
				} )
			} )
			return light.mul( span.mul( length( to.sub( from ) ) ).mul( INV_RAY_STEPS ) )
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
