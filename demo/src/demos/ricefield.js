/**
 * Ricefield — paddies out to where the mist takes them, and about 100,000 interactive
 * instanced rice stalks.
 * Demonstrates: .instances( count ) fed by storage buffers, wind through .positionFn( fn ) and
 * .colorFn( fn ), .widthFn( fn ), and a compute pass that cuts the rice around the cursor.
 * Level of detail: far paddies plant fewer stalks and .widthFn( fn ) draws them wider, in a
 * line of their own, so only the rice near the middle pays for curved blades. The water
 * mirrors a plainer rice still: two more lines over the same storage buffers, whose hooks
 * read no texture. And no stalk is drawn where the village has its land: the buffers hold
 * only the rice that stands, see ricefieldPlanting.js.
 * The generative farmsteads among the paddies are .surface() ribbons and billboard lines,
 * with .shadow( cast, receive ), painted like a background in gouache: washes of color, toon
 * light and one generated brush texture. What grows on their mounds sways in the same gusts
 * as the rice, through .positionFn( fn ). Now and then the wind itself is drawn over it all,
 * in a long light line, and seeds drift on it: .instances( count ) again, bent by .positionFn( fn ).
 */
import { animate, utils } from 'animejs'
import { MeshLine, rectanglePositions, straightLine } from 'makio-meshline'
import { abs, cameraPosition, clamp, color, dot, floor, Fn, fract, If, instanceIndex, max, mix, mod, normalize, positionWorld, pow, sin, smoothstep, storage, texture, time, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { AdditiveBlending, MathUtils, Plane, Raycaster, RepeatWrapping, StorageInstancedBufferAttribute, TextureLoader, Vector2, Vector3 } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile } from '@/makio/utils/detect'
import { mouse, onClick, onMove } from '@/makio/utils/input/mouse'
import { smoothstep as linearRamp } from '@/makio/utils/math'
import random, { seedRandom } from '@/makio/utils/random'
import { yieldStartup } from '@/standalone/webkitStartup'
import { createDemoControls } from '@/utils/demoControls'
import { createDemoHint } from '@/utils/demoHint'
import { createCanopy, createGround, createPaddies, LAND_REACH } from '@/utils/ricefieldLand'
import { createRicefieldPipeline } from '@/utils/ricefieldPipeline'
import { createPlanting, STALK_HEIGHT, textureReader } from '@/utils/ricefieldPlanting'
import { CLOUDS, createSky, createWater, MIRROR_ONLY, SKY_HORIZON, SUN_DIRECTION, VIEW_ONLY, WIND_DIRECTION } from '@/utils/ricefieldScenery'
import { bundColorFn, bundCutFn, createWindCompute, mirroredRiceFns, riceNodes, stalkColorFn } from '@/utils/ricefieldShading'
import { createVillage } from '@/utils/ricefieldVillage'
import { createVillageTextures } from '@/utils/ricefieldVillageTextures'

// Seeds drift in the air this far around the middle of the plain.
const SEED_REACH = 78
// A line of wind crosses WIND_TRAVEL units of the plain, WIND_LENGTH long or more, and sets
// out within WIND_REACH of the middle, to either side of the way it blows. It is in the air
// for WIND_SHARE of the time.
const WIND_TRAVEL = 104
const WIND_LENGTH = 24
const WIND_REACH = 62
const WIND_POINTS = 40
const WIND_SHARE = 0.3
// A cut takes most of a stalk off, but not all of it: it stands at this share of its height.
const CUT_HEIGHT = 0.25
// It grows back slowly up to this share, then eases out to its full height.
const REGROWN = ( CUT_HEIGHT + 1 ) / 2
// A stalk that was cut is back at its full height within this many frames.
const REGROWTH = 700
// The opening camera's azimuth: the village leaves this side of the paddies open.
const OPENING_THETA = 0.5
// The plain is always the same one, and the demo opens on the same village. R raises another
// and writes its seed to the console: ?fxseed=<seed> opens on that one.
const PLAIN_SEED = 'oobd5EW23din8gK5gpKSYA4LbLAySh6CYv8YFia3PQvkUW8KKWk'
const VILLAGE_SEED = 'ooC9bTYRot9JYBJLnXzsc3BRysMGQEt1NHmPhWo6w3unaaWisRS'
// A wide, soft bloom: the bright sky spills a little over whatever stands against it.
const BLOOM = {
	hd: { strength: 0.3, radius: 0.72, threshold: 0.72 },
	ultra: { strength: 0.34, radius: 0.78, threshold: 0.7 },
}

const raycaster = new Raycaster()
const pointer = new Vector2()
const groundPlane = new Plane( new Vector3( 0, 1, 0 ) )
const _intersectPoint = new Vector3()

// Ultra HD is the demo as it is meant to be seen. A phone opens on HD, and ?quality=hd or
// ?hd asks for it anywhere.
function requestedQuality() {
	const params = new URLSearchParams( window.location.search )
	const asked = params.get( 'quality' ) ?? ['ultra', 'hd'].find( quality => params.has( quality ) )
	return asked === 'ultra' || asked === 'hd' ? asked : isMobile ? 'hd' : 'ultra'
}

// The clouds of the sky, one of CLOUDS. ?clouds=heaps, towers or flock asks for a study of
// round clouds, kept to work on.
function requestedClouds() {
	const asked = new URLSearchParams( window.location.search ).get( 'clouds' )
	return CLOUDS.includes( asked ) ? asked : CLOUDS[0]
}

/** Where the cursor ray meets the ground, or null when it points at the sky. */
function pickGround() {
	pointer.set( mouse.normalizedX, -mouse.normalizedY )
	raycaster.setFromCamera( pointer, stage3d.camera )
	return raycaster.ray.intersectPlane( groundPlane, _intersectPoint )
}

/** rectanglePositions() draws in the XY plane: lay it flat around the paddy. */
function paddyBorder( { x, z, width, height } ) {
	const border = rectanglePositions( width, height, 4 )
	for ( let i = 0; i < border.length; i += 3 ) {
		border[i] += x
		border[i + 2] = border[i + 1] + z
		border[i + 1] = 0.02
	}
	return border
}

function stalkPositionFn( rice, isUltra ) {
	const { colorVariation, finalScale, gust, gustAlong, instanceTransform, scaleInfluence, windDirection, windStrength } = rice

	return Fn( ( [position] ) => {
		const scaledY = position.y.mul( finalScale )

		// The wind bends the top of a stalk the most, and the small rice the least.
		const heightFactor = position.y.div( STALK_HEIGHT )
		const bend = heightFactor.mul( heightFactor ).mul( scaleInfluence )
		const windDisplacement = bend.mul( windStrength )
		const gustDisplacement = bend.mul( gust ).mul( 1.35 )

		const finalX = instanceTransform.x.add( windDirection.x.mul( windDisplacement ) ).add( gustDisplacement.mul( WIND_DIRECTION.x ) )
		const finalZ = instanceTransform.z.add( windDirection.y.mul( windDisplacement ) ).add( gustDisplacement.mul( WIND_DIRECTION.y ) )
		// Bent blades dip a little, so a gust front visibly flattens the rice.
		const finalY = scaledY.sub( gustDisplacement.mul( 0.35 ) )

		if ( !isUltra ) return vec3( finalX, finalY, finalZ )

		// ULTRA HD: Smooth panicle arch (heavy grain ears bow over near the tip)
		// plus a secondary high-frequency tip flutter in the wind.
		const panicleArch = pow( smoothstep( 0.42, 1, heightFactor ), 1.85 ).mul( scaleInfluence )
		const flutterPhase = time.mul( 5.2 ).add( colorVariation.mul( 6.28 ) ).add( gustAlong.mul( 0.4 ) )
		const tipFlutter = sin( flutterPhase ).mul( 0.08 ).mul( panicleArch ).mul( gust.add( 0.35 ) )
		const archDir = normalize( windDirection.add( vec2( WIND_DIRECTION ).mul( 0.65 ) ) )
		const ultraX = finalX.add( archDir.x.mul( panicleArch.mul( 0.38 ).add( tipFlutter ) ) )
		const ultraZ = finalZ.add( archDir.y.mul( panicleArch.mul( 0.38 ).add( tipFlutter ) ) )
		const ultraY = finalY.sub( panicleArch.mul( 0.22 ) )

		return vec3( ultraX, ultraY, ultraZ )
	} )
}

export default class RicefieldExample {
	quality = requestedQuality()
	clouds = requestedClouds()
	mouseUniform = uniform( new Vector3( 1000, 0, 1000 ) ) // far away until the cursor moves
	shockwaveOrigin = uniform( new Vector3() )
	cutRing = uniform( new Vector2() ) // inner (x) and outer (y) radius of the shockwave
	mouseSpeedUniform = uniform( 1 )
	areaOfEffectUniform = uniform( 0 )
	mouseSpeed = 0
	pointerMoved = false
	// Frames left before every stalk stands at its full height again.
	unsettled = 0

	async init() {
		const noisePromise = new TextureLoader( stage3d.loadingManager() ).loadAsync( '/textures/noises/perlin/rgb-256x256.png' )
		noisePromise.catch( () => {} )
		const renderWarm = stage3d.warm( { background: SKY_HORIZON, far: 1600 } )
		renderWarm.catch( () => {} )

		// Build CPU-only procedural textures and paddy layout while WebGPU device & noise image load.
		this.paint = stage3d.own( createVillageTextures() )
		seedRandom( PLAIN_SEED )
		this.paddies = createPaddies()
		// Under the far rice, planted thin, the water wears the color of its canopy.
		this.canopy = stage3d.own( createCanopy( this.paddies ) )
		// The village takes ground from the rice: the planting, the bunds and the canopy read where.
		this.ground = stage3d.own( createGround() )

		await stage3d.initRender( { background: SKY_HORIZON, far: 1600 } )
		// Only the village casts and receives shadows.
		stage3d.renderer.shadowMap.enabled = true
		// Low over the paddies and facing the sun, so the canals mirror the sky.
		stage3d.orbit( 56, {
			target: [0, 6.5, 0],
			phi: 1.2,
			theta: OPENING_THETA,
			minPhi: 0.1,
			maxPhi: Math.PI * 0.45,
			minRadius: 20,
			maxRadius: 100,
		} )

		this.noiseTexture = stage3d.own( await noisePromise )
		this.noiseTexture.wrapS = RepeatWrapping
		this.noiseTexture.wrapT = RepeatWrapping
		// Let recorded pipeline compiles flush to GPU worker threads before planting & village build.
		await yieldStartup()
		// Level of detail: the paddies that keep every stalk are one planting of blades, and the
		// thinned ones another, where each stalk stands for a tuft. What a stalk keeps for good
		// is read off the same two textures the shaders use, once, as it is planted.
		const tones = { noise: textureReader( this.noiseTexture ), brush: textureReader( this.paint.paint ) }
		this.rice = [
			this.blades = stage3d.own( createPlanting( this.paddies.filter( paddy => paddy.thinning === 1 ), tones ) ),
			this.tufts = stage3d.own( createPlanting( this.paddies.filter( paddy => paddy.thinning > 1 ), tones ) ),
		]
		const seed = new URLSearchParams( window.location.search ).get( 'fxseed' ) ?? VILLAGE_SEED
		this.village = createVillage( this.noiseTexture, { clearAzimuth: OPENING_THETA, paddies: this.paddies, textures: this.paint, seed } )
		stage3d.add( this.village )
		this.announce()
		this.plant()
		this.pipeline = createRicefieldPipeline( BLOOM[this.quality] )
		this.createCompute()
		if ( stage3d.isWebGPU ) stage3d.renderer.compute( this.winds )
		this.createVisuals()
		this.createWind()
		this.createSeeds()
		this.createControls()

		this.hint = createDemoHint( 'Move to part the rice · click for a shockwave', { accent: '#fbbf24', hideAfter: 10000 } )
		stage3d.listen( onMove, this.onMouseMove )
		stage3d.listen( onClick, this.onMouseClick )
		stage3d.own( () => utils.remove( this.cutRing.value ) )
	}

	// The rice stands wherever the village leaves it room, and all over the plain while the
	// village hides: the ground is painted anew, then each planting fills its buffers.
	plant() {
		const { village, ground } = this
		ground.take( village.visible ? village.claims : [] )
		for ( const rice of this.rice ) rice.plant( village.visible ? ground.isTaken : null )
	}

	newVillage = () => {
		this.village.grow()
		this.announce()
		this.showVillage( true )
	}

	// A village worth keeping can be found again by its seed.
	announce() {
		console.info( `[ricefield] village seed ${this.village.seed} (open it again with ?fxseed=${this.village.seed})` )
	}

	toggleVillage = () => this.showVillage( !this.village.visible )

	// The rice keeps off the ground of the village, and takes it back once the village hides.
	// A line draws, and a compute pass cuts, as many stalks as its planting holds now:
	// `count` is the number of instances .instances( count ) set.
	showVillage( visible ) {
		this.village.show( visible )
		this.plant()
		for ( const rice of this.rice ) {
			rice.line.count = rice.cut.count = rice.count
			if ( rice.wind ) rice.wind.count = Math.max( 1, rice.count )
			if ( rice.mirror ) rice.mirror.count = rice.mirrored
		}
		if ( this.winds ) stage3d.renderer.compute( this.winds )
		this.controls.setPressed( 'village', visible )
	}

	// Everything the quality mode changes. The rice data and the compute survive a switch.
	createVisuals() {
		const isUltra = this.quality === 'ultra'
		this.sky = createSky( this.noiseTexture, this.paint.paint, isUltra, this.clouds )
		this.water = createWater( this.noiseTexture, isUltra, this.canopy, this.ground )
		stage3d.add( this.sky, this.water )
		this.createStalks( isUltra )
		this.createBorders( isUltra )
	}

	// Near the middle every stalk is a blade, curved in Ultra HD. Further out a stalk stands
	// for a tuft: always two points, and .widthFn() draws it wider the further apart it stands.
	// The water mirrors neither: it has a plainer rice of its own, over the same buffers.
	createStalks( isUltra ) {
		for ( const rice of this.rice ) {
			rice.line = this.riceLine( rice, isUltra && rice === this.blades, isUltra )
			if ( !isMobile || rice === this.blades ) rice.mirror = this.mirroredLine( rice )
		}
	}

	/** One instanced line for a planting of rice, bent along its points when `curved`. */
	riceLine( rice, curved, isUltra ) {
		const nodes = riceNodes( rice, this.noiseTexture )
		const segments = curved ? 5 : ( rice === this.tufts || ( isMobile && !stage3d.isWebGPU ) ? 1 : 2 )
		const line = new MeshLine()
			.lines( straightLine( STALK_HEIGHT, segments, true ) )
			.instances( rice.count )
			.lineWidth( 0.1 )
			.widthCallback( t => 1 - linearRamp( 0.4, 1, t ) )
			.colorFn( stalkColorFn( nodes, isUltra ) )
			.widthFn( Fn( ( [width] ) => width.mul( nodes.widthMultiplier ) ) )
			.positionFn( stalkPositionFn( nodes, curved ) )
			.autoResize()

		line.layers.set( VIEW_ONLY )
		stage3d.add( line )
		return line
	}

	/**
	 * The rice the water mirrors: the first stalks of a planting, an even share of it, each
	 * a single segment, in a line whose hooks read no texture. The reflection is a second
	 * render of the scene, and the rice is most of the scene: this line keeps that render cheap.
	 */
	mirroredLine( rice ) {
		const { positionFn, widthFn, colorFn } = mirroredRiceFns( riceNodes( rice, this.noiseTexture ) )
		const line = new MeshLine()
			.lines( straightLine( STALK_HEIGHT, 1, true ) )
			.instances( rice.mirrored )
			.lineWidth( 0.1 )
			.widthCallback( t => 1 - linearRamp( 0.4, 1, t ) )
			.colorFn( colorFn )
			.widthFn( widthFn )
			.positionFn( positionFn )
			.autoResize()

		line.layers.set( MIRROR_ONLY )
		stage3d.add( line )
		return line
	}

	createBorders( isUltra ) {
		this.borders = new MeshLine()
			.lines( this.paddies.map( paddyBorder ), true )
			.needsProgress( false )
			.color( 0x8E6A40 ) // sunlit earth
			.lineWidth( isUltra ? 0.18 : 0.15 )
			.miterLimit( 8 )
			.colorFn( bundColorFn( this.noiseTexture, isUltra ) )
			.discardFn( bundCutFn( this.ground ) )
			.autoResize()

		// A bund is too thin to tell in the water.
		this.borders.layers.set( VIEW_ONLY )
		stage3d.add( this.borders )
	}

	// The wind itself, drawn as a brush would, lightly and only now and then: a long stroke that
	// tapers at both ends, rides a gust over the rice, sways, rises and falls, and is gone.
	// One instanced line: a storage buffer gives each its place and its pace,
	// .positionFn( fn ) bends the straight line they all share into the way the wind went,
	// .widthCallback( fn ) tapers it and .opacityFn( fn ) lets it come and go.
	createWind() {
		const count = isMobile ? 5 : 8
		const draws = stage3d.own( new StorageInstancedBufferAttribute( count, 4 ) )
		for ( let i = 0; i < count; i++ ) draws.setXYZW( i, random(), random(), random(), random() )
		const draw = storage( draws ).element( instanceIndex ).toVar( 'windDraw' )
		const downwind = vec2( WIND_DIRECTION )
		const across = vec2( -WIND_DIRECTION.y, WIND_DIRECTION.x )
		const brush = this.paint.paint

		// A line is in the air for the first third of its turn, some seven seconds, then
		// waits for the next one, and sets out again from another place.
		const age = time.mul( draw.w.mul( 0.012 ).add( 0.036 ) ).add( draw.z.mul( 7 ) )
		const flight = fract( age ).div( WIND_SHARE ).min( 1 ).toVar( 'windFlight' )
		const journey = floor( age ).add( draw.x.mul( 31 ) )
		const place = fract( sin( journey.mul( 12.9898 ) ).mul( 43758.5453 ) ).toVar( 'windPlace' )
		const length = draw.x.mul( 14 ).add( WIND_LENGTH )
		const height = draw.y.mul( 5 ).add( 5.5 )

		// Where the wind was, `gone` units along its way: it sways across, and rises and falls.
		// `along` runs from the tail of the line, at 0, to its head, at 1. As the smoke of the
		// hearths does, the line never holds still: waves run down it from its head, which
		// cuts through the air, to its tail, which flutters most, like a streamer. They only
		// ever move it across and up, never back along its way, so it cannot loop.
		const way = ( gone, along ) => {
			const free = along.oneMinus()
			const ripple = sin( along.mul( 9 ).add( time.mul( 2.3 ) ).add( draw.y.mul( 40 ) ) ).mul( free ).mul( 1.1 )
			const lift = sin( along.mul( 6.5 ).add( time.mul( 1.7 ) ).add( draw.x.mul( 40 ) ) ).mul( free ).mul( 0.6 )
			const aside = place.mul( 2 ).sub( 1 ).mul( WIND_REACH ).add( sin( gone.mul( 0.15 ).add( draw.z.mul( 40 ) ) ).mul( 4.5 ) ).add( ripple )
			const ground = downwind.mul( gone.sub( WIND_TRAVEL / 2 ) ).add( across.mul( aside ) )
			return vec3( ground.x, height.add( sin( gone.mul( 0.11 ).add( draw.w.mul( 40 ) ) ).mul( 1.7 ) ).add( lift ), ground.y )
		}

		const wind = new MeshLine()
			.lines( straightLine( 1, WIND_POINTS - 1 ) )
			.instances( count )
			.color( 0xFFF7E2 )
			.lineWidth( 0.52 )
			// A brush stroke: it swells from a point, and thins away to another.
			.widthCallback( t => Math.sin( Math.PI * t ** 0.8 ) ** 1.4 )
			.transparent( true )
			// The lines leave the bounds of the one straight line they are bent from.
			.setFrustumCulled( false )
			// The line lies along x, from its tail at 0 to its head at 1.
			.positionFn( Fn( ( [position] ) => way( flight.mul( WIND_TRAVEL ).sub( position.x.oneMinus().mul( length ) ), position.x ) ) )
			.opacityFn( Fn( ( [alpha, progress, side] ) => {
				// It comes out of nothing, thins toward its tail, and never brushes the lens.
				const present = smoothstep( 0, 0.14, flight ).mul( smoothstep( 1, 0.78, flight ) )
				const clear = smoothstep( 7, 22, positionWorld.sub( cameraPosition ).length() )
				// Drawn with the brush of the village, a few bristles across: each leaves a streak
				// along the line. As in the smoke, the paint runs through the line, from its tail
				// to its head and faster than the line flies, so the air is seen to rush: a broad
				// layer of strokes, and a fine one that outruns it.
				const rushing = time.mul( 0.23 )
				const travel = progress.mul( 0.7 ).add( draw.z.mul( 5 ) ).sub( rushing )
				const bristles = texture( brush, vec2( side.mul( 0.024 ).add( draw.x.mul( 7 ) ), travel ) )
				const fine = texture( brush, vec2( side.mul( 0.06 ).add( draw.y.mul( 7 ) ), progress.mul( 1.6 ).sub( rushing.mul( 2.6 ) ) ) ).b
				// The brush is loaded at the head of the line and runs dry toward its tail, where
				// only the fullest bristles still leave paint.
				const dry = mix( 0.8, 0.52, progress )
				const stroke = smoothstep( dry, dry.add( 0.16 ), bristles.b.mul( 0.65 ).add( fine.mul( 0.35 ) ) ).mul( smoothstep( 0.15, 0.5, bristles.g ).mul( 0.45 ).add( 0.55 ) )
				// It blows in gusts that run with the paint: a gust swells the line as it passes,
				// and the line thins away toward both edges.
				const gust = sin( travel.mul( Math.PI * 5 ).add( draw.w.mul( 20 ) ) ).mul( 0.5 ).add( 0.5 )
				const reach = gust.mul( 0.45 ).add( 0.55 )
				const sideRatio = side.div( reach )
				const body = sideRatio.mul( sideRatio ).oneMinus().max( 0 )
				return alpha.mul( present ).mul( smoothstep( 0, 0.3, progress ) ).mul( clear ).mul( stroke ).mul( body ).mul( gust.mul( 0.4 ).add( 0.6 ) ).mul( 0.75 )
			} ) )
			.autoResize()
		wind.layers.set( VIEW_ONLY )
		stage3d.add( wind )
	}

	// Seeds adrift on the evening wind, one short instanced line each. A storage buffer holds
	// where each one set out, .positionFn( fn ) carries it downwind and back around, and
	// .colorFn( fn ) lights it up against the sun.
	createSeeds() {
		const count = isMobile ? 200 : 420
		const starts = stage3d.own( new StorageInstancedBufferAttribute( count, 4 ) )
		for ( let i = 0; i < count; i++ ) starts.setXYZW( i, random(), random(), random(), random() )
		const start = storage( starts ).element( instanceIndex ).toVar( 'seedStart' )
		const wind = vec2( WIND_DIRECTION )
		// A seed that leaves the air over the paddies downwind comes back in upwind.
		const adrift = mod( start.xz.mul( SEED_REACH * 2 ).add( wind.mul( time.mul( start.w.mul( 1.7 ).add( 1.3 ) ) ) ), SEED_REACH * 2 ).sub( SEED_REACH ).toVar( 'seedAdrift' )
		const bob = sin( time.mul( start.w.add( 0.5 ) ).add( start.x.mul( 40 ) ) )
		const aloft = start.y.mul( start.y ).mul( 16 ).add( 1.4 ).add( bob.mul( 0.7 ) ).toVar( 'seedAloft' )

		const seeds = new MeshLine()
			.lines( straightLine( 0.3, 1 ) )
			.instances( count )
			.needsProgress( false )
			.lineWidth( 0.045 )
			.transparent( true )
			// The seeds leave the bounds of their one short line as soon as they drift.
			.setFrustumCulled( false )
			// The line lies along x: turn it downwind, nose a little up.
			.positionFn( Fn( ( [position] ) => vec3( adrift.x.add( wind.x.mul( position.x ) ), aloft.add( position.x.mul( 0.25 ) ), adrift.y.add( wind.y.mul( position.x ) ) ) ) )
			.colorFn( Fn( () => {
				const toSeed = vec3( adrift.x, aloft, adrift.y ).sub( cameraPosition )
				// Against the sun a seed is a spark, with it barely a fleck. It fades before it
				// wraps around, and before it drifts into the lens.
				const sunDot = max( dot( normalize( toSeed ), vec3( SUN_DIRECTION ) ), 0 )
				const lit = sunDot.mul( sunDot ).mul( 0.8 ).add( 0.2 )
				const within = smoothstep( SEED_REACH, SEED_REACH * 0.8, max( abs( adrift.x ), abs( adrift.y ) ) ).mul( smoothstep( 9, 24, toSeed.length() ) )
				const twinkle = sin( time.mul( 2.2 ).add( start.z.mul( 60 ) ) ).mul( 0.3 ).add( 0.7 )
				return vec4( color( 0xFFF0C4 ), lit.mul( within ).mul( twinkle ) )
			} ) )
			.autoResize()
		seeds.build().material.blending = AdditiveBlending
		seeds.layers.set( VIEW_ONLY )
		stage3d.add( seeds )
	}

	// One compute pass per planting: the cursor and the shockwave cut the tufts like the blades.
	createCompute() {
		this.cuts = this.rice.map( rice => rice.cut = this.cutRice( rice ) )
		if ( stage3d.isWebGPU ) {
			this.winds = this.rice.map( rice => createWindCompute( rice, this.noiseTexture ) )
			this.cutAndWind = [...this.cuts, ...this.winds]
		}
	}

	cutRice( { count, stateBuffer, transformBuffer } ) {
		const currentScale = storage( stateBuffer ).element( instanceIndex ).x
		const instancePos = storage( transformBuffer ).element( instanceIndex )

		return stage3d.own( Fn( () => {
			const worldPos = vec3( instancePos.x, 0, instancePos.z )
			const mouseDist = worldPos.distance( this.mouseUniform )
			const shockwaveDist = worldPos.distance( this.shockwaveOrigin )
			const withinShockwave = shockwaveDist.greaterThanEqual( this.cutRing.x ).and( shockwaveDist.lessThanEqual( this.cutRing.y ) )

			If( withinShockwave, () => {
				currentScale.assign( CUT_HEIGHT )
			} ).Else( () => {
				// Falloff from 1 to 5 units, widened by the speed of the cursor.
				const reach = this.mouseSpeedUniform.mul( this.areaOfEffectUniform )
				const targetScale = smoothstep( reach, reach.mul( 5 ), mouseDist ).mul( 1 - CUT_HEIGHT ).add( CUT_HEIGHT )

				// Shrink instantly near the cursor, regrow slowly up to REGROWN, then ease out.
				If( targetScale.lessThan( currentScale ), () => {
					currentScale.assign( targetScale )
				} ).ElseIf( currentScale.lessThan( REGROWN ), () => {
					currentScale.addAssign( targetScale.sub( currentScale ).mul( 0.0016 ) )
				} ).Else( () => {
					currentScale.addAssign( targetScale.sub( currentScale ).mul( 0.05 ) )
				} )
			} )

			currentScale.assign( clamp( currentScale, CUT_HEIGHT, 1 ) )
		} )().compute( Math.max( 1, count ) ) )
	}

	createControls() {
		this.controls = createDemoControls( [
			{ id: 'ultra', label: 'Ultra HD', key: 'U', pressed: this.quality === 'ultra', title: 'Ultra HD: sun reflection path, crepuscular rays, curved 6-segment stalks & anisotropic leaf sheen (U)', onClick: this.toggleQuality },
			'divider',
			{ id: 'village', label: 'Village', key: 'V', pressed: true, title: 'Show or hide the village around the paddies (V)', onClick: this.toggleVillage },
			{ id: 'newVillage', label: 'New', key: 'R', title: 'Raise a new village (R)', onClick: this.newVillage },
		], { accent: '#fbbf24', label: 'Rice field controls' } )
	}

	toggleQuality = () => this.setQuality( this.quality === 'ultra' ? 'hd' : 'ultra' )

	setQuality( quality ) {
		if ( quality === this.quality ) return
		this.quality = quality
		for ( const visual of [...this.rice.flatMap( rice => rice.mirror ? [rice.line, rice.mirror] : [rice.line] ), this.borders, this.water, this.sky] ) visual.dispose()
		this.createVisuals()
		for ( const [name, value] of Object.entries( BLOOM[quality] ) ) this.pipeline.bloomPass[name].value = value
		this.controls.setPressed( 'ultra', quality === 'ultra' )
	}

	onMouseMove = () => {
		this.pointerMoved = true
		const hit = pickGround()
		if ( hit ) {
			this.mouseUniform.value.copy( hit )
			if ( this.areaOfEffectUniform.value < 0.2 ) this.areaOfEffectUniform.value = 0.2
		}
	}

	onMouseClick = () => {
		const hit = pickGround()
		if ( hit ) this.createShockwave( hit )
		this.hint.hide()
	}

	createShockwave( { x, z } ) {
		const ring = this.cutRing.value
		utils.remove( ring )
		this.shockwaveOrigin.value.set( x, 0, z )
		this.unsettled = REGROWTH

		// The ring widens as it rolls out over the whole plain.
		animate( ring, {
			x: { from: 1, to: LAND_REACH * 0.8 },
			y: { from: 6, to: LAND_REACH * 1.1 },
			duration: 2.6,
			ease: 'inOutQuad',
			onComplete: () => ring.set( 0, 0 ),
		} )
		// animate() writes the from values at once: the ring stays closed until its first tick.
		ring.set( 0, 0 )
	}

	update = dt => {
		const mx = mouse.moveX
		const my = mouse.moveY
		const distance = this.pointerMoved && ( mx !== 0 || my !== 0 ) ? Math.sqrt( mx * mx + my * my ) : 0
		this.mouseSpeed = MathUtils.lerp( this.mouseSpeed, distance / ( dt / 16 || 1 ), 0.15 )
		this.mouseSpeedUniform.value = MathUtils.clamp( 1 + this.mouseSpeed * 0.1, 1, 3 )

		// The area of effect grows back while the cursor moves and fades once it rests.
		const area = this.areaOfEffectUniform
		area.value = distance > 1 ? MathUtils.lerp( area.value, 1, 0.15 ) : area.value * 0.95

		// The rice only changes while something cuts it and, for a while after, as it grows
		// back: the rest of the time its compute passes rest too.
		if ( area.value > 0.001 || this.cutRing.value.y > 0 ) this.unsettled = REGROWTH
		if ( this.unsettled > 0 ) {
			this.unsettled--
			stage3d.renderer.compute( this.cutAndWind ?? this.cuts )
		} else if ( this.winds ) {
			stage3d.renderer.compute( this.winds )
		}
	}
}
