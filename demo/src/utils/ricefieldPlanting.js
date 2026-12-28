/**
 * Ricefield planting: where every stalk of a planting stands, how tall it grows and what it
 * is tinted, as the two storage buffers an instanced line and a compute pass share.
 * Whatever a stalk keeps for good is worked out here, once, on the CPU: its place in the
 * patchwork of greens and golds, the brush stroke it stands in. The vertex shader only reads it.
 * A planting is planted anew when land changes hands: only the stalks that stand off the land
 * go into the buffers, so none is drawn for nothing.
 * None of it is MeshLine API: the demo draws what is planted.
 */
import { StorageInstancedBufferAttribute } from 'three/webgpu'

import { isMobile } from '@/makio/utils/detect'
import random from '@/makio/utils/random'
import { FIELD_HEIGHT, FIELD_WIDTH } from '@/utils/ricefieldLand'

export const STALK_HEIGHT = 3
const STALK_SPACING = 0.3
const STALK_JITTER = 0.1
// The water mirrors every other stalk, drawn wider: they come first in the buffers.
const MIRRORED = isMobile ? 0.35 : 0.5
// The brush strokes of the village lie across the paddies too, this many units to a repeat.
const STROKE_REPEAT = 54

const clamp01 = value => Math.min( 1, Math.max( 0, value ) )
/** A repeatable value in [0, 1) for a number, as a shader would draw one from an index. */
const dice = value => {
	const drawn = Math.sin( value * 12.9898 ) * 43758.5453
	return drawn - Math.floor( drawn )
}
const smoothstep = ( a, b, x ) => {
	const t = clamp01( ( x - a ) / ( b - a ) )
	return t * t * ( 3 - 2 * t )
}

/** The pixels of a loaded image, as RGBA bytes, top row first. */
function pixelsOf( image ) {
	const context = new OffscreenCanvas( image.width, image.height ).getContext( '2d' )
	context.drawImage( image, 0, 0 )
	return context.getImageData( 0, 0, image.width, image.height ).data
}

/**
 * Reads a repeating RGBA texture as a vertex shader would: `read( u, v, out )` fills `out`
 * with the red, green and blue at [u, v], from 0 to 1, blended from the four texels around.
 */
export function textureReader( texture ) {
	const { image } = texture
	const { width, height } = image
	const pixels = image.data ?? pixelsOf( image )
	// A texture that is flipped on its way to the GPU has its v run up the image.
	const flipped = texture.flipY
	const texel = ( column, row, channel ) => pixels[( ( row % height + height ) % height * width + ( column % width + width ) % width ) * 4 + channel]
	return ( u, v, out ) => {
		const x = u * width - 0.5
		const y = ( flipped ? 1 - v : v ) * height - 0.5
		const column = Math.floor( x )
		const row = Math.floor( y )
		const tx = x - column
		const ty = y - row
		for ( let channel = 0; channel < 3; channel++ ) {
			const top = texel( column, row, channel ) * ( 1 - tx ) + texel( column + 1, row, channel ) * tx
			const bottom = texel( column, row + 1, channel ) * ( 1 - tx ) + texel( column + 1, row + 1, channel ) * tx
			out[channel] = ( top * ( 1 - ty ) + bottom * ty ) / 255
		}
		return out
	}
}

/**
 * The rice of `paddies` (see createPaddies() in ricefieldLand.js): a jittered grid of stalks
 * in each, `thinning` times further apart in a far paddy. `noise` and `brush` read the noise
 * texture and the brush texture of the village (see textureReader()).
 *
 * `planting.plant( isTaken )` fills the buffers with the stalks that stand where
 * `isTaken( x, z )` is false, or with all of them without it, and sets `planting.count`.
 * The first `planting.mirrored` stalks are an even share of the planting, for the water to mirror.
 *
 * A stalk is [x, tint, z, height] in `transformBuffer` and [cut, shade] in `stateBuffer`:
 * `tint` runs from green to gold, `shade` darkens or lightens, and `cut` is the share of its
 * height a stalk stands at, which the compute pass of the demo owns. `dispose()` frees both.
 */
export function createPlanting( paddies, { noise, brush } ) {
	// Five numbers a stalk: x, z, its height, its tint and its shade.
	// The stalks the water mirrors are listed apart, and come first in the end.
	const mirrored = []
	const others = []
	const tone = [0, 0, 0]
	const stroke = [0, 0, 0]
	let planted = 0
	for ( const paddy of paddies ) {
		const spacing = STALK_SPACING * paddy.thinning
		const jitter = STALK_JITTER * paddy.thinning
		const countX = Math.floor( paddy.width / spacing )
		const countZ = Math.floor( paddy.height / spacing )
		// A paddy ripens at its own pace and takes the light its own way.
		const parcelShade = paddy.darkness * 0.18 + 0.82
		for ( let column = 0; column < countX; column++ ) {
			for ( let row = 0; row < countZ; row++ ) {
				const x = paddy.x + ( column - ( countX - 1 ) / 2 ) * spacing + random( -0.5, 0.5 ) * jitter
				const z = paddy.z + ( row - ( countZ - 1 ) / 2 ) * spacing + random( -0.5, 0.5 ) * jitter
				// Broad patches of green from a noise that never moves, and the brush stroke the
				// stalk stands in: a little lighter or darker, greener or more golden than the next.
				noise( x / FIELD_WIDTH * 2.15 + 0.37, z / FIELD_HEIGHT * 1.75 + 0.19, tone )
				const painted = brush( x / STROKE_REPEAT, z / STROKE_REPEAT, stroke )[0] - 0.5
				const tint = clamp01( smoothstep( 0.32, 0.68, tone[0] * 0.75 + tone[1] * 0.25 ) + paddy.ripeness + painted * 0.34 )
				const shade = parcelShade * ( tone[2] * 0.12 + 0.9 ) * ( dice( planted ) * 0.06 + 0.97 ) * ( painted * 0.3 + 1 )
				const share = dice( planted + 0.5 ) < MIRRORED ? mirrored : others
				share.push( x, z, random( 2.5, 4 ) / STALK_HEIGHT, tint, shade )
				planted++
			}
		}
	}
	// Both shares keep the order they were planted in, paddy after paddy: stalks that are
	// neighbours on the plain stay neighbours in the buffers.
	const stalks = new Float32Array( mirrored.concat( others ) )
	const capacity = stalks.length / 5
	const mirroredShare = mirrored.length / 5

	const transformBuffer = new StorageInstancedBufferAttribute( capacity, 4 )
	const stateBuffer = new StorageInstancedBufferAttribute( capacity, 2 )
	const planting = {
		capacity,
		count: 0,
		mirrored: 0,
		transformBuffer,
		stateBuffer,
		plant( isTaken = null ) {
			const transform = transformBuffer.array
			const state = stateBuffer.array
			let count = 0
			planting.mirrored = 0
			for ( let stalk = 0, o = 0; stalk < capacity; stalk++, o += 5 ) {
				const x = stalks[o]
				const z = stalks[o + 1]
				if ( isTaken?.( x, z ) ) continue
				transform[count * 4] = x
				transform[count * 4 + 1] = stalks[o + 3]
				transform[count * 4 + 2] = z
				transform[count * 4 + 3] = stalks[o + 2]
				// Every stalk stands at its full height again.
				state[count * 2] = 1
				state[count * 2 + 1] = stalks[o + 4]
				if ( stalk < mirroredShare ) planting.mirrored++
				count++
			}
			planting.count = count
			transformBuffer.needsUpdate = true
			stateBuffer.needsUpdate = true
		},
		dispose() {
			transformBuffer.dispose()
			stateBuffer.dispose()
		},
	}
	planting.plant()
	return planting
}
