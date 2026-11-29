/**
 * The colours of Fur Dance: a palette for each dance, which the coat and the studio fade to as
 * the dances follow one another, or one of the visitor's own. The studio's wall, which paints
 * them, is in utils/furDanceStudio.js.
 */
import { mix, smoothstep, uniform } from 'three/tsl'
import { Color } from 'three/webgpu'

/**
 * For each dance: the coat, a gradient each hair runs along from its root to its tip, darker
 * on the hands and the feet, with an accent colour that a few locks turn to toward their tips;
 * the studio's two walls and the two arcs painted on them; its floor; and the ring of light that
 * runs out on the beat. Hex colours are sRGB.
 */
const PALETTES = {
	'house': { coat: [0xc2341a, 0xff6a2b, 0xffd56e], dark: 0x7c2a10, accent: 0xff4f9a, walls: [0x37b6e9, 0x1f8fd6], arcs: [0xffd84a, 0xff9ec1], floor: 0xf2efea, ring: 0xffb300 },
	'waack': { coat: [0x4a2190, 0x8a50d8, 0xeedaff], dark: 0x2d1452, accent: 0x3df0c6, walls: [0xff86ba, 0xff5c9e], arcs: [0x7be6c8, 0xfff07a], floor: 0xf6eff3, ring: 0x2fd6ae },
	'lock': { coat: [0x175a2b, 0x389a44, 0xc3ec86], dark: 0x123d1d, accent: 0xff3d8b, walls: [0x86cbf2, 0x4b97dc], arcs: [0x2f5fb8, 0xc6e9ff], floor: 0xeef1f3, ring: 0xff3d8b },
	'krump': { coat: [0xa3124c, 0xee4680, 0xffcfe0], dark: 0x6e0f36, accent: 0xffc93c, walls: [0x2ec4b6, 0x199c90], arcs: [0xff9f1c, 0xffe066], floor: 0xf3f1ec, ring: 0xff8a00 },
	'la-hiphop': { coat: [0x12308f, 0x2f6bff, 0xcfe4ff], dark: 0x0c1d5c, accent: 0xff7a1a, walls: [0xff9a76, 0xff7a59], arcs: [0xffe3a3, 0x2f3b8f], floor: 0xf5efe9, ring: 0xff7a1a },
	'pop': { coat: [0x3d4657, 0x7c8698, 0xdde4ee], dark: 0x2a3140, accent: 0x3d7bff, walls: [0xf2e39a, 0x9c9c9c], arcs: [0x767676, 0xc9c9c9], floor: 0xefefed, ring: 0x3d7bff },
	'hiphop': { coat: [0xb07400, 0xf2b705, 0xfff2b0], dark: 0x6b4800, accent: 0x7a3cff, walls: [0x8f6bff, 0x6d4ae0], arcs: [0xffb8e1, 0x46e0c0], floor: 0xf3f0f6, ring: 0x7a3cff },
	'jazz': { coat: [0x005e5a, 0x1aa39a, 0xc9f5ec], dark: 0x003b39, accent: 0xffb000, walls: [0xff8a3d, 0xf26b1d], arcs: [0xfff1d6, 0x2a9d8f], floor: 0xf6f1ea, ring: 0xffb000 },
	'ballet-jazz': { coat: [0xc2577f, 0xf2a0c2, 0xfff3f8], dark: 0x8a3b5e, accent: 0x7c5cff, walls: [0xb9a7ff, 0x9d86f5], arcs: [0xbff3e2, 0xfff4b8], floor: 0xf7f4fb, ring: 0x7c5cff },
}

/** The slots of a palette, each a colour the look fades. */
export const SLOTS = { root: ['coat', 0], middle: ['coat', 1], tip: ['coat', 2], dark: ['dark'], accent: ['accent'], wallA: ['walls', 0], wallB: ['walls', 1], arcA: ['arcs', 0], arcB: ['arcs', 1], floor: ['floor'], ring: ['ring'] }

/** A palette's colours as a fresh object of Colors, which the visitor may change. */
export function paletteOf( id ) {
	const palette = PALETTES[id] ?? PALETTES.house
	return Object.fromEntries( Object.entries( SLOTS ).map( ( [slot, [key, index]] ) => [slot, new Color( index === undefined ? palette[key] : palette[key][index] )] ) )
}

/** A uniform per colour of `palette`. */
export function paletteUniforms( palette ) {
	return Object.fromEntries( Object.entries( palette ).map( ( [slot, color] ) => [slot, uniform( color.clone() )] ) )
}

/** Fades the uniforms a step `k` (0 to 1) toward `palette`. */
export function fadeToPalette( look, palette, k ) {
	for ( const [slot, color] of Object.entries( palette ) ) look[slot].value.lerp( color, k )
}

/**
 * The colour of a hair at `along` its length, from the root to the tip of the coat's
 * gradient. `at` moves a strand's gradient a little up or down, so locks differ, and a lock
 * whose `accent` is high turns to the accent colour toward its tip.
 */
export const coatColor = ( look, at, accent, along ) => {
	const g = along.mul( 0.9 ).add( at.sub( 0.5 ).mul( 0.42 ) ).add( 0.06 ).clamp( 0, 1 ).toVar()
	const ramp = mix( mix( look.root, look.middle, smoothstep( 0, 0.5, g ) ), look.tip, smoothstep( 0.5, 1, g ) )
	return mix( ramp, look.accent, smoothstep( 0.93, 0.94, accent ).mul( smoothstep( 0.35, 0.95, along ) ) )
}
