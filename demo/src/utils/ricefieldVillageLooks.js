/**
 * Ricefield village looks: every village material, painted like a background in gouache.
 * A surface is laid in strokes of a brush, each one a color picked from a small palette, and
 * the light is toon light: a face is in the sun or in the shade, however it is turned.
 * Nothing is computed from the screen: where a wall meets the ground, or a lamp lights the
 * yard, a ribbon of shade or of light is laid over the picture. There is no relief and no
 * shine. None of it is MeshLine API: the village hands these nodes to the material of its
 * surface ribbons.
 */
import { abs, BRDF_Lambert, cameraPosition, cameraViewMatrix, color, diffuseColor, dot, exp, float, floor, Fn, fract, fwidth, interleavedGradientNoise, length, max, min, mix, normalView, output, positionLocal, positionViewDirection, positionWorld, pow, reference, renderGroup, screenCoordinate, sin, smoothstep, step, texture, time, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { AdditiveBlending, Color, LightingModel, MultiplyBlending, Vector4 } from 'three/webgpu'

import { groundMist, gustOver, mistOver, SUN_DIRECTION, SUN_GLOW, WIND_DIRECTION } from '@/utils/ricefieldScenery'

// Farmsteads are built in meters, then scaled into the scene.
export const VILLAGE_SCALE = 1.6
const M = VILLAGE_SCALE
/** The turf of a mound lies this far above the flooded plain, in meters. */
export const PLOT_HEIGHT = 0.3
// World units: no grass is rooted higher than the turf of a mound.
const TURF_HEIGHT = PLOT_HEIGHT * VILLAGE_SCALE + 0.02
/** How wide a blade of grass stands on the turf, in meters: the blades of a tuft stand side by side. */
export const BLADE_FOOT = 0.095

/**
 * The lights of the village: `sun` for a DirectionalLight, `sky` and `ground` for a
 * HemisphereLight. Sunlit paint keeps its color, a little warmed. The shade is never grey or
 * dark: it takes the mauve of the sky above, and the gold the plain sends back up from below.
 */
export const VILLAGE_LIGHT = {
	sun: { color: 0xFFE8AB, intensity: 2.3 },
	sky: { color: 0xAAA2BF, ground: 0xADA28B, intensity: Math.PI },
}

// Palettes, from the deepest tone a brush picks up to the lightest. The strokes of a surface
// are all taken from one of them, so a roof holds umber, ochre and straw side by side.
const STRAW = [0x5C4830, 0x8A6A3E, 0xB79050, 0xDDB96C, 0xF2D992]
const OLD_STRAW = [0x5E5240, 0x8A775A, 0xB39C76, 0xD2BC92, 0xEAD9B2]
const MOSS = [0x41603A, 0x66863F, 0x90A84E, 0xB6C066]
const CUT_STRAW = [0x47362A, 0x76593A, 0xAE8C56, 0xD9BA7C]
const CLAY = [0x8C7350, 0xB4966A, 0xD6BA8A, 0xEEDAAE]
const LIME = [0xC6B9A6, 0xE6DAC4, 0xF8F0E0, 0xFFFCF2]
const SHINGLE = [0x4C4238, 0x74685A, 0x9C8E78, 0xC0B298]
const TIMBER = [0x2C1F18, 0x4E3725, 0x7A5838, 0xA07E54]
const CHARRED = [0x141217, 0x29252B, 0x433D45, 0x5C555E]
const WORN_BOARDS = [0x5C4530, 0x886746, 0xB38E62, 0xD2B080]
const WASHI = [0xD0C2A2, 0xE8DCC0, 0xF8F0DC, 0xFFF9EA]
const INDIGO = [0x16305A, 0x234A80, 0x3A6CA8, 0x5E90C4]
const FIELDSTONE = [0x4C4852, 0x76717A, 0xA29B98, 0xC9C1B6]
// Cut stone, soft and grey, from its damp foot up to where the last light lies on it.
const GRANITE = [0x4A4C4C, 0x6E6C70, 0x9A9692, 0xC2BBAE, 0xE4DCC8]
const EARTH = [0x8C7250, 0xB6986A, 0xD7BD8E, 0xEEDCB2]
const TURF = [0x35663A, 0x4F833A, 0x74A440, 0x9EBC4C, 0xC6CF62]

// Aerial perspective: distance veils the village in the warm haze of the horizon, and the
// haze is brightest toward the low sun.
const toFragment = positionWorld.sub( cameraPosition ).toConst()
const distance = length( toFragment ).toConst()
const viewDirection = toFragment.div( distance ).toConst()
const sunward = max( dot( viewDirection, vec3( SUN_DIRECTION ) ), 0 ).toConst()
const hazeColor = mix( color( 0xE9A871 ), color( SUN_GLOW ), pow( sunward, 4 ) ).toConst()
const hazeAmount = exp( distance.mul( -0.0042 ) ).oneMinus().mul( pow( sunward, 2 ).mul( 0.24 ).add( 0.14 ) ).toConst()
const mistAmount = mistOver( length( positionWorld.xz ) ).toConst()

/** `rgb` seen through the evening haze, and through the mist that takes the far plain. */
export const veil = rgb => mix( mix( rgb, hazeColor, hazeAmount ), groundMist( viewDirection ), mistAmount )

/**
 * The orbiting camera flies over the farmsteads on its own side of the paddies. What comes
 * within 26 units of it fades out, and is gone at 12, so no roof or cedar ever fills the
 * view. This is an alpha for a material with alphaToCoverage: it thins out through the
 * samples of each pixel, and a little noise hides the steps from one sample to the next.
 * What stands low never fills the view: a lantern, a scarecrow or the foot of a wall stays whole.
 */
const near = smoothstep( 12, 26, distance ).toConst()
const faded = near.add( interleavedGradientNoise( screenCoordinate.xy ).sub( 0.5 ).mul( 0.25 ).mul( near.oneMinus().mul( 8 ).clamp() ) ).clamp()
export const presence = faded.oneMinus().mul( smoothstep( 4.4, 7, positionWorld.y ) ).oneMinus()

/**
 * `position`, carried by the wind: a little all the time, and much more on the crest of a
 * gust. `flex( reach )` says how far the wind can carry what stands `reach` above the turf,
 * so whatever is rooted in the ground keeps its foot there.
 */
export function windblown( position, flex ) {
	const carried = flex( max( position.y.sub( TURF_HEIGHT ), 0 ) ).mul( gustOver( position.xz ).mul( 1.1 ).add( 0.2 ) )
	return position.add( vec3( WIND_DIRECTION.x, 0, WIND_DIRECTION.y ).mul( carried ) )
}

/**
 * Toon light. A face the sun reaches at all is fully lit, with a soft edge where it turns
 * away, so the ground at the foot of a wall is as bright as the wall. The shadows the village
 * casts stay: they come with `lightColor`.
 */
class PaintedLight extends LightingModel {
	direct( { lightDirection, lightColor, reflectedLight } ) {
		const lit = smoothstep( 0, 0.22, dot( normalView, lightDirection ) )
		reflectedLight.directDiffuse.addAssign( lightColor.mul( lit ).mul( BRDF_Lambert( { diffuseColor: diffuseColor.rgb } ) ) )
	}

	indirect( { context } ) {
		const { ambientOcclusion, irradiance, reflectedLight } = context
		reflectedLight.indirectDiffuse.addAssign( irradiance.mul( BRDF_Lambert( { diffuseColor: diffuseColor.rgb } ) ) )
		reflectedLight.indirectDiffuse.mulAssign( ambientOcclusion )
	}
}

const paintedLighting = new PaintedLight()
const setupPaintedLighting = () => paintedLighting
const veiledOutput = vec4( veil( output.rgb ), output.a )
const shadowMapSizes = new WeakMap()

function shadowMapSize( shadow ) {
	let node = shadowMapSizes.get( shadow )
	if ( !node ) {
		node = reference( 'mapSize', 'vec2', shadow ).setGroup( renderGroup )
		shadowMapSizes.set( shadow, node )
	}
	return node
}

/**
 * A filter for `shadow.filterNode`: soft shadows with no grain. The hardware blends the four
 * texels around a tap, so four taps two texels apart weigh sixteen texels evenly: a shadow
 * fades over four of them, and the brush of `paint` wobbles where its edge falls.
 */
export const softShadow = paint => Fn( ( { depthTexture, shadowCoord, shadow } ) => {
	const texel = vec2( 1 ).div( shadowMapSize( shadow ) ).toConst()
	const wobble = texture( paint, positionWorld.xz.add( positionWorld.y ).div( 6 ) ).rg.sub( 0.5 ).mul( 2.6 )
	const middle = shadowCoord.xy.add( wobble.mul( texel ) ).toConst()
	let lit = float( 0 )
	for ( const x of [-1, 1] ) {
		for ( const y of [-1, 1] ) {
			lit = lit.add( texture( depthTexture, middle.add( vec2( x, y ).mul( texel ) ) ).compare( shadowCoord.z ) )
		}
	}
	return lit.div( 4 )
} )

/**
 * Hand `look` to the material of a surface ribbon. A look with `color` is lit like a
 * painting. A look with `shade` or `glow` is laid over the picture instead: it multiplies
 * what is under it, or adds to it, by its alpha.
 */
export function paint( material, { color: wash, emissive, normal, position, shade, glow, fadeNear = false, userData } ) {
	if ( userData ) Object.assign( material.userData, userData )
	if ( shade || glow ) {
		material.transparent = true
		material.depthWrite = false
		material.premultipliedAlpha = true
		material.blending = shade ? MultiplyBlending : AdditiveBlending
		material.outputNode = shade ?? glow
		return
	}
	material.colorNode = wash
	if ( emissive ) material.emissiveNode = emissive
	if ( normal ) material.normalNode = normal
	if ( position ) material.positionNode = position
	material.setupLightingModel = setupPaintedLighting
	// Only tall structures (y > 4.4) ever fade near the camera; keeping Early-Z on low ground saves TBDR fillrate.
	if ( fadeNear ) {
		material.alphaToCoverage = true
		material.opacityNode = presence
	}
	material.outputNode = veiledOutput
}

/** 1 on the integer lines of `coord`, antialiased, and faded to its mean once thinner than a pixel. */
function gridLine( coord, halfWidth ) {
	const c = coord.toConst()
	const pixel = max( fwidth( c ), 0.0001 ).toConst()
	const offset = abs( fract( c.add( 0.5 ) ).sub( 0.5 ) )
	const line = smoothstep( pixel.negate(), pixel, float( halfWidth ).sub( offset ) )
	return mix( line, halfWidth * 2, smoothstep( 0.15, 0.45, pixel ) )
}

/** The color of `palette` at `at`, from 0 for its deepest tone to 1 for its lightest. Between two tones the paint is mixed. */
function pick( palette, at ) {
	const t = at.toConst()
	const steps = palette.length - 1
	return palette.slice( 1 ).reduce( ( mixed, tone, i ) => mix( mixed, color( tone ), smoothstep( i / steps, ( i + 1 ) / steps, t ) ), color( palette[0] ) )
}

function pickNodes( stops, at ) {
	const t = at.toConst()
	const steps = stops.length - 1
	return stops.slice( 1 ).reduce( ( mixed, stop, i ) => mix( mixed, stop, smoothstep( i / steps, ( i + 1 ) / steps, t ) ), stops[0] )
}

/** `rgb` in a painted shade, cooler than a darker copy of itself. */
const shaded = ( rgb, amount ) => {
	const base = rgb.toConst()
	return mix( base, base.mul( vec3( 0.56, 0.56, 0.76 ) ), amount )
}

/**
 * The look of each material: `color`, and optionally `emissive`, `normal` and `position`, or
 * `shade` or `glow` for a ribbon laid over the picture. Patterns are in world units. u runs
 * along a ribbon and uv.y across it: 1 on the top edge of an upright band and on the lower
 * edge of a roof course.
 */
export function createVillageLooks( noise, textures ) {
	const along = uv().x.toConst()
	const across = uv().y.toConst()
	const height = positionWorld.y.toConst()
	const ground = positionWorld.xz.toConst()
	const face = vec2( along, height ).toConst()
	const broad = ( scale, offset = 0 ) => texture( noise, ground.mul( scale ).add( offset ) )
	// The brush, laid twice over `coords`: once in strokes `far` world units long, which read
	// from across the paddies, and once in strokes `near` units long, which read from the yard.
	// r broad strokes laid every way, g long strokes along v, b the streaks of their bristles,
	// a thin accents darker or lighter than one half.
	const brushed = ( coords, far, near ) => {
		const c = coords.toConst()
		return {
			far: texture( textures.paint, c.div( far ) ).toConst(),
			near: texture( textures.paint, c.div( near ).add( 0.37 ) ).toConst(),
		}
	}
	// Long strokes, as for straw or the grain of a board: 0 to 1, about one half.
	const drawn = strokes => strokes.far.g.mul( 0.5 ).add( strokes.near.g.mul( 0.34 ) ).add( strokes.far.r.mul( 0.16 ) ).toConst()
	// Broad strokes, as for plaster or earth.
	const daubed = strokes => strokes.far.r.mul( 0.55 ).add( strokes.near.r.mul( 0.3 ) ).add( strokes.near.g.mul( 0.15 ) ).toConst()
	// The bristles leave a stroke streaked, and a few thin accents stand darker or lighter.
	const streaked = ( rgb, strokes, amount = 0.16 ) => rgb.mul( strokes.near.b.sub( 0.75 ).mul( amount ).add( 1 ) )
	const accented = ( rgb, strokes, dark, light, amount = 0.6 ) => {
		const accent = strokes.near.a
		return mix( mix( rgb, color( dark ), smoothstep( 0.42, 0.22, accent ).mul( amount ) ), color( light ), smoothstep( 0.6, 0.82, accent ).mul( amount * 0.8 ) )
	}
	// From the foot of a wall, where the damp rises, up to where it is dry.
	const rising = smoothstep( 0.5, 3.4, height ).toConst()
	const foot = smoothstep( 1.5, 0.45, height ).toConst()

	// Turf: the same paint wherever grass grows, so a path, a bank and a blade can all melt
	// into it. Deep green in its hollows, sunny yellow-green on its rises, small pale flowers.
	const turfStrokes = brushed( ground, 15, 4.6 )
	const lush = broad( 0.012, 0.4 ).g.mul( 0.9 ).add( broad( 0.05, 0.7 ).r.mul( 0.3 ) ).sub( 0.32 )
	const turfTone = lush.add( daubed( turfStrokes ).sub( 0.5 ).mul( 0.55 ) ).clamp().toConst()
	const turf = accented( pick( TURF, turfTone ), turfStrokes, 0x30603A, 0xD6DA74, 0.4 ).toConst()
	const flowers = smoothstep( 0.78, 0.92, texture( textures.paint, ground.div( 3.1 ) ).a ).mul( smoothstep( 0.5, 0.62, broad( 0.035, 0.2 ).b ) )
	const lawn = mix( turf, color( 0xFFF3C4 ), flowers.mul( 0.9 ) ).toConst()
	// The bank of a mound darkens down to the water.
	const meadow = mix( color( 0x234F38 ), lawn, smoothstep( -0.05, 0.42, height ) )

	// Grass is a row of tiny upright gables, one blade every BLADE_FOOT (see tuft() in the
	// village), so across a blade uv.y is one half on the turf and 0 or 1 at its tip. Its foot
	// is the turf it stands on. One tuft dries pale to its tips, the next stays deep green. It
	// takes the light as the ground does: it is in the shade when the turf under it is.
	const tapering = abs( fract( along.div( BLADE_FOOT * M ) ).mul( 2 ).sub( 1 ) ).oneMinus()
	const tall = abs( across.sub( 0.5 ) ).mul( 2 ).mul( tapering ).clamp()
	const tuftTone = texture( textures.paint, ground.div( 2.3 ) ).r
	const tip = pick( TURF, turfTone.add( tuftTone.sub( 0.36 ).mul( 0.95 ) ).clamp() )
	const blade = mix( turf, tip, smoothstep( 0.02, 0.85, tall ) )
	// The wind lays the grass over by its tips: what is above the turf moves, a root does not.
	// A surface line is built in world units, so its local position is where it stands.
	const blown = windblown( positionLocal, reach => reach.mul( 0.5 ) )

	// Thatch: strokes of straw down the slope, pale at the sunny ridge and browner down to
	// the eaves, older and greyer from one farmstead to the next, with moss low on the roof.
	const strawStrokes = brushed( face, vec2( 7.5, 9 ), vec2( 2.7, 3.6 ) )
	const roofRise = smoothstep( 3.6, 13.5, height ).toConst()
	const strawTone = roofRise.mul( 0.4 ).add( 0.24 ).add( drawn( strawStrokes ).sub( 0.5 ).mul( 0.8 ) ).clamp().toConst()
	const age = smoothstep( 0.36, 0.7, broad( 0.0045, vec2( 0.13, 0.71 ) ).b ).mul( 0.8 )
	const moss = smoothstep( 0.5, 0.74, broad( 0.05 ).r.mul( 0.55 ).add( strawStrokes.far.r.mul( 0.45 ) ) ).mul( roofRise.oneMinus() ).mul( 0.75 )
	// Japanese thatch is combed smooth: only a darker line tells one course from the next
	// (uv.y is 1 at a course's lower edge).
	const lap = smoothstep( 0.72, 1, across ).mul( -0.13 ).add( 1 )
	const straw = mix( mix( pick( STRAW, strawTone ), pick( OLD_STRAW, strawTone ), age ), pick( MOSS, strawTone ), moss )
	const thatch = accented( streaked( straw, strawStrokes ), strawStrokes, 0x4A3826, 0xF6E4AA ).mul( lap )
	// Seen against the low sun, straw glows: a little all over the roof, and most along its
	// silhouette.
	const rim = pow( abs( dot( normalView, positionViewDirection ) ).oneMinus(), 2 ).mul( 0.9 ).add( 0.16 ).mul( pow( sunward, 3 ) )

	// The cut face of the thatch along the eaves, and its underside. The cut shows the roof's
	// layers in strokes along the eave: old dark reed below, newer straw above.
	const cutStrokes = brushed( vec2( across.mul( 0.9 ), along ), vec2( 2.4, 6 ), vec2( 0.9, 2.2 ) )
	const thatchEdge = streaked( pick( CUT_STRAW, across.mul( 0.5 ).add( 0.2 ).add( drawn( cutStrokes ).sub( 0.5 ).mul( 0.7 ) ).clamp() ), cutStrokes, 0.2 )

	// Walls, in broad strokes. Earthen plaster and lime storehouse walls share one shader graph
	// parameterized by per-batch palette and wash weights so Three compiles a single pipeline.
	const wallStrokes = brushed( face, vec2( 9, 7 ), vec2( 3.1, 2.6 ) )
	const wallTone = daubed( wallStrokes ).sub( 0.5 )
	const eaveShade = smoothstep( 0.45, 1, across ).mul( 0.5 ).toConst()
	const runs = smoothstep( 0.45, 0.2, wallStrokes.near.a ).mul( smoothstep( 0.3, 1, across ) ).mul( 0.3 )
	const wallC0 = uniform( new Color() ).onObjectUpdate( ( { material } ) => material.userData.wall.c0 )
	const wallC1 = uniform( new Color() ).onObjectUpdate( ( { material } ) => material.userData.wall.c1 )
	const wallC2 = uniform( new Color() ).onObjectUpdate( ( { material } ) => material.userData.wall.c2 )
	const wallC3 = uniform( new Color() ).onObjectUpdate( ( { material } ) => material.userData.wall.c3 )
	const wallFoot = uniform( new Color() ).onObjectUpdate( ( { material } ) => material.userData.wall.foot )
	const wallParams = uniform( new Vector4() ).onObjectUpdate( ( { material } ) => material.userData.wall.params )
	const wallRuns = uniform( 0 ).onObjectUpdate( ( { material } ) => material.userData.wall.runs )
	const sharedWall = shaded(
		mix(
			pickNodes( [wallC0, wallC1, wallC2, wallC3], rising.mul( wallParams.x ).add( wallParams.y ).add( wallTone.mul( wallParams.z ) ).clamp() ),
			wallFoot,
			foot.mul( wallParams.w ),
		),
		eaveShade.add( runs.mul( wallRuns ) ),
	)
	const wallLook = ( palette, footHex, params, runsWeight ) => ( {
		color: sharedWall,
		fadeNear: true,
		userData: {
			wall: {
				c0: new Color( palette[0] ),
				c1: new Color( palette[1] ),
				c2: new Color( palette[2] ),
				c3: new Color( palette[3] ),
				foot: new Color( footHex ),
				params: new Vector4( ...params ),
				runs: runsWeight,
			},
		},
	} )

	// Boards: every board its own tone, the grain drawn down it, a thin dark seam between two.
	// Timber, yakisugi (char) and veranda deck share one board shader graph.
	const boardWidth = 0.3 * M
	const boardTone = fract( sin( floor( along.div( boardWidth ) ).mul( 12.9898 ) ).mul( 43758.5453 ) ).toConst()
	const seams = gridLine( along.div( boardWidth ), 0.035 ).mul( -0.45 ).add( 1 ).toConst()
	const grain = brushed( face, vec2( 3.4, 8 ), vec2( 1.2, 3.2 ) )
	const boardAt = boardTone.mul( 0.34 ).add( rising.mul( 0.2 ) ).add( 0.16 ).add( drawn( grain ).sub( 0.5 ).mul( 0.62 ) ).clamp().toConst()
	const timberBoards = streaked( pick( TIMBER, boardAt ), grain, 0.3 ).mul( seams )
	const boardC0 = uniform( new Color() ).onObjectUpdate( ( { material } ) => material.userData.boards.c0 )
	const boardC1 = uniform( new Color() ).onObjectUpdate( ( { material } ) => material.userData.boards.c1 )
	const boardC2 = uniform( new Color() ).onObjectUpdate( ( { material } ) => material.userData.boards.c2 )
	const boardC3 = uniform( new Color() ).onObjectUpdate( ( { material } ) => material.userData.boards.c3 )
	const boardShade = uniform( 0 ).onObjectUpdate( ( { material } ) => material.userData.boards.shade )
	const sharedBoards = shaded( streaked( pickNodes( [boardC0, boardC1, boardC2, boardC3], boardAt ), grain, 0.3 ).mul( seams ), eaveShade.mul( boardShade ) )
	const boardLook = ( palette, shade ) => ( {
		color: sharedBoards,
		fadeNear: true,
		userData: {
			boards: {
				c0: new Color( palette[0] ),
				c1: new Color( palette[1] ),
				c2: new Color( palette[2] ),
				c3: new Color( palette[3] ),
				shade,
			},
		},
	} )

	// Shoji & windows: lit and unlit bays share one shader graph per lattice style via `userData.lit`.
	const panel = 0.83 * M
	const board = step( across, 0.17 ).toConst()
	const kumiko = max( max( gridLine( along.div( panel ), 0.04 ), gridLine( along.div( panel / 4 ), 0.06 ) ), gridLine( across.sub( 0.17 ).mul( 9 / 0.83 ), 0.07 ) ).toConst()
	const washi = pick( WASHI, across.mul( 0.3 ).add( 0.35 ).add( wallTone.mul( 0.6 ) ).clamp() ).toConst()
	const paper = mix( mix( washi, color( 0x3A281C ), kumiko ), timberBoards, board )
	const flicker = sin( time.mul( 2.3 ).add( positionWorld.x.mul( 0.7 ) ) ).mul( 0.04 )
		.add( sin( time.mul( 5.1 ).add( positionWorld.z ) ).mul( 0.03 ) )
		.add( 1 )
		.toConst()
	const pool = texture( noise, vec2( along.mul( 0.11 ), 0.37 ) ).r.mul( 0.9 ).add( 0.55 )
	const lamp = color( 0xFFA24A ).mul( flicker ).mul( pool ).mul( across.mul( -0.45 ).add( 1.15 ) ).mul( 1.5 ).toConst()
	const uBayLit = uniform( 0 ).onObjectUpdate( ( { material } ) => material.userData.lit ?? 0 )
	const lamplight = lamp.mul( kumiko.oneMinus() ).mul( board.oneMinus() ).mul( uBayLit )
	// A small window: the same lattice, without the board.
	const bars = max( gridLine( along.div( panel / 4 ), 0.07 ), gridLine( across.mul( 4 ), 0.06 ) ).toConst()
	const pane = mix( washi, color( 0x3A281C ), bars )
	const windowLight = lamp.mul( bars.oneMinus() ).mul( uBayLit )
	// Koshi-do: an entrance door of close-set vertical slats, the lamp showing between them.
	const slats = gridLine( along.div( 0.075 * M ), 0.3 ).toConst()
	const door = mix( washi.mul( 0.55 ), color( 0x33241A ), slats )
	// Noren: an indigo cloth in three panels over the entrance, with the white ring of a family crest.
	const cloth = 1.5 * M
	const slit = gridLine( along.div( cloth / 3 ), 0.012 ).mul( step( across, 0.7 ) )
	const crest = length( vec2( along.sub( cloth / 2 ), across.sub( 0.5 ).mul( 0.8 * M ) ) ).toConst()
	const ring = smoothstep( 0.17 * M, 0.2 * M, crest ).oneMinus().mul( smoothstep( 0.1 * M, 0.13 * M, crest ) )
	const noren = mix( pick( INDIGO, across.mul( 0.5 ).add( 0.2 ).add( wallTone.mul( 0.5 ) ).clamp() ), color( 0xF6F1E4 ), ring ).mul( slit.mul( -0.75 ).add( 1 ) )

	// Shingles: split cedar, weathered silver, laid in courses down the slope. A darker line
	// runs under every course (uv.y is 1 along the eave).
	const shingleStrokes = brushed( face, vec2( 3.4, 4.4 ), vec2( 1.2, 1.6 ) )
	const courses = gridLine( across.mul( 7 ), 0.07 )
	const shingles = streaked( pick( SHINGLE, across.oneMinus().mul( 0.3 ).add( 0.22 ).add( drawn( shingleStrokes ).sub( 0.5 ).mul( 0.85 ) ).clamp() ), shingleStrokes, 0.3 ).mul( courses.mul( -0.22 ).add( 1 ) )

	// Dry-stone wall: every broad stroke is a stone, mossy near the water.
	const stones = brushed( vec2( along, height.add( across.mul( 1.3 ) ) ), 2.4, 0.9 )
	const wet = smoothstep( 0.9, 0.3, height )
	const stone = mix( pick( FIELDSTONE, stones.far.r.mul( 0.85 ).add( stones.near.r.sub( 0.5 ).mul( 0.3 ) ).clamp() ), color( 0x62833E ), wet.mul( stones.far.g ).mul( 0.85 ) )

	// Cut stone, as of a lantern: one soft grey wash up its height, the same that runs up a
	// stone carved in one line (see carved() in the village), under a few broad strokes.
	const graniteTone = pick( GRANITE, smoothstep( -0.9, 3.2, height ).add( daubed( brushed( face, 2.2, 0.8 ) ).sub( 0.5 ).mul( 0.14 ) ).clamp() ).toConst()

	// A yard of packed earth, worn pale where people walk. Its edges are brushed into the
	// turf, so a path has no outline.
	const earthStrokes = brushed( ground, 8, 2.8 )
	const worn = smoothstep( 0.04, 0.34, min( across, across.oneMinus() ).add( earthStrokes.far.r.sub( 0.5 ).mul( 0.26 ) ) )
	const earth = mix( lawn, pick( EARTH, daubed( earthStrokes ).mul( 0.9 ).add( 0.05 ) ), worn )

	// Painted shade and painted light, laid over the ground. Shade gathers where a wall
	// stands on the turf (uv.y is 0 against the wall of a loop around it), cool like every
	// shade here. Lamplight spills from a lit facade in a pool that thins toward its ends:
	// its ribbon tapers, and across it uv.y is one half along its middle.
	const kept = near
	const shadeFalloff = smoothstep( 1, 0.08, across ).toConst()
	const gathered = shadeFalloff.mul( shadeFalloff ).mul( 0.62 ).mul( kept ).toConst()
	const contact = vec4( vec3( 0.5, 0.5, 0.72 ).mul( gathered ), gathered )
	const spilled = pow( abs( across.sub( 0.5 ) ).mul( 2 ).oneMinus().clamp(), 1.6 ).mul( flicker ).mul( kept )
	const lampPool = vec4( color( 0xFF9A40 ).mul( spilled ).mul( 0.34 ), 0 )

	return {
		thatch: { color: thatch, emissive: color( SUN_GLOW ).mul( rim ).mul( 0.5 ), fadeNear: true },
		thatchEdge: { color: thatchEdge, fadeNear: true },
		plaster: wallLook( CLAY, 0x86904F, [0.4, 0.3, 0.7, 0.45], 0 ),
		white: wallLook( LIME, 0xA5AF82, [0.35, 0.42, 0.6, 0.42], 1 ),
		wood: boardLook( TIMBER, 1 ),
		char: boardLook( CHARRED, 0 ),
		deck: boardLook( WORN_BOARDS, 0 ),
		shoji: { color: paper, emissive: lamplight, fadeNear: true, userData: { lit: 1 } },
		paper: { color: paper, emissive: lamplight, fadeNear: true, userData: { lit: 0 } },
		window: { color: pane, emissive: windowLight, userData: { lit: 1 } },
		pane: { color: pane, emissive: windowLight, userData: { lit: 0 } },
		door: { color: door, emissive: lamp.mul( slats.oneMinus() ).mul( 0.55 ) },
		noren: { color: noren },
		shingles: { color: shingles, fadeNear: true },
		stone: { color: stone },
		// It keeps a part of its wash whatever the light, so its shaded faces stay soft.
		granite: { color: graniteTone.mul( 0.78 ), emissive: graniteTone.mul( 0.34 ) },
		earth: { color: earth },
		grass: { color: meadow },
		blade: { color: blade, normal: vec3( 0, 1, 0 ).transformDirection( cameraViewMatrix ), position: blown },
		contact: { shade: contact },
		lampPool: { glow: lampPool },
	}
}
