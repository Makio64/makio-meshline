/**
 * The mascot's coats: for each, where its colours go over the body, and the look of the
 * page around it. A coat is painted hair by hair, so the fur itself carries the markings.
 */
import { Color } from 'three/webgpu'

import { distance, FACE, nearest, PARTS, smoothstep, surface } from './groomBody'

// Colours are mixed in the renderer's linear space.
const rgb = hex => new Color( hex ).toArray()
const set = ( out, color ) => {
	out[0] = color[0]
	out[1] = color[1]
	out[2] = color[2]
}
const blend = ( out, color, amount ) => {
	out[0] += ( color[0] - out[0] ) * amount
	out[1] += ( color[1] - out[1] ) * amount
	out[2] += ( color[2] - out[2] ) * amount
}

const [BODY] = PARTS
const ARMS = [surface( BODY, -0.95, -0.22, 0.2 ), surface( BODY, 0.95, -0.22, 0.2 )]

/**
 * What a coat reads about a point of the mascot: the part it is on, how far `along` an ear
 * or the tail, and how much of each marking covers it, from 0 to 1.
 */
const _marks = { part: '', along: 0, x: 0, y: 0, z: 0, muzzle: 0, bib: 0, underside: 0, top: 0, eyes: 0, brows: 0, blaze: 0, arms: 0 }
function measure( part, x, y, z, ny, along ) {
	const m = _marks
	m.part = part.name
	m.along = along
	m.x = x
	m.y = y
	m.z = z
	m.muzzle = m.bib = m.underside = m.top = m.eyes = m.brows = m.blaze = m.arms = 0
	if ( part !== BODY ) return m

	const cheeks = 1 - smoothstep( 0.2, 0.52, nearest( x, y, z, FACE.cheeks ) )
	const chest = 1 - smoothstep( 0.4, 0.8, distance( x, y, z, FACE.belly ) )
	const floor = 1 - smoothstep( 0.1, 0.42, y )
	m.muzzle = 1 - smoothstep( 0.14, 0.36, distance( x, y, z, FACE.mouth ) )
	// A bib: muzzle, chest and belly. With the cheeks, the pale underside of a shiba or a fox.
	m.bib = Math.max( m.muzzle, chest, floor )
	m.underside = Math.max( m.bib, cheeks * 0.95 )
	m.top = smoothstep( 0.05, 0.85, ny )
	m.brows = 1 - smoothstep( 0.05, 0.1, nearest( x, y, z, FACE.brows ) )
	m.arms = 1 - smoothstep( 0.3, 0.44, nearest( x, y, z, ARMS ) )

	// A panda's patches: tall ovals around the eyes that slope down and out.
	for ( const eye of FACE.eyes ) {
		const out = Math.sign( eye[0] )
		const dx = x - eye[0] - out * ( eye[1] - y ) * 0.42
		const dy = ( y - eye[1] + 0.02 ) * 0.72
		const dz = z - eye[2]
		m.eyes = Math.max( m.eyes, 1 - smoothstep( 0.2, 0.26, Math.sqrt( dx * dx + dy * dy + dz * dz ) ) )
	}
	// A blaze: the white stripe from the muzzle up between the eyes.
	if ( z > 0.3 ) {
		const half = 0.05 + 0.13 * smoothstep( 1.05, 0.72, y )
		m.blaze = ( 1 - smoothstep( half, half + 0.06, Math.abs( x ) ) ) * smoothstep( 1.36, 1.2, y ) * smoothstep( 0.56, 0.66, y )
	}
	return m
}

// Patches with a wavering edge, for a calico: each a spot on the body and how far it spreads.
const patch = ( dx, dy, dz, radius ) => {
	const unit = 1 / Math.sqrt( dx * dx + dy * dy + dz * dz )
	return [...surface( BODY, dx * unit, dy * unit, dz * unit ), radius]
}
const GINGER_PATCHES = [patch( 0.5, 0.5, 0.7, 0.46 ), patch( -0.6, 0.45, -0.65, 0.58 ), patch( 0.9, -0.05, -0.45, 0.44 )]
const BLACK_PATCHES = [patch( -0.5, 0.55, 0.65, 0.42 ), patch( 0.25, 0.9, -0.35, 0.46 ), patch( -0.95, 0.05, 0.05, 0.34 )]
const patched = ( m, patches ) => {
	const waver = 0.05 * Math.sin( m.x * 9 + m.y * 7 + m.z * 5 )
	let most = 0
	for ( const spot of patches ) most = Math.max( most, 1 - smoothstep( spot[3] * 0.84, spot[3], distance( m.x, m.y, m.z, spot ) + waver ) )
	return most
}
const isEar = m => m.part === 'earLeft' || m.part === 'earRight'
const isTail = m => m.part === 'tail'

const CREAM = rgb( 0xfff3e0 )
const WHITE = rgb( 0xfdfaf5 )
const BLACK = rgb( 0x2c2831 )
const SHIBA = rgb( 0xe0822f )
const RUST = rgb( 0xc2621c )
const TAN = rgb( 0xcf8e55 )
const GINGER = rgb( 0xeaa24a )
const FOX = rgb( 0xf08a36 )
const EMBER = rgb( 0xd76a22 )

/**
 * `ears` and `nose` are what the coat is worn with by default. `swatch` is the two colours
 * its button shows. The rest colours the mascot's bare parts, the light and the page.
 */
export const COATS = {
	shiba: {
		label: 'Shiba', ears: 'cat', nose: 'bean', swatch: [0xe0822f, 0xfff3e0],
		paws: 0xfff3e0, earInner: 0xffd9c9, iris: 0x7a4526, blush: 0xff8f9f, shade: 0xd0a39c, rim: 0xfff6ea,
		sky: 0xfff5e6, skyEdge: 0xffdcb6, floor: 0xf6caa0,
		// Red on top, darker along the back, and the pale underside the breed is known for.
		paint( m, out ) {
			set( out, SHIBA )
			blend( out, RUST, m.top * 0.45 + ( isEar( m ) ? 0.3 : 0 ) )
			blend( out, CREAM, smoothstep( 0.3, 0.62, m.underside ) )
			if ( isTail( m ) ) blend( out, CREAM, smoothstep( -0.2, 0.5, m.along ) )
		},
	},
	kuro: {
		label: 'Kuro', ears: 'cat', nose: 'bean', swatch: [0x2c2831, 0xcf8e55],
		paws: 0xfff3e0, earInner: 0xffd0c4, iris: 0x9a5a2a, blush: 0xff8f9f, shade: 0xb9b6dc, rim: 0xf3f0ff,
		sky: 0xfdf0f1, skyEdge: 0xf8ccd3, floor: 0xefb3bf,
		// A black and tan shiba: tan where black meets the cream, and two tan dots for brows.
		paint( m, out ) {
			set( out, BLACK )
			blend( out, TAN, Math.max( smoothstep( 0.16, 0.4, m.underside ), m.brows ) )
			blend( out, CREAM, smoothstep( 0.45, 0.72, m.underside ) )
			if ( isTail( m ) ) blend( out, CREAM, smoothstep( 0, 0.6, m.along ) )
		},
	},
	panda: {
		label: 'Panda', ears: 'bear', nose: 'bean', swatch: [0xfdfaf5, 0x2c2831],
		paws: 0x2c2831, earInner: 0x47414c, iris: 0x6a4a3a, blush: 0xff9aa8, shade: 0xb9c2d6, rim: 0xffffff,
		sky: 0xf1f9ec, skyEdge: 0xcfe8c6, floor: 0xb5d9a9,
		paint( m, out ) {
			set( out, WHITE )
			blend( out, BLACK, Math.max( m.eyes, m.arms, isEar( m ) ? 1 : 0 ) )
		},
	},
	tuxedo: {
		label: 'Tuxedo', ears: 'cat', nose: 'cat', swatch: [0x2c2831, 0xfdfaf5],
		paws: 0xfdfaf5, earInner: 0xffb9c6, iris: 0xa9c545, blush: 0xff9aa8, shade: 0xb9b6dc, rim: 0xf3f6ff,
		sky: 0xeef5fd, skyEdge: 0xcadffa, floor: 0xadcbf2,
		// A black cat in a white bib, with a blaze up its nose and a white tip to its tail.
		paint( m, out ) {
			set( out, BLACK )
			blend( out, WHITE, Math.max( smoothstep( 0.4, 0.62, m.bib ), m.blaze ) )
			if ( isTail( m ) ) blend( out, WHITE, smoothstep( 0.2, 0.7, m.along ) )
		},
	},
	mike: {
		label: 'Mike', ears: 'cat', nose: 'cat', swatch: [0xeaa24a, 0x3b3238],
		paws: 0xfdfaf5, earInner: 0xffbcc4, iris: 0xd9a437, blush: 0xff9aa8, shade: 0xd0a8a8, rim: 0xfffaf2,
		sky: 0xfff2ee, skyEdge: 0xffd3c7, floor: 0xf7b9a9,
		// Mi-ke, the three-coloured cat: white, with ginger and black patches over the head and back.
		paint( m, out ) {
			set( out, WHITE )
			const coloured = ( 1 - m.blaze ) * ( 1 - smoothstep( 0.3, 0.6, m.bib ) )
			blend( out, GINGER, Math.max( patched( m, GINGER_PATCHES ) * coloured, m.part === 'earRight' ? 1 : 0 ) )
			blend( out, BLACK, Math.max( patched( m, BLACK_PATCHES ) * coloured, m.part === 'earLeft' ? 1 : 0, isTail( m ) ? smoothstep( 0, 0.5, m.along ) : 0 ) )
		},
	},
	kitsune: {
		label: 'Kitsune', ears: 'fox', nose: 'fox', swatch: [0xf08a36, 0xfdfaf5],
		paws: 0x3b3035, earInner: 0xffd2c2, iris: 0xc9772a, blush: 0xff9aa0, shade: 0xd4a39a, rim: 0xfff6e6,
		sky: 0xfff6e2, skyEdge: 0xffe1a6, floor: 0xf5cd80,
		// A fox: white from the cheeks to the belly, black tips to the ears, a white brush.
		paint( m, out ) {
			set( out, FOX )
			blend( out, EMBER, m.top * 0.35 )
			blend( out, WHITE, smoothstep( 0.3, 0.6, m.underside ) )
			if ( isEar( m ) ) blend( out, BLACK, smoothstep( 0.2, 0.65, m.along ) )
			if ( isTail( m ) ) blend( out, WHITE, smoothstep( 0.05, 0.6, m.along ) )
		},
	},
}

/** The coat's colour at a point of a part, as linear r, g, b written to `out`. */
export function coatColor( coat, part, x, y, z, ny, along, out ) {
	coat.paint( measure( part, x, y, z, ny, along ), out )
	return out
}

/** Paints every hair: the coat's colour (r, g, b) and how much of the cheeks' blush it wears (a). */
export function paintFur( fur, coat, marks ) {
	const color = [0, 0, 0]
	for ( let hair = 0; hair < fur.count; hair++ ) {
		const part = PARTS[fur.parts[hair]]
		const x = fur.roots[hair * 3]
		const y = fur.roots[hair * 3 + 1]
		const z = fur.roots[hair * 3 + 2]
		coatColor( coat, part, x, y, z, fur.normals[hair * 3 + 1], fur.along[hair], color )
		marks[hair * 4] = color[0]
		marks[hair * 4 + 1] = color[1]
		marks[hair * 4 + 2] = color[2]
		marks[hair * 4 + 3] = part === BODY ? 1 - smoothstep( 0.07, 0.21, nearest( x, y, z, FACE.blush ) ) : 0
	}
}
