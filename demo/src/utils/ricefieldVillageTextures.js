/**
 * The brushwork of the Ricefield village, and the paper the picture is painted on: two
 * generated textures, no image file.
 *
 * The paint is the hand that laid every village material. Strokes of a loaded brush are
 * painted one over the other: each is one tone, its bristles leave streaks along it, it lands
 * and lifts raggedly, and its paint pools a little darker along its edge. The paper is the
 * tooth of the sheet under the whole picture. Both repeat.
 */
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping } from 'three/webgpu'

const SIZE = 256
const clamp01 = value => Math.min( 1, Math.max( 0, value ) )
const smooth = ( a, b, x ) => {
	const t = clamp01( ( x - a ) / ( b - a ) )
	return t * t * ( 3 - 2 * t )
}

/** A repeatable value in [0, 1) for a lattice point. */
function hash( x, y, seed ) {
	let h = Math.imul( x, 374761393 ) ^ Math.imul( y, 668265263 ) ^ Math.imul( seed + 1, 1274126177 )
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 )
	return ( ( h ^ ( h >>> 16 ) ) >>> 0 ) / 4294967296
}

/** Value noise over the unit square that repeats after `fx` by `fy` lattice cells. */
function noise( x, y, fx, fy, seed ) {
	const px = x * fx
	const py = y * fy
	const ix = Math.floor( px )
	const iy = Math.floor( py )
	const tx = px - ix
	const ty = py - iy
	const sx = tx * tx * ( 3 - 2 * tx )
	const sy = ty * ty * ( 3 - 2 * ty )
	const x0 = ix % fx
	const x1 = ( ix + 1 ) % fx
	const y0 = iy % fy
	const y1 = ( iy + 1 ) % fy
	const top = hash( x0, y0, seed ) + ( hash( x1, y0, seed ) - hash( x0, y0, seed ) ) * sx
	const bottom = hash( x0, y1, seed ) + ( hash( x1, y1, seed ) - hash( x0, y1, seed ) ) * sx
	return top + ( bottom - top ) * sy
}

/**
 * A layer of paint over the unit square, which repeats. `count` strokes are laid one over the
 * other, each `length` by `width` (fractions of the square, give or take a third) and turned
 * up to `turn` radians away from v. `hairs` bristles share a stroke: each carries its own load
 * of paint and runs dry at its own place, so a stroke is streaked along its length and ragged
 * at both ends. Returns the `tone` of the paint, from 0 to 1, and the `load` of the bristle
 * that left it.
 */
function strokes( { count, length, width, turn, hairs, seed } ) {
	const tone = new Float32Array( SIZE * SIZE ).fill( 0.5 )
	const load = new Float32Array( SIZE * SIZE ).fill( 0.75 )
	const loads = new Float32Array( hairs )
	const lands = new Float32Array( hairs )
	const lifts = new Float32Array( hairs )
	for ( let stroke = 0; stroke < count; stroke++ ) {
		const pick = channel => hash( stroke, channel, seed )
		const cx = pick( 0 ) * SIZE
		const cy = pick( 1 ) * SIZE
		const half = length * SIZE * ( 0.67 + pick( 2 ) * 0.66 ) / 2
		const radius = width * SIZE * ( 0.67 + pick( 3 ) * 0.66 ) / 2
		const angle = ( pick( 4 ) * 2 - 1 ) * turn
		const paint = pick( 5 )
		for ( let hair = 0; hair < hairs; hair++ ) {
			loads[hair] = 0.5 + pick( 10 + hair ) * 0.5
			lands[hair] = pick( 40 + hair ) * 0.3 * half
			lifts[hair] = pick( 70 + hair ) ** 2 * 0.6 * half
		}
		// The axis of the stroke, and how far its rotated capsule reaches along each axis of the texture.
		const ax = Math.sin( angle )
		const ay = Math.cos( angle )
		const feather = radius * 0.5
		const alongReach = half + feather
		const reachX = Math.abs( ax ) * alongReach + Math.abs( ay ) * radius
		const reachY = Math.abs( ay ) * alongReach + Math.abs( ax ) * radius
		const maxX = Math.floor( cx + reachX )
		const maxY = Math.floor( cy + reachY )
		for ( let y = Math.floor( cy - reachY ); y <= maxY; y++ ) {
			const dy = y - cy
			const row = ( y & 255 ) << 8
			for ( let x = Math.floor( cx - reachX ); x <= maxX; x++ ) {
				const dx = x - cx
				const across = ( dx * ay - dy * ax ) / radius
				if ( across <= -1 || across >= 1 ) continue
				const along = dx * ax + dy * ay
				if ( along <= -alongReach || along >= alongReach ) continue
				const hair = Math.min( hairs - 1, Math.floor( ( across * 0.5 + 0.5 ) * hairs ) )
				const landed = smooth( -half + lands[hair] - feather, -half + lands[hair] + feather, along )
				if ( landed <= 0 ) continue
				const lifted = smooth( half - lifts[hair] + feather, half - lifts[hair] - feather, along )
				if ( lifted <= 0 ) continue
				const side = Math.abs( across )
				const cover = landed * lifted * smooth( 1, 0.72, side ) * loads[hair]
				if ( cover <= 0 ) continue
				// Paint pools along the edge of a stroke and dries a little darker there.
				const pooled = paint - smooth( 0.55, 0.9, side ) * 0.09
				const i = row | ( x & 255 )
				tone[i] += ( pooled - tone[i] ) * cover
				load[i] += ( loads[hair] - load[i] ) * cover
			}
		}
	}
	return { tone, load }
}

/** A repeating texture from four layers, each a Float32Array of values in [0, 1]. */
function bake( r, g, b, a ) {
	const data = new Uint8Array( SIZE * SIZE * 4 )
	for ( let i = 0; i < SIZE * SIZE; i++ ) {
		data[i * 4] = clamp01( r[i] ) * 255
		data[i * 4 + 1] = clamp01( g[i] ) * 255
		data[i * 4 + 2] = clamp01( b[i] ) * 255
		data[i * 4 + 3] = clamp01( a[i] ) * 255
	}
	const texture = new DataTexture( data, SIZE, SIZE )
	texture.wrapS = texture.wrapT = RepeatWrapping
	texture.magFilter = LinearFilter
	texture.minFilter = LinearMipmapLinearFilter
	texture.generateMipmaps = true
	texture.needsUpdate = true
	return texture
}

/**
 * R: broad strokes laid every way. G: long strokes drawn along v. B: the streaks the bristles
 * of those long strokes left, so they run with them. A: a few thin strokes along v, darker or
 * lighter than one half: accents and highlights.
 */
function paint() {
	const broad = strokes( { count: 170, length: 0.3, width: 0.13, turn: Math.PI, hairs: 7, seed: 11 } )
	const drawn = strokes( { count: 420, length: 0.34, width: 0.045, turn: 0.16, hairs: 6, seed: 21 } )
	const accents = strokes( { count: 60, length: 0.22, width: 0.012, turn: 0.12, hairs: 2, seed: 31 } )
	const texture = bake( broad.tone, drawn.tone, drawn.load, accents.tone )
	// The ribbons are seen at grazing angles.
	texture.anisotropy = 4
	return texture
}

/**
 * The tooth of the paper under the whole picture: fine grain, a slower mottle, and a few
 * fibres. One value per texel, around one half. The caller disposes of it.
 */
export function createPaper() {
	const fibres = strokes( { count: 90, length: 0.12, width: 0.006, turn: Math.PI, hairs: 1, seed: 71 } ).tone
	const grain = new Float32Array( SIZE * SIZE )
	for ( let y = 0, i = 0; y < SIZE; y++ ) {
		for ( let x = 0; x < SIZE; x++, i++ ) {
			const u = x / SIZE
			const v = y / SIZE
			grain[i] = 0.5
				+ ( noise( u, v, 128, 128, 81 ) - 0.5 ) * 0.5
				+ ( noise( u, v, 61, 61, 83 ) - 0.5 ) * 0.35
				+ ( noise( u, v, 9, 9, 85 ) - 0.5 ) * 0.3
				+ ( fibres[i] - 0.5 ) * 0.35
		}
	}
	return bake( grain, grain, grain, grain )
}

/** The village texture. `dispose()` frees it. */
export function createVillageTextures() {
	const texture = paint()
	return { paint: texture, dispose: () => texture.dispose() }
}
