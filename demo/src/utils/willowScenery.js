/**
 * Where the willow stands at the end of the day: an islet in a lake under a low sun, with
 * far shores in the haze. The lake is a real mirror, a planar reflection of the scene, which
 * swells and wind ripples bend. Grass, shores and fluff are MeshLines placed in the vertex
 * shader. The tree's shadow on the grass and the water is read from its shade (see
 * willowShade.js), and the light in the air is the render pipeline's (see willowPipeline.js).
 */
import { MeshLine } from 'makio-meshline'
import { atan, cameraPosition, cameraViewMatrix, color, cos, distance, dot, exp, float, Fn, hash, instanceIndex, length, max, mix, mod, normalize, positionLocal, positionWorld, pow, reflect, reflector, screenUV, sin, smoothstep, texture, time, uv, vec2, vec3, vec4 } from 'three/tsl'
import { AdditiveBlending, AlwaysDepth, BackSide, BufferAttribute, BufferGeometry, CircleGeometry, DataTexture, DataUtils, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, MathUtils, Mesh, MeshBasicNodeMaterial, RepeatWrapping, RGBAFormat, SphereGeometry, Vector3 } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile } from '@/makio/utils/detect'
import { random } from '@/makio/utils/random'
import { times } from '@/utils/points'
import { gustAt, WIND, windAt } from '@/utils/willowPhysics'
import { MOUND } from '@/utils/willowTree'

/** Toward the sun: low enough to stand behind the crown of the tree as the demo opens. */
export const SUN = new Vector3( -0.433, 0.215, -0.888 ).normalize()

const ISLET_RADIUS = 8.4
const FLUFF = 420
export const VIEW_ONLY = 1
const FLUFF_BOX = [36, 13, 36]
// Far shores: how far away, how tall, and how much of their colour the haze leaves.
const SHORES = [[150, 9, 0.34], [105, 5.5, 0.5]]

const HAZE = color( 0xeec39a )

/** How much of the low sun a view ray looks into, 0 to 1. */
export const intoSun = ( point, sharpness ) => pow( max( dot( normalize( point.sub( cameraPosition ) ), SUN ), 0 ), sharpness )

/** Distance swallows colour into the warm haze at the horizon. */
export const hazed = ( tone, point ) => mix( tone, HAZE, smoothstep( 14, 70, distance( cameraPosition, point ) ) )

// Ground in the sun is warm, ground in the tree's shade is dim and takes the sky's blue.
const sunlit = ( tone, sun ) => tone.mul( mix( vec3( 0.52, 0.6, 0.72 ), vec3( 1.14, 1.06, 0.9 ), sun ) )

// The islet's outline is a wobbly circle: how far the shore is from the trunk, in each direction.
const shoreCpu = angle => ISLET_RADIUS * ( 1 + 0.13 * Math.sin( angle * 2 + 0.7 ) + 0.08 * Math.sin( angle * 3 + 2.1 ) + 0.05 * Math.sin( angle * 5 + 4.2 ) )
const shoreAt = angle => sin( angle.mul( 2 ).add( 0.7 ) ).mul( 0.13 ).add( sin( angle.mul( 3 ).add( 2.1 ) ).mul( 0.08 ) ).add( sin( angle.mul( 5 ).add( 4.2 ) ).mul( 0.05 ) ).add( 1 ).mul( ISLET_RADIUS )
// Its height from the trunk (0) to the shore (1): a flat top, then a bank that slips under the water.
const bankCpu = reach => MOUND * ( 1 - MathUtils.smoothstep( reach, 0.25, 1 ) ) - 0.05 * MathUtils.smoothstep( reach, 0.94, 1.04 )
const bankAt = reach => smoothstep( 0.25, 1, reach ).oneMinus().mul( MOUND ).sub( smoothstep( 0.94, 1.04, reach ).mul( 0.05 ) )

// The colour of the ground at a spot: patches of greener and drier grass, dim under the tree
// where little of the sky shows.
const turfAt = spot => {
	const patches = sin( spot.x.mul( 0.61 ).add( sin( spot.y.mul( 0.43 ) ).mul( 1.7 ) ) ).mul( sin( spot.y.mul( 0.57 ).sub( 1.3 ) ) ).mul( 0.5 ).add( 0.5 )
	const shade = smoothstep( 2.5, 7, length( spot.add( vec2( SUN.x, SUN.z ).mul( 1.5 ) ) ) ).oneMinus()
	return mix( color( 0x26401a ), color( 0x4a6426 ), patches ).mul( shade.mul( 0.3 ).oneMinus() )
}

// The sky toward `direction`: haze at the horizon, blue overhead, and the sun in its glow.
const skyAt = direction => {
	const height = smoothstep( -0.02, 0.75, direction.y )
	const air = mix( HAZE, mix( color( 0xd8c4b2 ), color( 0x6d8fb3 ), height ), smoothstep( 0, 0.3, height ) )
	const toSun = max( dot( direction, SUN ), 0 ).toVar()
	return air.add( color( 0xffb877 ).mul( pow( toSun, 16 ).mul( 0.3 ) ) ).add( color( 0xfff0cf ).mul( pow( toSun, 1400 ).mul( 3 ) ) )
}

function createSky() {
	const sky = new Mesh( new SphereGeometry( 300, 32, 24 ), new MeshBasicNodeMaterial( { side: BackSide, depthWrite: false } ) )
	sky.material.colorNode = Fn( () => skyAt( normalize( positionLocal ) ) )()
	sky.renderOrder = -SHORES.length - 1
	return sky
}

// A disc of rings from the trunk out to the shore: `uv.x` is how far out a vertex is.
function createIslet( shade ) {
	const RINGS = 20
	const SPOKES = 96
	const positions = []
	const uvs = []
	const indices = []
	for ( let ring = 0; ring <= RINGS; ring++ ) {
		for ( let spoke = 0; spoke < SPOKES; spoke++ ) {
			const reach = ring / RINGS * 1.04
			const angle = spoke / SPOKES * Math.PI * 2
			const radius = reach * shoreCpu( angle )
			positions.push( Math.cos( angle ) * radius, bankCpu( reach ), Math.sin( angle ) * radius )
			uvs.push( reach, 0 )
			if ( ring === RINGS ) continue
			const near = ring * SPOKES + spoke
			const next = ring * SPOKES + ( spoke + 1 ) % SPOKES
			indices.push( near, next, near + SPOKES, next, next + SPOKES, near + SPOKES )
		}
	}
	const geometry = new BufferGeometry()
	geometry.setAttribute( 'position', new BufferAttribute( new Float32Array( positions ), 3 ) )
	geometry.setAttribute( 'uv', new BufferAttribute( new Float32Array( uvs ), 2 ) )
	geometry.setIndex( indices )

	const material = new MeshBasicNodeMaterial()
	// Grass on top, wet earth where the bank meets the water.
	material.colorNode = Fn( () => hazed( sunlit( mix( turfAt( positionWorld.xz ), color( 0x6a583c ), smoothstep( 0.86, 0.99, uv().x ) ), shade.litAt( positionWorld ) ), positionWorld ) )()
	return new Mesh( geometry, material )
}

// One blade per instance, leaning with the wind and tipped with light as a gust passes.
function createGrass( sim, shade ) {
	const seed = float( instanceIndex )
	// hash() reads its seed as an integer, so each random stream gets its own block of them.
	const chance = stream => hash( seed.add( stream * 100000 ) )
	const home = Fn( () => {
		const angle = chance( 1 ).mul( Math.PI * 2 ).toVar()
		const reach = chance( 2 ).pow( 0.55 ).mul( 0.95 ).toVar()
		const radius = reach.mul( shoreAt( angle ) )
		return vec3( cos( angle ).mul( radius ), bankAt( reach ), sin( angle ).mul( radius ) )
	} )
	const height = chance( 3 ).mul( 0.3 ).add( 0.14 )

	const blades = isMobile ? ( stage3d.isWebGPU ? 16000 : 10000 ) : 24000
	const bladeWidthScale = isMobile && !stage3d.isWebGPU ? 1.2 : 1

	return new MeshLine()
		.instances( blades )
		.segments( 3 )
		.gpuPositionNode( Fn( ( [progress] ) => {
			const root = home().toVar()
			const blown = windAt( root, sim ).mul( 0.075 ).add( 0.05 )
			const lean = vec3( WIND ).mul( blown ).add( vec3( chance( 4 ).sub( 0.5 ), 0, chance( 5 ).sub( 0.5 ) ).mul( 0.35 ) )
			return root.add( vec3( 0, height.mul( progress ), 0 ) ).add( lean.mul( progress.mul( progress ) ).mul( height ) )
		} ) )
		.lineWidth( 1 )
		.widthFn( Fn( ( [width, progress] ) => width.mul( progress.mul( 0.85 ).oneMinus() ).mul( chance( 6 ).mul( 0.016 ).add( 0.014 ) ).mul( bladeWidthScale ) ) )
		.colorFn( Fn( ( [, progress] ) => {
			const root = home().toVar()
			const tip = mix( color( 0x4f7426 ), color( 0x9aa548 ), chance( 7 ).mul( chance( 7 ) ) ).add( color( 0xffe08f ).mul( gustAt( root, sim.time ).mul( sim.wind ).mul( 0.1 ) ) )
			// A blade is in the sun or in the tree's shade as a whole: the shade is read at its root.
			const sun = shade.litAt( root ).toVar()
			const lit = sunlit( mix( turfAt( root.xz ), tip, progress ), sun ).add( color( 0xffd27a ).mul( intoSun( root, 6 ).mul( progress ).mul( sun ).mul( 0.3 ) ) )
			return vec4( hazed( lit, root ), 1 )
		} ) )
		.autoResize()
}

// A far shore: one ring around the lake, as wide as its hills are tall. Shores are drawn
// farthest first and each one over the last, whatever the depth buffer says: the mirror
// camera's depth is too coarse that far out to tell one shore from the next.
function createShore( [radius, tallest, tone], index ) {
	const hills = angle => sin( angle.mul( 7 ).add( index * 2.3 ) ).mul( 0.3 ).add( sin( angle.mul( 17 ).add( index * 5.1 ) ).mul( 0.17 ) ).add( sin( angle.mul( 3 ).add( index ) ).mul( 0.25 ) ).add( 0.72 ).mul( tallest )
	const shore = new MeshLine()
		.segments( 240 )
		.gpuPositionNode( Fn( ( [progress] ) => {
			const angle = progress.mul( Math.PI * 2 ).toVar()
			return vec3( cos( angle ).mul( radius ), hills( angle ).mul( 0.5 ), sin( angle ).mul( radius ) )
		} ) )
		.lineWidth( 1 )
		.widthFn( Fn( ( [width, progress] ) => width.mul( hills( progress.mul( Math.PI * 2 ) ) ) ) )
		.colorFn( Fn( () => vec4( mix( HAZE, color( 0x55685f ), tone ), 1 ) ) )
		.autoResize()
	shore.renderOrder = index - SHORES.length
	shore.material.depthFunc = AlwaysDepth
	return shore
}

// Ripples kept in a texture that repeats at its edges: per texel, how much the surface tilts
// along x and z, and how high it stands. The surface is a few dozen sine waves of random
// heading and phase, mostly across the wind, which is what open water looks like.
function createRipples() {
	const SIZE = 256
	const WAVES = 40
	const slopeX = new Float32Array( SIZE * SIZE )
	const slopeZ = new Float32Array( SIZE * SIZE )
	const height = new Float32Array( SIZE * SIZE )
	const windAngle = Math.atan2( WIND.z, WIND.x )

	for ( let wave = 0; wave < WAVES; wave++ ) {
		// Whole numbers of crests along each side of the tile, so the pattern meets itself.
		const angle = windAngle + random( -1, 1 ) ** 3 * 1.5
		const crests = random( 2, 13 )
		const kx = Math.round( Math.cos( angle ) * crests )
		const kz = Math.round( Math.sin( angle ) * crests )
		const count = Math.sqrt( kx * kx + kz * kz )
		if ( count === 0 ) continue
		// Long waves are tall, short ones low.
		const tall = count ** -1.25
		const phase = random( 0, Math.PI * 2 )
		// sin( a + b ) and cos( a + b ) from one table along x and one along z.
		const along = times( SIZE, x => kx * x / SIZE * Math.PI * 2 + phase )
		const across = times( SIZE, z => kz * z / SIZE * Math.PI * 2 )
		const sinX = along.map( Math.sin )
		const cosX = along.map( Math.cos )
		for ( let z = 0; z < SIZE; z++ ) {
			const sinZ = Math.sin( across[z] )
			const cosZ = Math.cos( across[z] )
			for ( let x = 0; x < SIZE; x++ ) {
				const texel = z * SIZE + x
				const rise = cosX[x] * cosZ - sinX[x] * sinZ
				height[texel] += ( sinX[x] * cosZ + cosX[x] * sinZ ) * tall
				slopeX[texel] += rise * tall * kx
				slopeZ[texel] += rise * tall * kz
			}
		}
	}

	// Slopes are stored at unit strength, heights from 0 to 1: the shader gives them their size.
	const steepest = Math.sqrt( slopeX.reduce( ( sum, slope, texel ) => sum + slope * slope + slopeZ[texel] ** 2, 0 ) / slopeX.length )
	const [lowest, highest] = height.reduce( ( [low, high], value ) => [Math.min( low, value ), Math.max( high, value )], [Infinity, -Infinity] )
	const texels = new Uint16Array( SIZE * SIZE * 4 )
	for ( let texel = 0; texel < SIZE * SIZE; texel++ ) {
		texels[texel * 4] = DataUtils.toHalfFloat( slopeX[texel] / steepest )
		texels[texel * 4 + 1] = DataUtils.toHalfFloat( slopeZ[texel] / steepest )
		texels[texel * 4 + 2] = DataUtils.toHalfFloat( ( height[texel] - lowest ) / ( highest - lowest ) )
		texels[texel * 4 + 3] = DataUtils.toHalfFloat( 1 )
	}

	const ripples = stage3d.own( new DataTexture( texels, SIZE, SIZE, RGBAFormat, HalfFloatType ) )
	ripples.wrapS = ripples.wrapT = RepeatWrapping
	ripples.magFilter = LinearFilter
	ripples.minFilter = LinearMipmapLinearFilter
	ripples.generateMipmaps = true
	ripples.needsUpdate = true
	return ripples
}

// The lake: a mirror that swells, ripples where the wind touches it, laps at the islet, shows
// its bed in the shallows and glitters along the path to the sun.
function createWater( sim, shade ) {
	const mirror = stage3d.own( reflector( { resolutionScale: isMobile ? ( stage3d.isWebGPU ? 0.45 : 0.3 ) : 0.5, samples: 0, bounces: false } ) )
	const water = new Mesh( new CircleGeometry( 330, 64 ), new MeshBasicNodeMaterial() )
	water.rotation.x = -Math.PI / 2
	water.add( mirror.target )

	const ripples = createRipples()
	const downwind = vec2( WIND.x, WIND.z )
	// The ripple tile, `span` units wide, drifting downwind at `speed` units a second.
	const rippled = ( spot, span, speed ) => texture( ripples, spot.sub( downwind.mul( time.mul( speed ) ) ).div( span ) )

	water.material.colorNode = Fn( () => {
		const spot = positionWorld.xz.toVar()
		const away = distance( cameraPosition, positionWorld ).toVar()
		const toEye = normalize( cameraPosition.sub( positionWorld ) ).toVar()

		// How far out from the islet's shore, and which way is out.
		const fromTrunk = length( spot ).toVar()
		const bearing = atan( spot.y, spot.x ).toVar()
		const offshore = fromTrunk.sub( shoreAt( bearing ) ).toVar()
		const outward = spot.div( max( fromTrunk, 0.001 ) )

		// The wind touches the water in patches that drift with it, leaving glassy water between.
		const patches = smoothstep( 0.42, 0.7, rippled( spot, 71, 0.9 ).b )
		const gust = gustAt( positionWorld, sim.time ).mul( 0.7 ).add( 0.3 ).mul( patches ).mul( sim.wind ).toVar()
		// Three sizes of ripple, each read from the same tile at its own scale and pace: a swell
		// that is always there, and two finer ones that only rise under a gust.
		const lapping = cos( offshore.mul( 7 ).sub( time.mul( 2 ) ) ).mul( exp( max( offshore, 0 ).mul( -0.8 ) ) ).mul( 0.03 )
		let slope = rippled( spot, 43, 0.5 ).rg.mul( 0.035 )
			.add( rippled( spot, 11.3, 0.8 ).rg.mul( gust.mul( 0.11 ).add( 0.012 ) ) )
		if ( !isMobile || stage3d.isWebGPU ) {
			const crossed = vec2( spot.y, spot.x.negate() )
			slope = slope.add( rippled( crossed, 4.7, 0.35 ).rg.mul( gust.mul( 0.07 ).add( 0.006 ) ) )
		}
		slope = slope.add( outward.mul( lapping ) ).toVar()
		const normal = normalize( vec3( slope.x.negate(), 1, slope.y.negate() ) ).toVar()

		// The reflection slides where the surface tilts, more down the screen than across it.
		const sway = cameraViewMatrix.mul( vec4( slope.x, 0, slope.y, 0 ) ).xz.mul( vec2( 0.45, -1 ) ).div( away.mul( 0.035 ).add( 1 ) )
		const mirrored = mirror.sample( screenUV.flipX().add( sway.mul( 0.16 ) ) ).rgb

		// Looking down we see into the water: dark over the deep, the bed showing in the shallows.
		const shallows = exp( max( offshore, 0 ).mul( -0.75 ) )
		const body = mix( color( 0x12302f ), color( 0x5a5230 ), shallows.mul( 0.85 ) )
		const fresnel = float( 1 ).sub( max( dot( toEye, normal ), 0 ) ).toVar()
		const glance = fresnel.mul( fresnel ).mul( fresnel ).mul( 0.96 ).add( 0.04 )
		// Ruffled water scatters the sky instead of mirroring it.
		const bounced = reflect( toEye.negate(), normal ).toVar()
		const scattered = mix( mirrored, skyAt( normalize( bounced.add( vec3( 0, 0.3, 0 ) ) ) ), gust.mul( 0.3 ) )

		const toSun = max( dot( bounced, SUN ), 0 ).toVar()
		// The mirror already shows the sun on still water: the glitter is what ripples add to it.
		// No sun, no glitter: the tree's shadow lies on the water as a stretch that does not shine.
		const sun = shade.litAt( positionWorld ).toVar()
		const glitter = color( 0xffe9c2 ).mul( pow( toSun, 2500 ).mul( gust.mul( 6 ).add( 1.2 ) ).add( pow( toSun, 70 ).mul( 0.06 ) ) ).mul( sun )
		// Broken lines of foam breathe in and out along the shore.
		const reachOut = sin( time.mul( 0.8 ).add( bearing.mul( 5 ) ) ).mul( 0.05 ).add( 0.09 )
		const broken = smoothstep( 0.45, 0.75, rippled( spot, 6.1, 0.2 ).b )
		const foam = smoothstep( 0, 0.1, offshore.sub( reachOut ).abs() ).oneMinus().mul( broken ).mul( 0.16 )

		const lake = mix( body, scattered, glance ).mul( mix( vec3( 0.8, 0.84, 0.92 ), vec3( 1 ), sun ) ).add( glitter ).add( color( 0xfff3dc ).mul( foam ) )
		return mix( lake, HAZE, smoothstep( 150, 320, away ).mul( 0.7 ) )
	} )()
	return water
}

// Seed fluff carried downwind, glinting where the sun is behind it.
function createFluff( sim ) {
	const seed = float( instanceIndex )
	const chance = stream => hash( seed.add( stream * 100000 ) )
	const box = vec3( ...FLUFF_BOX )
	const centre = Fn( () => {
		const home = vec3( chance( 1 ), chance( 2 ), chance( 3 ) ).mul( box )
		const drift = vec3( WIND ).mul( time.mul( chance( 4 ).mul( 0.5 ).add( 0.5 ) ).mul( sim.wind.mul( 1.4 ).add( 0.3 ) ) )
			.add( vec3( 0, sin( time.mul( 0.5 ).add( seed ) ).mul( 0.4 ), 0 ) )
		return mod( home.add( drift ), box ).sub( box.mul( vec3( 0.5, 0, 0.5 ) ) ).add( vec3( 0, 0.3, 0 ) )
	} )
	const size = chance( 5 ).mul( 0.035 ).add( 0.02 )

	const fluff = new MeshLine()
		.instances( FLUFF )
		.gpuPositionNode( Fn( ( [progress] ) => centre().add( vec3( progress.sub( 0.5 ).mul( size ), 0, 0 ) ) ) )
		.lineWidth( 1 )
		.widthFn( Fn( ( [width] ) => width.mul( size ) ) )
		.colorFn( Fn( () => {
			const at = centre().toVar()
			const away = distance( cameraPosition, at )
			const visible = smoothstep( 2, 6, away ).mul( smoothstep( 22, 34, away ).oneMinus() )
			return vec4( color( 0xfff1d0 ).mul( visible ).mul( intoSun( at, 5 ).mul( 0.85 ).add( 0.15 ) ), 1 )
		} ) )
		.fragmentAlphaFn( Fn( ( [alpha, uvNode, , side] ) => alpha.mul( smoothstep( 0.15, 1, length( vec2( uvNode.x.mul( 2 ).sub( 1 ), side ) ) ).oneMinus() ) ) )
		.transparent( true )
		.autoResize()
	fluff.material.blending = AdditiveBlending
	return fluff
}

/** Adds the sky, the lake, the islet and its grass, the far shores and the fluff. `shade` is the tree's. */
export function createLake( sim, shade ) {
	const grass = createGrass( sim, shade )
	const fluff = createFluff( sim )
	if ( isMobile ) {
		stage3d.camera.layers.enable( VIEW_ONLY )
		stage3d.own( () => stage3d.camera.layers.disable( VIEW_ONLY ) )
		grass.layers.set( VIEW_ONLY )
		fluff.layers.set( VIEW_ONLY )
	}
	stage3d.add( createSky(), createWater( sim, shade ), createIslet( shade ), grass, ...SHORES.map( createShore ), fluff )
}
