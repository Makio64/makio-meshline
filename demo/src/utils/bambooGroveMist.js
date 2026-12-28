/**
 * The mist of the bamboo grove, not a part of the MeshLine lesson: pale air with a low sun in it,
 * and thick banks that drift along the ground.
 */
import { cameraPosition, cameraProjectionMatrix, cameraWorldMatrix, color, dot, exp, float, Fn, length, max, min, mix, output, positionView, positionWorldDirection, pow3, screenUV, select, smoothstep, texture, vec2, vec4 } from 'three/tsl'
import { DataTexture, LinearFilter, MathUtils, RepeatWrapping, RGBAFormat, UnsignedByteType } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'

export const SUNLIGHT = color( 0xFFE4A0 )
const CANOPY_LIGHT = color( 0x9DBE86 )
const LOW_LIGHT = color( 0xC8DEC9 )
const SHADE = color( 0x5F8A72 )

// How much of what is behind it the air hides per meter, and where it starts.
const AIR_DENSITY = 0.05
const AIR_START = 5

// The same per meter for the mist right on the ground, how high its thin and its thick banks reach,
// where a look from above gets lost in it, and how far it is drawn.
const MIST_DENSITY = 9
const MIST_LOW = 1.1
const MIST_HIGH = 2
const MIST_SURFACE = 0.95
const MIST_REACH = 40
// Its lit and shaded sides, across the light and looking into the sun.
const MIST_LIT = [color( 0xC4DCC6 ), color( 0xFFF4D2 )]
const MIST_SHADED = [color( 0x8FB3A2 ), color( 0xD9CFA0 )]

// The color of the air along a direction: pale near the ground, green up in the canopy, and bright
// around the sun.
const airAlong = ( direction, sun ) => {
	const facing = max( dot( direction, sun ), 0 ).toVar()
	const green = mix( SHADE, CANOPY_LIGHT, smoothstep( -0.12, 0.62, direction.y ) )
	const air = mix( green, LOW_LIGHT, exp( max( direction.y, 0 ).mul( -8 ) ) )
	return air.add( SUNLIGHT.mul( facing.pow( 8 ).mul( 0.26 ).add( facing.pow( 120 ).mul( 0.6 ) ) ) )
}

// Banks of mist on a tile that repeats: in r how thick they are, in g and b which way that rises.
function paintBanks() {
	const size = 128
	// Half a million sines add up here, so they come from a table: x, z and the phases are in turns.
	const sines = Float32Array.from( { length: 4096 }, ( _, i ) => Math.sin( i / 4096 * Math.PI * 2 ) )
	const sine = turns => sines[Math.round( turns * 4096 ) & 4095]
	const waves = Array.from( { length: 34 }, ( _, i ) => {
		const angle = i * 2.39996
		const reach = 1 + 6 * ( i / 34 ) ** 1.3
		const [x, z] = [Math.round( Math.cos( angle ) * reach ), Math.round( Math.sin( angle ) * reach )]
		return { x, z, phase: i * 0.27, height: Math.hypot( x, z ) ** -1.25 }
	} ).filter( ( { x, z } ) => x || z )
	const heights = new Float32Array( size * size )
	for ( let j = 0; j < size; j++ ) {
		for ( let i = 0; i < size; i++ ) {
			const [u, v] = [i / size, j / size]
			// Bent by slower waves, the banks draw out into wisps.
			const x = u + 0.08 * sine( v * 2 + 0.16 ) + 0.038 * sine( v * 3 - u + 0.64 )
			const z = v + 0.08 * sine( u * 2 + 0.32 ) + 0.038 * sine( u * 3 + v )
			let sum = 0
			for ( const wave of waves ) sum += sine( wave.x * x + wave.z * z + wave.phase ) * wave.height
			heights[j * size + i] = sum
		}
	}
	const spread = Math.sqrt( heights.reduce( ( total, h ) => total + h * h, 0 ) / heights.length )
	const thick = heights.map( h => MathUtils.smoothstep( h / spread, -1.5, 2 ) )
	const at = ( i, j ) => thick[( ( j + size ) % size ) * size + ( i + size ) % size]
	const texels = new Uint8Array( size * size * 4 )
	for ( let j = 0; j < size; j++ ) {
		for ( let i = 0; i < size; i++ ) {
			const slope = d => 127.5 + 127.5 * MathUtils.clamp( d * 6, -1, 1 )
			texels.set( [at( i, j ) * 255, slope( at( i + 1, j ) - at( i - 1, j ) ), slope( at( i, j + 1 ) - at( i, j - 1 ) ), 255], ( j * size + i ) * 4 )
		}
	}
	const banks = stage3d.own( new DataTexture( texels, size, size, RGBAFormat, UnsignedByteType ) )
	banks.wrapS = banks.wrapT = RepeatWrapping
	banks.minFilter = banks.magFilter = LinearFilter
	banks.needsUpdate = true
	return banks
}

// The mist on the ground along a line of sight: its light in rgb, how much shows through it in a.
// It is thick enough to show a surface, so the bank where the look gets there stands for them all.
function groundMist( sun, time ) {
	const banks = texture( paintBanks() )

	return Fn( ( [sight, reach, air] ) => {
		const way = sight.div( reach ).toVar()
		const end = min( reach, MIST_REACH ).toVar()
		// How far off that is, about. Never infinite, so that nothing jumps at the horizon.
		const surface = max( cameraPosition.y.sub( MIST_SURFACE ), 0.6 ).div( way.y.abs().add( 0.02 ) ).toVar()
		const at = cameraPosition.xz.add( way.xz.mul( min( surface, end ) ) ).add( vec2( 0.22, 0.09 ).mul( time ) )
		// The farther, the more banks the look goes through, which evens them out.
		const bank = mix( vec4( 0.5 ), banks.sample( at.mul( vec2( 1, 1.5 ) ).div( 15 ) ).level( 0 ), exp( surface.mul( -0.15 ) ) ).toVar()

		// Thickest on the ground, it thins out to nothing at its top: the mean of a cube along the way.
		const top = mix( MIST_LOW, MIST_HIGH, bank.r ).toVar()
		const down = way.y.lessThan( 0 ).toVar()
		const edge = top.sub( cameraPosition.y ).div( select( down, min( way.y, -1e-3 ), max( way.y, 1e-3 ) ) ).clamp( 0, end ).toVar()
		const ends = select( down, vec2( edge, end ), vec2( 0, edge ) ).toVar()
		const levels = ends.mul( way.y ).add( cameraPosition.y ).div( top ).oneMinus().clamp().toVar()
		const through = levels.x.add( levels.y ).mul( levels.dot( levels ) ).mul( ends.y.sub( ends.x ) ).mul( MIST_DENSITY / 4 )
		const shows = exp( through.negate() ).toVar()

		const facing = pow3( max( dot( way, sun ), 0 ) ).toVar()
		const light = smoothstep( -0.3, 0.7, bank.gb.mul( 2 ).sub( 1 ).dot( sun.xz ) ).oneMinus()
		const near = mix( mix( ...MIST_SHADED, facing ), mix( ...MIST_LIT, facing ), light )
		// Far away it fades into the air.
		const faded = exp( max( min( surface, end ).sub( 2 ), 0 ).mul( -0.08 ) ).oneMinus()
		return vec4( mix( near, air, faded ).mul( shows.oneMinus() ), shows )
	} )
}

/**
 * Fills the scene with mist, lit by a sun in the direction of the `sun` uniform. The banks on the
 * ground drift with `time`. Returns the color of the air behind the pixel being drawn, for what
 * mirrors it.
 */
export function fillWithMist( sun, time ) {
	const { scene } = stage3d
	const mistAlong = groundMist( sun, time )

	scene.backgroundNode = Fn( () => {
		const direction = positionWorldDirection.normalize().toVar()
		const air = airAlong( direction, sun ).toVar()
		const mist = mistAlong( direction.mul( 100 ), float( 100 ), air )
		return vec4( air.mul( mist.a ).add( mist.rgb ), 1 )
	} )()

	// What this pixel looks along, one meter deep.
	const flat = screenUV.mul( 2 ).sub( 1 ).div( vec2( cameraProjectionMatrix.element( 0 ).x, cameraProjectionMatrix.element( 1 ).y.negate() ) )
	const sight = cameraWorldMatrix.mul( vec4( flat, -1, 0 ) ).xyz.mul( positionView.z.negate() ).toVar()
	const distance = length( sight ).toVar()
	const air = airAlong( sight.div( distance ), sun ).toVar()
	// The air is clearer up in the leaves.
	const clear = mix( 1, 0.55, smoothstep( 1, 11, cameraPosition.y.add( sight.y ) ) )
	const hidden = exp( max( distance.sub( AIR_START ), 0 ).mul( clear ).mul( -AIR_DENSITY ) ).oneMinus()
	const mist = mistAlong( sight, distance, air ).toVar()
	scene.fogNode = vec4( mix( output.rgb, air, hidden ).mul( mist.a ).add( mist.rgb ), output.a )
	return air
}
