/**
 * Ricefield shading: the wind field every stalk samples, and the colors of the rice and its bunds.
 * None of it is MeshLine API. The demo only hands these nodes to its hooks.
 */
import { abs, cameraPosition, clamp, color, dot, float, Fn, fract, instanceIndex, length, max, min, mix, normalize, positionWorld, pow, reflect, sin, smoothstep, storage, texture, time, vec2, vec3, vec4 } from 'three/tsl'
import { StorageInstancedBufferAttribute } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { FIELD_HEIGHT, FIELD_WIDTH, MAX_THINNING, RICE_DETAIL, RICE_FALLOFF } from '@/utils/ricefieldLand'
import { STALK_HEIGHT } from '@/utils/ricefieldPlanting'
import { groundMist, mistOver, SUN_DIRECTION, SUN_GLOW, WIND_DIRECTION } from '@/utils/ricefieldScenery'

// The water mirrors fewer stalks than stand in it, each a plain spike this much wider.
const MIRRORED_WIDTH = 2.8

function computeWindState( instanceTransform, instanceState, noiseTexture ) {
	const storageScale = instanceState.x
	const finalScale = instanceTransform.w.mul( storageScale ).toVar( 'riceFinalScale' )
	const scaleInfluence = smoothstep( 0.55, 1, finalScale ).toVar( 'riceScaleInfluence' )

	// Domain-warped two-octave wind field: advect a coarse noise layer along
	// WIND_DIRECTION and use it to warp a finer layer and the gust phase so
	// wind waves curve and billow organically instead of forming straight stripes.
	const fieldUV = vec2( instanceTransform.x.div( FIELD_WIDTH ), instanceTransform.z.div( FIELD_HEIGHT ) ).toVar( 'riceFieldUV' )
	const windDrift = vec2( WIND_DIRECTION ).mul( time.mul( 0.075 ) )
	const windPrimary = texture( noiseTexture, fieldUV.mul( 0.75 ).sub( windDrift ) ).rgb.toVar( 'riceWindPrimary' )
	const windSecondaryUV = fieldUV.mul( 1.45 )
		.sub( windDrift.mul( 1.65 ) )
		.add( windPrimary.rg.sub( 0.5 ).mul( 0.38 ) )
	const windSecondary = texture( noiseTexture, windSecondaryUV ).rgb.toVar( 'riceWindSecondary' )
	const windDirection = windPrimary.rg.sub( 0.32 )
		.add( windSecondary.rg.sub( 0.38 ).mul( 0.65 ) )
		.toVar( 'riceWindDirection' )

	const gustAlong = instanceTransform.x.mul( WIND_DIRECTION.x ).add( instanceTransform.z.mul( WIND_DIRECTION.y ) )
	const gustAcross = instanceTransform.x.mul( -WIND_DIRECTION.y ).add( instanceTransform.z.mul( WIND_DIRECTION.x ) )
	const gustPhaseWarp = windPrimary.r.sub( 0.5 ).mul( 8.5 )
		.add( windSecondary.g.sub( 0.5 ).mul( 4.2 ) )
		.add( sin( gustAcross.mul( 0.085 ).add( time.mul( 0.35 ) ) ).mul( 2.2 ) )
	const gustWave = sin( gustAlong.mul( 0.21 ).add( gustPhaseWarp ).sub( time.mul( 1.75 ) ) ).mul( 0.5 ).add( 0.5 )
	const gustEnvelope = smoothstep( 0.24, 0.78, windPrimary.b.mul( 0.55 ).add( windSecondary.r.mul( 0.45 ) ) )
	const gust = pow( gustWave, 2.2 ).mul( gustEnvelope ).toVar( 'riceGust' )
	// Level of detail: far from the middle the rice is planted further apart, see thinningAt(),
	// and a stalk is drawn wider: one line then stands for a tuft. It stays a little slimmer
	// than the gap it fills, or it would read as a cone: the canopy on the water fills the rest.
	const fromMiddle = length( instanceTransform.xz ).toVar( 'riceFromMiddle' )
	const falloff = max( fromMiddle.sub( RICE_DETAIL ), 0 ).div( RICE_FALLOFF ).toVar()
	const thinning = min( falloff.mul( falloff ).add( 1 ), MAX_THINNING )
	const widthMultiplier = smoothstep( 0.1, 1, storageScale ).mul( 0.7 ).add( 0.3 ).mul( thinning.pow( 0.75 ) )
	const mist = mistOver( fromMiddle ).toVar( 'riceMist' )

	return { finalScale, gust, gustAlong, mist, scaleInfluence, widthMultiplier, windDirection, windSecondary }
}

/**
 * WebGPU compute pass that evaluates the per-stalk wind field once per frame per stalk,
 * writing compact `windA` and `windB` vec4 buffers for `riceNodes()` to read cheaply.
 */
export function createWindCompute( rice, noiseTexture ) {
	const { capacity, count, transformBuffer, stateBuffer } = rice
	const windA = stage3d.own( new StorageInstancedBufferAttribute( capacity, 4 ) )
	const windB = stage3d.own( new StorageInstancedBufferAttribute( capacity, 4 ) )
	const windAStorage = storage( windA, 'vec4' )
	const windBStorage = storage( windB, 'vec4' )
	const transformRead = storage( transformBuffer, 'vec4' ).toReadOnly()
	const stateRead = storage( stateBuffer, 'vec2' ).toReadOnly()

	const windCompute = stage3d.own( Fn( () => {
		const instanceTransform = transformRead.element( instanceIndex ).toVar( 'riceInstanceTransform' )
		const instanceState = stateRead.element( instanceIndex ).toVar( 'riceInstanceState' )
		const { finalScale, gust, mist, scaleInfluence, widthMultiplier, windDirection, windSecondary } = computeWindState( instanceTransform, instanceState, noiseTexture )
		windAStorage.element( instanceIndex ).assign( vec4( windDirection.x, windDirection.y, gust, widthMultiplier ) )
		windBStorage.element( instanceIndex ).assign( vec4( windSecondary.b, mist, scaleInfluence, finalScale ) )
	} )().compute( Math.max( 1, count ) ) )

	rice.windA = windA
	rice.windB = windB
	rice.wind = windCompute
	return windCompute
}

/**
 * What every stalk of a planting shares along its length, read from the two storage buffers
 * of the planting (see createPlanting() in ricefieldPlanting.js). What a stalk keeps for
 * good comes ready from there: only the wind is worked out here on WebGL2, or read from
 * precomputed storage vec4s on WebGPU.
 */
export function riceNodes( { transformBuffer, stateBuffer, windA, windB }, noiseTexture ) {
	// These values are invariant for the current/previous/next samples that
	// MeshLine evaluates for each vertex. Share them so wind and storage reads
	// are emitted once instead of three times in the vertex shader.
	const instanceTransform = storage( transformBuffer ).element( instanceIndex ).toVar( 'riceInstanceTransform' )
	const instanceState = storage( stateBuffer ).element( instanceIndex ).toVar( 'riceInstanceState' )
	const colorVariation = fract( sin( float( instanceIndex ).mul( 12.9898 ) ).mul( 43758.5453 ) ).toVar( 'riceColorVariation' )
	// From afar the plain is a patchwork of greens and golds, painted like the village: each
	// stalk carries its place in it, from green to gold, and how light or dark it stands there.
	const fieldTint = instanceTransform.y
	const shade = instanceState.y
	const windStrength = sin( time.mul( 0.45 ) ).mul( 0.25 ).add( 0.95 ).toVar( 'riceWindStrength' )

	if ( windA && windB ) {
		const preA = storage( windA, 'vec4' ).toReadOnly().element( instanceIndex ).toVar( 'riceWindA' )
		const preB = storage( windB, 'vec4' ).toReadOnly().element( instanceIndex ).toVar( 'riceWindB' )
		const gustAlong = instanceTransform.x.mul( WIND_DIRECTION.x ).add( instanceTransform.z.mul( WIND_DIRECTION.y ) )
		return {
			colorVariation,
			fieldTint,
			finalScale: preB.w,
			gust: preA.z,
			gustAlong,
			instanceTransform,
			mist: preB.y,
			scaleInfluence: preB.z,
			shade,
			widthMultiplier: preA.w,
			windDirection: preA.xy,
			windSecondary: vec3( 0, 0, preB.x ),
			windStrength,
		}
	}

	const wind = computeWindState( instanceTransform, instanceState, noiseTexture )
	return { colorVariation, fieldTint, ...wind, instanceTransform, shade, windStrength }
}

/** A blade at `progress` along it: lush paddy greens at the root and body, warming toward ripe chartreuse-gold only near the tip. */
function bladeColor( fieldTint, progress ) {
	const rootColor = mix( color( 0x0D2416 ), color( 0x202A0B ), fieldTint )
	const bodyColor = mix( color( 0x235E33 ), color( 0x5A781E ), fieldTint )
	const tipColor = mix( color( 0x629644 ), color( 0xB5A438 ), fieldTint )
	const bladeBody = mix( rootColor, bodyColor, smoothstep( 0, 0.55, progress ) )
	return mix( bladeBody, tipColor, smoothstep( 0.56, 1, progress ) )
}

/** `rgb` at a stalk, melting into the same mist as the water it stands in. `toStalk` looks from the eye to it. */
const misted = ( rgb, toStalk, mist, alpha ) => vec4( mix( rgb, groundMist( toStalk ), mist ), alpha )

/**
 * The rice the water mirrors: an even share of the stalks, drawn wider, standing still and
 * in the colors of a calm. A reflection is seen through ripples, so it needs no more, and
 * the vertex shader of these stalks reads no texture at all. Returns the hooks of that line.
 */
export function mirroredRiceFns( rice ) {
	const { fieldTint, finalScale, instanceTransform, mist, shade, widthMultiplier } = rice
	return {
		positionFn: Fn( ( [position] ) => vec3( instanceTransform.x, position.y.mul( finalScale ), instanceTransform.z ) ),
		widthFn: Fn( ( [width] ) => width.mul( widthMultiplier ).mul( MIRRORED_WIDTH ) ),
		colorFn: Fn( ( [lineColor, progress, side] ) => {
			const stalkPosition = vec3( instanceTransform.x, progress.mul( STALK_HEIGHT ).mul( finalScale ), instanceTransform.z )
			const toStalk = stalkPosition.sub( cameraPosition ).normalize()
			return misted( bladeColor( fieldTint, progress ).mul( side.mul( 0.075 ).add( 0.925 ) ).mul( shade ), toStalk, mist, lineColor.a )
		} ),
	}
}

export function stalkColorFn( rice, isUltra ) {
	const { fieldTint, finalScale, gust, instanceTransform, mist, scaleInfluence, shade, windDirection, windSecondary, windStrength } = rice
	const sunDirection = vec3( SUN_DIRECTION )

	return Fn( ( [lineColor, progress, side] ) => {
		const bladeBase = bladeColor( fieldTint, progress )

		// Calm troughs between gusts reveal deeper emerald-olive canopy shadow,
		// while passing gusts bend the upper blades into warm lime and amber-gold.
		const activeGust = gust.mul( scaleInfluence )
		const troughMask = smoothstep( 0, 0.35, activeGust ).oneMinus()
			.mul( smoothstep( 0.22, 0.72, windSecondary.b ).oneMinus() )
			.mul( smoothstep( 0.15, 0.85, progress ) )
		const troughColor = mix( color( 0x133822 ), color( 0x2D4412 ), fieldTint )
		const withTrough = mix( bladeBase, troughColor, troughMask.mul( 0.38 ) )

		const windMidColor = mix( color( 0x7EB53B ), color( 0xAFC23D ), fieldTint )
		const windTipColor = mix( color( 0xD8A63C ), color( 0xF0C054 ), fieldTint )
		const windPalette = mix( windMidColor, windTipColor, smoothstep( 0.45, 0.95, progress ) )
		const windColorMix = clamp( activeGust.mul( smoothstep( 0.22, 0.9, progress ) ).mul( 0.95 ), 0, 0.82 )
		const windShifted = mix( withTrough, windPalette, windColorMix )

		const shaded = windShifted.mul( side.mul( 0.075 ).add( 0.925 ) ).mul( shade )

		// Subtle warm rim shimmer on the steepest gust crests and backlit tips.
		const stalkPosition = vec3( instanceTransform.x, progress.mul( STALK_HEIGHT ).mul( finalScale ), instanceTransform.z )
		const viewVec = cameraPosition.sub( stalkPosition ).normalize()
		const towardSun = max( dot( viewVec.negate(), sunDirection ), 0 ).toVar()
		const towardSun2 = towardSun.mul( towardSun ).toVar()
		const crestRim = pow( activeGust, 2.2 ).mul( 0.18 )
			.add( towardSun2.mul( towardSun2 ).mul( towardSun ).mul( 0.14 ) )
			.mul( pow( progress, 2.6 ) )
			.mul( scaleInfluence )
		const lit = shaded.add( color( 0xFFBF5E ).mul( crestRim ) )

		if ( !isUltra ) return misted( lit, viewVec.negate(), mist, lineColor.a )

		// ULTRA HD: Anisotropic Kajiya-Kay leaf sheen, backlit subsurface
		// translucency (SSS), warm water-surface bounce light, and waterline AO.
		const bendSlope = progress.mul( 0.7 ).mul( scaleInfluence )
		const tangentX = windDirection.x.mul( windStrength ).add( activeGust.mul( WIND_DIRECTION.x ).mul( 1.45 ) ).mul( bendSlope )
		const tangentZ = windDirection.y.mul( windStrength ).add( activeGust.mul( WIND_DIRECTION.y ).mul( 1.45 ) ).mul( bendSlope )
		const bladeTangent = normalize( vec3( tangentX, float( 1 ), tangentZ ) )
		const halfVec = normalize( viewVec.add( sunDirection ) )
		const tDotH = dot( bladeTangent, halfVec )
		const sinTH = max( float( 1 ).sub( tDotH.mul( tDotH ) ), 0 )
		const sinTH2 = sinTH.mul( sinTH ).toVar()
		const sinTH4 = sinTH2.mul( sinTH2 ).toVar()
		const sinTH8 = sinTH4.mul( sinTH4 ).toVar()
		const anisoSpec = sinTH8.mul( sinTH8 ).mul( sinTH8 )
			.mul( smoothstep( 0.25, 0.95, progress ) )
			.mul( float( 1 ).sub( abs( side ).mul( 0.45 ) ) )
			.mul( activeGust.mul( 0.65 ).add( 0.35 ) )
			.mul( 0.22 )

		// Subsurface light transmission through thin leaf edges toward the low sun
		const edgeTranslucency = abs( side ).mul( 0.55 ).add( 0.45 )
		const sss = pow( towardSun, 3.2 )
			.mul( edgeTranslucency )
			.mul( smoothstep( 0.2, 0.95, progress ) )
			.mul( scaleInfluence )
			.mul( 0.24 )
		const sssColor = mix( color( 0x9CE042 ), color( 0xFFCA58 ), progress )

		// Golden bounce light reflected upward from the sunlit paddy water
		const waterBounceMask = smoothstep( 0.04, 0.22, progress )
			.mul( smoothstep( 0.24, 0.58, progress ).oneMinus() )
		const waterBounce = color( 0xFFAE52 ).mul( waterBounceMask.mul( 0.12 ) )
		const rootAO = smoothstep( 0, 0.14, progress ).mul( 0.22 ).add( 0.78 )

		const ultraLit = lit
			.mul( rootAO )
			.add( waterBounce )
			.add( sssColor.mul( sss ) )
			.add( color( 0xFFE3A8 ).mul( anisoSpec ) )

		return misted( ultraLit, viewVec.negate(), mist, lineColor.a )
	} )
}

/** A bund ends where the village takes the ground: for `.discardFn( fn )`. */
export const bundCutFn = ground => Fn( () => ground.covers( positionWorld.xz ).greaterThan( 0.5 ) )

// The bunds fade into the mist with the plain. ULTRA HD also shades them as damp earthen
// dykes, with soil grain and a wet specular glint facing the low sun.
export const bundColorFn = ( noiseTexture, isUltra ) => Fn( ( [baseColor, , side] ) => {
	const toEye = normalize( cameraPosition.sub( positionWorld ) )
	const misted = rgb => vec4( mix( rgb, groundMist( toEye.negate() ), mistOver( length( positionWorld.xz ) ) ), baseColor.a )
	if ( !isUltra ) return misted( baseColor.rgb )

	const soilSample = texture( noiseTexture, positionWorld.xz.mul( 0.14 ) ).rgb
	const dryEarth = mix( color( 0x5E4328 ), color( 0x9A7244 ), soilSample.r )
	const dampEdge = mix( dryEarth, color( 0x2E1F12 ), pow( abs( side ), 1.4 ).mul( 0.65 ) )
	const crownNormal = normalize( vec3( side.mul( 0.35 ), float( 1 ), side.mul( 0.2 ) ) )
	const wetDot = max( dot( reflect( toEye.negate(), crownNormal ), vec3( SUN_DIRECTION ) ), 0 ).toVar()
	const wet2 = wetDot.mul( wetDot ).toVar()
	const wet4 = wet2.mul( wet2 ).toVar()
	const wet8 = wet4.mul( wet4 ).toVar()
	const wet16 = wet8.mul( wet8 ).toVar()
	const wetGlint = wet16.mul( wet16 ).mul( wet4 )
		.mul( soilSample.g.mul( 0.7 ).add( 0.3 ) )
		.mul( 0.55 )
	return misted( dampEdge.add( color( SUN_GLOW ).mul( wetGlint ) ) )
} )
