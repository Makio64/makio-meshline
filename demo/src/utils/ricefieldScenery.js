/**
 * Ricefield scenery: the golden-hour sky, painted, and the flooded plain that mirrors it.
 * Neither uses MeshLine, they only give the rice something to stand in.
 */
import { abs, atan, cameraPosition, clamp, color, cos, dot, float, floor, Fn, fract, If, length, max, mix, modelViewProjection, normalize, positionWorld, positionWorldDirection, pow, reflect, reflector, sin, smoothstep, sqrt, texture, time, vec2, vec3, vec4, viewportSize } from 'three/tsl'
import { BackSide, Mesh, MeshBasicNodeMaterial, NodeMaterial, PlaneGeometry, SphereGeometry, Vector2, Vector3 } from 'three/webgpu'

import { stage } from '@/makio/core/stage'
import stage3d from '@/makio/three/stage3d'
import { isMobile } from '@/makio/utils/detect'
import { LAND_REACH } from '@/utils/ricefieldLand'

// Golden hour: a low sun straight ahead of the opening camera, a warm haze on
// the horizon, and gusts that roll across the paddies toward the viewer.
export const SUN_DIRECTION = new Vector3( -0.86, 0.05, -0.5 ).normalize()
export const WIND_DIRECTION = new Vector2( 0.62, 0.78 ).normalize()
export const SKY_HORIZON = 0xFFBB74
export const SUN_GLOW = 0xFFD7A0
// The sky is a wash: gold on the horizon, apricot and rose above it, dusk blue overhead.
// Opposite the sun the horizon turns rose.
const SKY_ANTISOLAR = 0xF2A796
const SKY_APRICOT = 0xF4A57C
const SKY_ROSE = 0xD48E9C
const SKY_DUSK = 0x7C82BA
const SKY_ZENITH = 0x2F3F7C
const HAZE = 0xF4B376
// A cloud has three tones, like a cel: its shade, its body, and where the sun reaches it.
// Toward the sun it is seen against the light, and opposite the sun in full light.
const CLOUD_BACKLIT = [0x9C6E8C, 0xF09A68, 0xFFE6B0]
const CLOUD_SUNLIT = [0x9488B4, 0xEBA3A0, 0xFFE2CC]
// Radians a second.
const CLOUD_DRIFT = 0.0035
// Where the sun stands along the horizon.
const SUN_BEARING = new Vector2( SUN_DIRECTION.x, SUN_DIRECTION.z ).normalize()
const SUN_AZIMUTH = Math.atan2( SUN_BEARING.y, SUN_BEARING.x )

// A study kept to work on, not the sky of the demo: round clouds, each a heap of puffs on a
// flat base. Their whole shapes are not yet those of real cumulus. A puff is [x, y, radius],
// in units of the size of its cloud, from the middle of the base.
const HEAP = [
	[-1.12, 0.2, 0.4],
	[-0.62, 0.34, 0.54],
	[-0.05, 0.4, 0.62],
	[0.52, 0.34, 0.56],
	[1.06, 0.18, 0.42],
	[-0.46, 0.84, 0.5],
	[0.2, 0.96, 0.58],
	[0.74, 0.74, 0.42],
	[-0.1, 1.4, 0.44],
	[0.4, 1.34, 0.34],
]
const TOWER = [
	[-1.3, 0.2, 0.42],
	[-0.7, 0.34, 0.56],
	[0, 0.4, 0.62],
	[0.7, 0.34, 0.56],
	[1.3, 0.2, 0.42],
	[-0.5, 0.95, 0.56],
	[0.35, 1, 0.6],
	[-0.05, 1.6, 0.56],
	[0.5, 1.5, 0.4],
	[0.1, 2.2, 0.48],
	[-0.15, 2.72, 0.36],
]
const TUFT = [[-0.62, 0.2, 0.4], [0, 0.34, 0.56], [0.6, 0.22, 0.42], [-0.24, 0.7, 0.4], [0.26, 0.66, 0.36]]
// The round skies: layers of clouds, the farthest first. A layer stands `cells` clouds around
// the horizon, each `size` radians (from, to) and with its base at an elevation in `base`.
// The far ones are a little lost in the `haze`.
const ROUND_SKIES = {
	heaps: [
		{ cells: 13, puffs: TUFT, size: [0.035, 0.055], base: [0.022, 0.04], seed: 0.57, haze: 0.45 },
		{ cells: 8, puffs: HEAP, size: [0.045, 0.07], base: [0.03, 0.05], seed: 0.31, haze: 0.22 },
		{ cells: 5, puffs: HEAP, size: [0.07, 0.1], base: [0.045, 0.07], seed: 0.13 },
	],
	towers: [
		{ cells: 11, puffs: TUFT, size: [0.035, 0.055], base: [0.022, 0.04], seed: 0.57, haze: 0.45 },
		{ cells: 7, puffs: HEAP, size: [0.04, 0.06], base: [0.03, 0.045], seed: 0.83, haze: 0.22 },
		{ cells: 4, puffs: TOWER, size: [0.052, 0.076], base: [0.035, 0.05], seed: 0.31 },
	],
	flock: [
		{ cells: 16, puffs: TUFT, size: [0.028, 0.042], base: [0.03, 0.1], seed: 0.57, haze: 0.42 },
		{ cells: 11, puffs: TUFT, size: [0.04, 0.06], base: [0.045, 0.14], seed: 0.83, haze: 0.18 },
		{ cells: 8, puffs: TUFT, size: [0.06, 0.09], base: [0.06, 0.17], seed: 0.13 },
	],
}
/** The skies createSky() can paint: the cumulus cut out of noise, then the round studies. */
export const CLOUDS = ['cel', ...Object.keys( ROUND_SKIES )]

// The flooded plain runs on past the terraces and melts into the haze.
const WATER_EXTENT = 2400
const WATER_HEIGHT = -0.02
const WATER_BASE_REFLECTIVITY = 0.08
const WATER_DISTORTION = 0.002
// World-space UVs, so the ripples keep their size out to the horizon.
const RIPPLE_SCALE = 72
const REFLECTION_HD = isMobile ? { maxScale: 0.25, density: 0.45 } : { maxScale: 0.3, density: 0.6 }
const REFLECTION_ULTRA = isMobile ? { maxScale: 0.35, density: 0.6 } : { maxScale: 0.35, density: 0.7 }
// The water mirrors the scene with a camera of its own: a second render of it, every frame.
// An object on the layer VIEW_ONLY is left out of that render, and one on MIRROR_ONLY is
// drawn in it alone: `object.layers.set( VIEW_ONLY )`.
export const VIEW_ONLY = 1
export const MIRROR_ONLY = 2

/**
 * The gusts that roll over the plain, at `ground` (x and z): 0 in a lull and 1 on the crest
 * of a gust. The rice bends to a finer wind of its own, in step with these.
 */
export function gustOver( ground ) {
	const along = dot( ground, vec2( WIND_DIRECTION ) )
	const across = dot( ground, vec2( -WIND_DIRECTION.y, WIND_DIRECTION.x ) )
	const swell = sin( across.mul( 0.085 ).add( time.mul( 0.35 ) ) ).mul( 2.2 )
	return pow( sin( along.mul( 0.21 ).add( swell ).sub( time.mul( 1.75 ) ) ).mul( 0.5 ).add( 0.5 ), 2.2 )
}

/**
 * How much of the plain the mist takes, `distance` from the middle: the water, the rice and
 * the village fade alike. It is thin over the field and the farmsteads around it, thickens
 * fast past them, and has taken everything where the plain ends.
 */
export const mistOver = distance => pow( smoothstep( 40, LAND_REACH, distance ), 1.35 )

/** `direction` along the ground, as a unit vector: safe for a vertical direction. */
const levelOf = direction => direction.xz.div( max( length( direction.xz ), 0.0001 ) )

/** The color of the horizon toward `level`: gold on the side of the sun, rose opposite it. */
const horizonColor = level => mix( color( SKY_HORIZON ), color( SKY_ANTISOLAR ), smoothstep( 0.2, -1, dot( level, vec2( SUN_BEARING ) ) ).mul( 0.75 ) )

/** How much the low sun warms the air along `level`, seen at `elevation`. */
function sunWarmth( level, elevation ) {
	const sunward = max( dot( level, vec2( SUN_BEARING ) ), 0 ).toVar()
	const s2 = sunward.mul( sunward ).toVar()
	const s4 = s2.mul( s2 ).toVar()
	const s8 = s4.mul( s4 ).toVar()
	const s18 = s8.mul( s8 ).mul( s2 )
	return s4.mul( 0.14 ).add( s18.mul( 0.16 ) )
		.mul( smoothstep( -0.22, 0.02, elevation ).mul( 0.45 ).add( 0.55 ) )
}

/**
 * The mist the far plain melts into, looking down along `direction`: the sky under the
 * horizon, without its clouds and its hills.
 */
export function groundMist( direction ) {
	const level = levelOf( direction )
	const mist = mix( horizonColor( level ), color( HAZE ), smoothstep( 0, 0.25, direction.y.negate() ) )
	return mix( mist, color( SUN_GLOW ), sunWarmth( level, direction.y ) )
}

/** A range of hills: 1 under its crest, which rolls around `height`, and 0 above. `azimuth` is in radians. */
function hills( azimuth, elevation, height, [slow, rolling, fine], phase ) {
	const crest = sin( azimuth.mul( slow ).add( phase ) ).mul( height * 0.32 )
		.add( sin( azimuth.mul( rolling ).add( phase * 2.3 ) ).mul( height * 0.22 ) )
		.add( sin( azimuth.mul( fine ).add( phase * 0.7 ) ).mul( height * 0.1 ) )
		.add( height )
	return { crest, under: smoothstep( crest.add( 0.0012 ), crest.sub( 0.0022 ), elevation ) }
}

/** The three tones of a cloud in the light `light`, with soft edges: `[shade, body, lit]` are colors. */
const cloudTones = ( light, [dark, bright], [shade, body, lit] ) => mix( mix( color( shade ), color( body ), smoothstep( dark - 0.04, dark + 0.04, light ) ), color( lit ), smoothstep( bright - 0.04, bright + 0.04, light ) )

/** A cloud in the light `light`, toward the sun or away from it. */
const cloudColor = ( light, thresholds, sunward ) => mix( cloudTones( light, thresholds, CLOUD_BACKLIT ), cloudTones( light, thresholds, CLOUD_SUNLIT ), smoothstep( 0.6, -0.4, sunward ) )

/** `at`, a direction along the ground, turned by the `drift` of the clouds. */
const adrift = ( at, drift ) => vec2( at.x.mul( cos( drift ) ).sub( at.y.mul( sin( drift ) ) ), at.x.mul( sin( drift ) ).add( at.y.mul( cos( drift ) ) ) )

/**
 * One layer of round clouds (see ROUND_SKIES), painted over `painted`, a variable: one cloud
 * to a cell around the horizon, each a heap of round puffs standing on a flat base. Every puff
 * is lit like a ball, so each keeps its own lit cap and its own shade, in three flat tones.
 *
 * `turn` runs from 0 to 1 around the horizon, with the `drift` of the clouds. `sunlight` is
 * the light along the horizon, up, and toward the viewer. `wobble` unsteadies the hand that
 * draws, and `brush` the edge between two tones. `tint( color )` puts the cloud in the air,
 * and `risen` is how much of it the horizon lets through.
 */
function roundClouds( painted, { turn, drift, elevation, sunlight, sunward, wobble, brush, tint, risen }, { cells, puffs, size, base, seed } ) {
	const along = fract( turn ).mul( cells )
	const column = floor( along )
	// A repeatable value in [0, 1) for the cloud of a cell. An irrational step apart from
	// one cell to the next, so every GPU works out the same sky.
	const cell = column.add( 1 + seed ).toVar()
	const dice = stride => fract( cell.mul( stride ) )
	const width = Math.PI * 2 / cells
	const reach = Math.max( ...puffs.map( ( [x, , radius] ) => Math.abs( x ) + radius ) ) + 0.15
	const top = Math.max( ...puffs.map( ( [, y, radius] ) => y + radius ) )
	// A cloud stands anywhere in its cell, and is smaller where the sun sets.
	const aside = dice( 0.7548777 ).sub( 0.5 ).mul( width - reach * size[1] * 2 )
	const bearing = column.add( 0.5 ).mul( width ).add( aside ).sub( drift )
	const sunCos = max( cos( bearing.sub( SUN_AZIMUTH ) ), 0 ).toVar()
	const sunCos2 = sunCos.mul( sunCos )
	const sunCos4 = sunCos2.mul( sunCos2 )
	const scale = mix( size[0], size[1], dice( 0.6180339 ) ).mul( sunCos4.mul( sunCos4 ).mul( -0.55 ).add( 1 ) ).toVar()
	// Every other cloud is the mirror of its drawing.
	const flip = smoothstep( 0.49, 0.51, dice( 0.4142136 ) ).mul( 2 ).sub( 1 ).toVar()
	const foot = mix( base[0], base[1], dice( 0.5698403 ) )
	const at = vec2( fract( along ).sub( 0.5 ).mul( width ).sub( aside ).mul( flip ), elevation.sub( foot ) ).div( scale ).add( wobble ).toVar()

	// Only the sky a cloud may stand in pays for it.
	If( abs( at.x ).lessThan( reach ).and( at.y.greaterThan( -0.12 ) ).and( at.y.lessThan( top + 0.12 ) ), () => {
		// The puffs are laid one over the other like discs of paper, from the top of the heap
		// down to its base: each keeps its whole round outline over the ones behind it.
		const front = float( -1 ).toVar()
		const offset = vec2( 0 ).toVar()
		puffs.map( ( puff, i ) => [i, ...puff] ).reverse().forEach( ( [i, x, y, radius] ) => {
			const jitter = stride => fract( cell.mul( ( i + 2 ) * stride ) )
			const centre = vec2( jitter( 0.6180339 ).sub( 0.5 ).mul( 0.2 ).add( x ), jitter( 0.7548777 ).sub( 0.5 ).mul( 0.16 ).add( y ) )
			const round = jitter( 0.5698403 ).mul( 0.3 ).add( 0.85 ).mul( radius )
			const from = at.sub( centre )
			const inside = round.mul( round ).sub( dot( from, from ) )
			offset.assign( mix( offset, from.div( round ), smoothstep( 0, 0.02, inside ) ) )
			front.assign( max( front, inside ) )
		} )

		const normal = vec3( offset.x.mul( flip ), offset.y, sqrt( max( dot( offset, offset ).oneMinus(), 0 ) ) )
		// The higher in the cloud, the more light: its base is in the shade of all it carries.
		const light = dot( normal, sunlight ).add( at.y.div( top ).sub( 0.45 ).mul( 0.9 ) ).add( brush )
		// The base is flat, give or take a wave.
		const cover = smoothstep( 0, float( 0.005 ).div( scale ), front )
			.mul( smoothstep( -0.03, 0.04, at.y.add( sin( at.x.mul( 3.1 ).add( cell ) ).mul( 0.035 ) ) ) )
		painted.assign( mix( painted, tint( cloudColor( light, [0.05, 0.45], sunward ) ), cover.mul( risen ) ) )
	} )
}

/**
 * The round clouds of the sky `style` (see ROUND_SKIES), painted over `sky`. `level` is the
 * direction along the ground and `azimuth` its angle.
 */
function paintRoundClouds( sky, style, { level, elevation, azimuth, horizonGlow }, noiseTexture ) {
	// Every layer reads these, each in a branch of its own: they are worked out first.
	const sunward = dot( level, vec2( SUN_BEARING ) ).toVar()
	// The clouds drift around the horizon, a full turn in half an hour.
	const drift = time.mul( CLOUD_DRIFT ).toVar()
	// The noise is read along a circle, wider the higher, so it has no seam.
	const hand = texture( noiseTexture, adrift( level, drift ).mul( elevation.mul( 1.9 ).add( 1.9 ) ) ).toVar()
	// Low down, the air between takes the color of a cloud away, and the horizon hides it.
	const lowDown = smoothstep( 0.11, 0, elevation ).mul( 0.75 ).toVar()
	const risen = smoothstep( 0, 0.03, elevation ).toVar()
	const view = {
		turn: azimuth.add( drift ).div( Math.PI * 2 ).toVar(),
		drift,
		elevation,
		sunward,
		risen,
		// Along the horizon toward the sun, up, and toward the viewer. Lit from above and from
		// the front, a puff keeps a round cap of light and a crescent of shade under it, and
		// the cap leans to the side of the sun.
		sunlight: vec3( level.x.mul( SUN_BEARING.y ).sub( level.y.mul( SUN_BEARING.x ) ).mul( 0.45 ), 0.55, 0.5 ).toVar(),
		wobble: hand.rg.sub( 0.5 ).mul( 0.12 ).toVar(),
		// The brush leaves the edge between two tones a little ragged.
		brush: hand.b.sub( 0.5 ).mul( 0.16 ).toVar(),
	}
	const painted = vec3( sky ).toVar()
	for ( const layer of ROUND_SKIES[style] ) {
		roundClouds( painted, { ...view, tint: cloud => mix( cloud, horizonGlow, max( lowDown, layer.haze ?? 0 ) ) }, layer )
	}
	return painted
}

/**
 * Cumulus standing along the horizon, cut out of noise and painted in three tones with soft
 * edges, by the brush of `brushTexture`. Returns its color and how much of the sky it hides.
 * `level` is the direction along the ground.
 */
function cumulus( level, elevation, noiseTexture, brushTexture, isUltra ) {
	const sunward = dot( level, vec2( SUN_BEARING ) )
	// The clouds drift around the horizon, a full turn in half an hour.
	const drift = time.mul( CLOUD_DRIFT )
	// Where the towers stand, around the horizon: the noise is read along a circle, so it has
	// no seam. They part around the sun.
	const towers = texture( noiseTexture, adrift( level, drift ).mul( 0.31 ).add( vec2( 0.21, 0.63 ) ) )
	const sunClamped = max( sunward, 0 ).toVar()
	const sunClamped2 = sunClamped.mul( sunClamped ).toVar()
	const top = towers.r.mul( 0.36 ).add( towers.g.mul( 0.12 ) ).sub( 0.17 )
		.mul( sunClamped2.mul( sunClamped2 ).mul( sunClamped2 ).mul( -0.85 ).add( 1 ) )
	// The heads of a cloud: the same texture, read along wider circles the higher it is.
	// Folding the noise about its middle rounds every head and creases the cloud between two.
	const heads = ( toward, rise ) => {
		const at = adrift( toward, drift )
		const broad = texture( noiseTexture, at.mul( rise.mul( 1.5 ).add( 1.2 ) ) ).b
		const fine = texture( noiseTexture, at.mul( rise.mul( 3.6 ).add( 2.9 ) ).add( 0.37 ) ).r
		return abs( broad.mul( 2 ).sub( 1 ) ).mul( 0.21 ).add( abs( fine.mul( 2 ).sub( 1 ) ).mul( isUltra ? 0.09 : 0.07 ) )
	}
	const depth = top.add( heads( level, elevation ) ).sub( elevation )
	// The same cloud a step toward the sun and up: where it is thinner there, the sun reaches it.
	const toSun = normalize( level.add( vec2( SUN_BEARING ).mul( 0.06 ) ) )
	const depthToSun = top.add( heads( toSun, elevation.add( 0.016 ) ) ).sub( elevation.add( 0.016 ) )
	const facing = sunward.negate().mul( 0.5 ).add( 0.5 )
	// Deep in a cloud, under its top, it is in its own shade.
	const light = depth.sub( depthToSun ).mul( 11 )
		.add( facing.mul( 0.36 ) ).add( 0.32 )
		.sub( smoothstep( 0.01, 0.17, depth ).mul( 0.4 ) )
	// The brush that painted the village paints the clouds: broad strokes laid every way and
	// finer ones over them, read along circles like the noise, so they drift with the cloud.
	const around = adrift( level, drift )
	const broad = texture( brushTexture, around.mul( elevation.mul( 2.4 ).add( 2.4 ) ) ).r
	const fine = texture( brushTexture, around.mul( elevation.mul( 5.7 ).add( 5.7 ) ).add( 0.37 ) )
	const daub = broad.mul( 0.42 ).add( fine.r.mul( 0.38 ) ).add( fine.g.mul( 0.2 ) ).sub( 0.5 )
	// A stroke carries its tone a little past the edge between two, and leaves the outline of
	// the cloud a little ragged. A light stroke is paler than the next, a dark one warmer.
	const painted = cloudColor( light.add( daub.mul( 0.32 ) ), [0.32, 0.6], sunward ).mul( vec3( 0.3, 0.34, 0.42 ).mul( daub ).add( 1 ) )
	const cover = smoothstep( 0, 0.012, depth.add( daub.mul( 0.012 ) ) ).mul( smoothstep( 0, 0.03, elevation ) )
	return { painted, cover }
}

function sampleSky( direction, noiseTexture, brushTexture, isUltra, clouds ) {
	const sun = vec3( SUN_DIRECTION )
	const elevation = direction.y
	const skyElevation = max( elevation, 0 )
	const level = levelOf( direction )
	const horizonGlow = horizonColor( level )
	const lowSky = mix( horizonGlow, color( SKY_APRICOT ), smoothstep( 0, 0.17, skyElevation ) )
	const midSky = mix( lowSky, color( SKY_ROSE ), smoothstep( 0.1, 0.36, skyElevation ) )
	const highSky = mix( midSky, color( SKY_DUSK ), smoothstep( 0.27, 0.62, skyElevation ) )
	const sky = mix( highSky, color( SKY_ZENITH ), smoothstep( 0.55, 1, skyElevation ) )
	// Thin cloud streaks high in the sky, lit from below by the sun.
	const streakUV = direction.xz.div( skyElevation.add( 0.12 ) ).mul( vec2( 0.05, 0.16 ) ).add( 0.31 )
	const streaks = smoothstep( 0.55, 0.78, texture( noiseTexture, streakUV ).r )
		.mul( smoothstep( 0.1, 0.2, elevation ) )
		.mul( smoothstep( 0.4, 0.75, elevation ).oneMinus() )
	const streaked = mix( sky, color( 0xF8A888 ), streaks.mul( 0.5 ) )
	// Clouds along the horizon. Low down, the air between takes their color away.
	const azimuth = atan( direction.z, direction.x )
	let clouded
	if ( clouds === 'cel' ) {
		const ragged = cumulus( level, elevation, noiseTexture, brushTexture, isUltra )
		clouded = mix( streaked, mix( ragged.painted, horizonGlow, smoothstep( 0.11, 0.0, elevation ).mul( 0.75 ) ), ragged.cover )
	} else {
		clouded = paintRoundClouds( streaked, clouds, { level, elevation, azimuth, horizonGlow }, noiseTexture )
	}
	// Below the horizon, keep a continuous warm mist that matches the horizon
	// base so the distant water plane dissolves into it without any seam.
	const lowerMist = mix( horizonGlow, color( HAZE ), smoothstep( 0, 0.25, elevation.negate() ) )
	const horizon = mix( lowerMist, clouded, smoothstep( -0.01, 0.015, elevation ) )

	// Two ranges of hills, one behind the other. Each is a wash: its crest is distinct
	// against what stands behind it, and its foot melts into the mist of the plain.
	const far = hills( azimuth, elevation, 0.034, [3, 11, 29], 0.8 )
	const near = hills( azimuth, elevation, 0.017, [7, 23, 61], 1.3 )
	const farWash = mix( horizonGlow, mix( color( 0x9A7CA0 ), color( 0xC78C84 ), smoothstep( -0.4, 0.8, dot( level, vec2( SUN_BEARING ) ) ) ), smoothstep( 0, far.crest, elevation ).mul( 0.62 ) )
	const nearWash = mix( horizonGlow, color( 0x8E5E52 ), smoothstep( 0, near.crest, elevation ).mul( 0.58 ) )
	let base = mix( mix( horizon, farWash, far.under ), nearWash, near.under )

	// Blend broad atmospheric warmth with mix() rather than raw addition so the
	// sky around the sun never clips into a blown-out yellow dome.
	base = mix( base, color( SUN_GLOW ), sunWarmth( level, elevation ) )

	// A small, soft-edged golden sun disk and tight halo, setting behind the hills.
	const sunAmount = max( dot( direction, sun ), 0 )
	const aboveHills = far.under.oneMinus().mul( near.under.oneMinus() )
	const solarCorona = pow( sunAmount, 420 ).mul( 0.18 ).mul( aboveHills )
	const disk = smoothstep( 0.99987, 0.99996, sunAmount ).mul( 0.62 ).mul( aboveHills )

	if ( !isUltra ) return base.add( color( SUN_GLOW ).mul( solarCorona.add( disk ) ) )

	// ULTRA HD: a delicate golden rim where the low sun kisses the crest of the far hills.
	const horizonSun = max( dot( normalize( vec3( direction.x, skyElevation, direction.z ) ), sun ), 0 ).toVar()
	const horizonSun2 = horizonSun.mul( horizonSun ).toVar()
	const horizonSun4 = horizonSun2.mul( horizonSun2 ).toVar()
	const rim = smoothstep( far.crest.sub( 0.004 ), far.crest, elevation )
		.mul( far.under )
		.mul( near.under.oneMinus() )
		.mul( horizonSun4.mul( horizonSun4 ).mul( horizonSun4 ) )
		.mul( 0.2 )
	return base.add( color( SUN_GLOW ).mul( solarCorona.add( disk ).add( rim ) ) )
}

// Like MeshLine, dispose() leaves the scene and frees everything it holds.
class Scenery extends Mesh {
	dispose() {
		this.removeFromParent()
		this.geometry.dispose()
		this.material.dispose()
		super.dispose?.()
	}
}

/**
 * The sky under the horizon, where the near hills hide everything else: the haze of the
 * horizon, warmed toward the sun. It is what sampleSky() works out there, at a fraction of
 * the cost.
 */
function underHorizon( direction ) {
	const level = levelOf( direction )
	return mix( horizonColor( level ), color( SUN_GLOW ), sunWarmth( level, direction.y ) )
}

/**
 * The sky: a dome around the camera, drawn last and at the far end of the view, so only
 * the pixels nothing else covers pay for its clouds. As `scene.backgroundNode` it would be
 * painted first, over the whole picture, and then painted over. The clouds are cut out of
 * `noiseTexture` and painted with `brushTexture`, the brush of the village. `clouds` is one
 * of CLOUDS.
 * Under the horizon only the haze shows. The view sees little of it, but the water does not
 * draw itself in its own mirror: everything the view sees above the horizon is sky under
 * the horizon there, a third of the mirror or more.
 */
export function createSky( noiseTexture, brushTexture, isUltra, clouds = CLOUDS[0] ) {
	const material = new NodeMaterial()
	material.side = BackSide
	material.depthWrite = false
	material.lights = false
	material.fog = false
	material.vertexNode = modelViewProjection.setZ( modelViewProjection.w )
	material.colorNode = Fn( () => {
		const direction = positionWorldDirection.normalize().toVar( 'skyDirection' )
		const painted = vec3().toVar( 'skyPainted' )
		If( direction.y.lessThan( 0 ), () => {
			painted.assign( underHorizon( direction ) )
		} ).Else( () => {
			painted.assign( sampleSky( direction, noiseTexture, brushTexture, isUltra, clouds ) )
		} )
		return vec4( painted, 1 )
	} )()

	const sky = new Scenery( new SphereGeometry( 1, 24, 12 ), material )
	sky.frustumCulled = false
	sky.renderOrder = 2
	// The dome goes wherever the camera does: the one of the view, or the one of the water.
	sky.onBeforeRender = ( renderer, scene, camera ) => sky.matrixWorld.copyPosition( camera.matrixWorld )
	return sky
}

// Resolve across adjacent reflector texels: this hides the CSS-resolution pixel grid.
function softenedReflection( reflection, reflectionUV, resolutionScale, theta ) {
	const reflectionTexel = vec2( 1 ).div( viewportSize.mul( resolutionScale ) )
	const softRadius = float( 0.75 ).add( float( 1 ).sub( theta ).mul( 0.75 ) )
	const softOffsetX = reflectionTexel.x.mul( 0.85 ).mul( softRadius )
	const softOffsetY = reflectionTexel.y.mul( 0.55 ).mul( softRadius )
	const reflectionA = reflection.sample( reflectionUV.add( vec2( softOffsetX, softOffsetY ) ) ).rgb
	const reflectionB = reflection.sample( reflectionUV.add( vec2( softOffsetX, softOffsetY.negate() ) ) ).rgb
	const reflectionC = reflection.sample( reflectionUV.add( vec2( softOffsetX.negate(), softOffsetY ) ) ).rgb
	const reflectionD = reflection.sample( reflectionUV.sub( vec2( softOffsetX, softOffsetY ) ) ).rgb
	return reflectionA.add( reflectionB ).add( reflectionC ).add( reflectionD ).mul( 0.25 )
}

class Water extends Scenery {
	dispose() {
		stage3d.camera.layers.disable( VIEW_ONLY )
		this.reflection.dispose()
		super.dispose()
	}
}

/**
 * The flooded plain. Where the far rice is planted thin, the water takes the color of the
 * canopy painted in `canopy.texture`, which spans `canopy.extent` units around the middle,
 * except on the `ground` the village takes from the rice.
 */
export function createWater( noiseTexture, isUltra, canopy, ground ) {
	// Keep the reflection at or below CSS-pixel resolution in HD; in Ultra HD
	// boost the planar reflection resolution for crisp stalk & sky reflections.
	const { maxScale, density } = isUltra ? REFLECTION_ULTRA : REFLECTION_HD
	const resolutionScale = Math.min( maxScale, density / stage.devicePixelRatio )
	const reflection = reflector( { resolutionScale, bounces: false } )
	// The camera draws everything but what is for the mirror alone, and the mirror the reverse.
	stage3d.camera.layers.enable( VIEW_ONLY )
	const mirror = reflection.reflector.getVirtualCamera( stage3d.camera )
	mirror.layers.set( 0 )
	mirror.layers.enable( MIRROR_ONLY )

	// Adapt the dual-flow normal treatment from Three.js' WebGPU water example.
	// Sampling the shared noise map in two coordinate frames avoids a visibly
	// repeating scroll without adding another texture to memory.
	const waterUV = positionWorld.xz.div( RIPPLE_SCALE )
	const flowTime = time.mul( 0.025 )
	const waveUV0 = waterUV.mul( vec2( 5, 7 ) ).add( vec2( flowTime, flowTime.mul( 0.7 ) ) )
	const waveUV1 = vec2( waterUV.y, waterUV.x.negate() )
		.mul( vec2( 8, 5 ) )
		.add( vec2( flowTime.mul( -0.55 ), flowTime.mul( 0.9 ) ) )
	const wave0 = texture( noiseTexture, waveUV0 ).rg.mul( 2 ).sub( 1 )
	const wave1 = texture( noiseTexture, waveUV1 ).gb.mul( 2 ).sub( 1 )
	const waterWave = wave0.add( wave1.mul( 0.6 ) ).mul( 0.625 ).toVar( 'waterWave' )

	const material = new MeshBasicNodeMaterial()
	material.colorNode = Fn( () => {
		const radialDist = length( positionWorld.xz )
		const detailFade = smoothstep( 42, 240, radialDist ).oneMinus()
		const dampedWave = waterWave.mul( detailFade )
		const surfaceNormal = normalize( vec3( dampedWave.x.mul( 0.14 ), 1, dampedWave.y.mul( 0.14 ) ) )
		const toEye = normalize( cameraPosition.sub( positionWorld ) )
		const viewDir = toEye.negate()
		const theta = max( dot( toEye, surfaceNormal ), 0 )
		const oneMinusTheta = float( 1 ).sub( theta ).toVar()
		const oneMinusTheta2 = oneMinusTheta.mul( oneMinusTheta ).toVar()
		const fresnel = oneMinusTheta2.mul( oneMinusTheta2 ).mul( oneMinusTheta )
			.mul( 1 - WATER_BASE_REFLECTIVITY )
			.add( WATER_BASE_REFLECTIVITY )

		const reflectionUV = reflection.uvNode.add( dampedWave.mul( WATER_DISTORTION ) )
		const reflected = isMobile
			? reflection.sample( reflectionUV ).rgb
			: softenedReflection( reflection, reflectionUV, resolutionScale, theta )
		const facingTint = clamp( theta.mul( 0.8 ), 0, 1 )
		const waterTint = mix(
			vec3( 0.055, 0.04, 0.03 ),
			vec3( 0.12, 0.088, 0.06 ),
			facingTint
		)
		const reflectedWater = reflected.mul( vec3( 1, 0.94, 0.86 ) )
		const reflectionWeight = fresnel.mul( 0.62 ).add( 0.36 )
		// The low sun strikes sparks off the wave normals.
		const sunDirection = vec3( SUN_DIRECTION )
		const glint = pow( max( dot( reflect( viewDir, surfaceNormal ), sunDirection ), 0 ), 700 )
			.mul( 1.8 )
			.mul( detailFade )

		const openWater = mix( waterTint, reflectedWater, reflectionWeight ).add( color( SUN_GLOW ).mul( glint ) )
		const cover = texture( canopy.texture, positionWorld.xz.div( canopy.extent ).add( 0.5 ) )
		const canopied = cover.r.mul( ground.covers( positionWorld.xz ).oneMinus() )
		const canopyColor = mix( color( 0x21502B ), color( 0x5F7420 ), cover.g ).mul( cover.b.mul( 0.4 ).add( 0.7 ) )
		const waterSurface = mix( openWater, canopyColor, canopied )
		// Blend the plain into the mist under the horizon, which is the sky there: the
		// outer boundary of the water matches the sky.
		const horizonMist = groundMist( viewDir )
		const mistFade = mistOver( radialDist )

		if ( !isUltra ) return vec4( mix( waterSurface, horizonMist, mistFade ), 1 )

		// ULTRA HD: 3rd wind-aligned capillary ripple octave + natural broken
		// sun shimmer on tilted wave facets along the sun reflection path.
		const windVec = vec2( WIND_DIRECTION )
		const windPerp = vec2( -WIND_DIRECTION.y, WIND_DIRECTION.x )
		const capillaryUV = vec2(
			dot( waterUV, windVec ).mul( 18 ),
			dot( waterUV, windPerp ).mul( 10 )
		).sub( vec2( time.mul( 0.085 ), time.mul( 0.025 ) ) )
		const capillaryWave = texture( noiseTexture, capillaryUV ).rg.mul( 2 ).sub( 1 )
		const combinedWave = waterWave.add( capillaryWave.mul( 0.35 ) )

		// Wave-tilted normal for sun specular glints across the water ripples
		const glintFade = smoothstep( 65, 340, radialDist ).oneMinus()
		const rippleNormal = normalize( vec3(
			combinedWave.x.mul( 0.18 ),
			float( 1 ),
			combinedWave.y.mul( 0.28 )
		) )
		const reflectedRay = reflect( viewDir, rippleNormal )
		// Stretch the reflection lobe slightly in elevation so wave slopes catch
		// the low sun naturally without painting an artificial stripe.
		const anisoSunDir = normalize( vec3(
			sunDirection.x,
			sunDirection.y.sub( viewDir.y.mul( 0.55 ) ),
			sunDirection.z
		) )
		const sunSpecAlign = max( dot( reflectedRay, anisoSunDir ), 0 )
		const waveFacetMask = smoothstep( -0.1, 0.55, combinedWave.x.mul( 0.6 ).add( combinedWave.y.mul( 0.6 ) ) )

		const softSunShimmer = pow( sunSpecAlign, 90 ).mul( waveFacetMask ).mul( 0.24 )
		const crispSunGlints = pow( sunSpecAlign, 520 ).mul( 1.1 )
		const sunShimmer = softSunShimmer.add( crispSunGlints ).mul( glintFade ).mul( canopied.oneMinus() )
		const shimmerColor = mix( color( SUN_GLOW ), color( 0xFFF5DE ), clamp( crispSunGlints, 0, 1 ) )

		const blendedMist = mix( waterSurface, horizonMist, mistFade )
		return vec4( blendedMist.add( shimmerColor.mul( sunShimmer ) ), 1 )
	} )()

	const water = new Water( new PlaneGeometry( WATER_EXTENT, WATER_EXTENT ), material )
	water.rotation.x = - Math.PI / 2
	water.position.y = WATER_HEIGHT
	// Drawn after the rice and the village: what they hide of the water is never shaded.
	water.renderOrder = 1
	water.reflection = reflection
	water.add( reflection.target )
	return water
}
