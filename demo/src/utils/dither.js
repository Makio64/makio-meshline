import { Fn, interleavedGradientNoise, screenCoordinate, vec2 } from 'three/tsl'

/**
 * Breaks the banding of a soft gradient on an 8-bit screen: a linear colour gets about one
 * step of the screen's sRGB of noise, from two interleaved gradient noises so it averages out.
 */
export const dither = Fn( ( [color] ) => {
	const noise = interleavedGradientNoise( screenCoordinate.xy ).add( interleavedGradientNoise( screenCoordinate.xy.add( vec2( 47, 17 ) ) ) ).sub( 1 )
	return color.max( 0 ).pow( 1 / 2.2 ).add( noise.div( 255 ) ).max( 0 ).pow( 2.2 )
} )
