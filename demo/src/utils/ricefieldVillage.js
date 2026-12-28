/**
 * Ricefield village: generative farmsteads among the paddies, drawn only with MeshLine.
 *
 * Roofs, walls, shoji, tiles and the mounds are world-space `.surface()` ribbons, batched into
 * one MeshLine per material. A thatched hip roof is a stack of closed loops banked a hair steeper
 * than the roof pitch, so each course laps the one below without sharing its plane. A wall is a
 * loop banked upright, a gable is a level path whose width tapers to a diamond, and a mound is
 * one wide ribbon with round caps. A tuft of grass is a row of such diamonds, so it takes the
 * light and the shadows of the turf it stands on. The shade that gathers at the foot of a
 * wall and the lamplight that spills into a yard are ribbons too, laid over the picture.
 * Posts, beams, ridges and the torii are billboard lines. So are the trees, the bamboo and the
 * flowers, in a line of their own that `.positionFn()` sways in the wind, and the hearth
 * smoke, which it bends downwind. It is all painted, not rendered: see ricefieldVillageLooks.js.
 * Around every house lie its grounds, and here and there among the paddies a meadow or a
 * small place: a great tree, a stand of cedars, the harvest on its racks. All of that land
 * is drawn like a mound, and lanes along the canals join every house and every island.
 * The rice of the plain keeps off the ground listed in `village.claims`.
 */
import { MeshLine } from 'makio-meshline'
import { Fn, mix, positionGeometry, pow, sin, smoothstep, texture, time, varying, vec2, vec3, vec4 } from 'three/tsl'
import { Color, DirectionalLight, DoubleSide, Group, HemisphereLight, Vector3 } from 'three/webgpu'

import { isMobile } from '@/makio/utils/detect'
import random, { newSeed, pickInArray, randomInt, seedRandom } from '@/makio/utils/random'
import { useOpaqueShadowPass } from '@/utils/opaqueShadowNode'
import { linePoints, times } from '@/utils/points'
import { createCanals, FIELD_WIDTH, LAND_REACH } from '@/utils/ricefieldLand'
import { SUN_DIRECTION, VIEW_ONLY, WIND_DIRECTION } from '@/utils/ricefieldScenery'
import { BLADE_FOOT, createVillageLooks, paint, PLOT_HEIGHT, presence, softShadow, veil, VILLAGE_LIGHT, VILLAGE_SCALE as M, windblown } from '@/utils/ricefieldVillageLooks'

const TAU = Math.PI * 2
const FIELD_HALF = FIELD_WIDTH / 2
const FARMSTEADS = 8
const BAY = 1.82 // one ken: the post spacing of a traditional house
// A thatch course is 0.9 m down the slope and the next one starts 0.6 m higher, so each
// course laps a third of the one below it.
const COURSE = 0.9
const COURSE_STEP = 0.6
// A course lies a hair steeper than the roof, so no two courses share a plane. Japanese
// thatch is combed smooth: the step from one course to the next stays under two centimeters.
const COURSE_KICK = 0.03
const HIP_RADIUS = 0.9 // thatch rounds the corners of a roof
// Within this distance of the middle a mound keeps all its grass.
const GRASS_DETAIL = 100
// The shore of a mound is drawn in this many points, and its turf in rings this wide.
const SHORE_STEPS = 72
const TURF_RING = 2.4
// Past its shore a mound slopes into the water. A bund runs along the foot of that bank,
// and the rice of the paddies around it starts just beyond: meters out from the shore.
const SHORE_BUND = 0.95
const SHORE_CLAIM = 1.1
// A lane is a dyke a step lower than a mound and this wide, in meters. It starts at the gate
// of a farmstead, that far past its shore, and keeps this far off every other mound. It
// takes the rice within LANE_CLAIM world units of its middle.
const LANE_HEIGHT = -0.07
const LANE_WIDTH = 1.5
const GATE = 1.7
const LANE_KEEPS_OFF = 2.2
const LANE_CLAIM = 1.5
// A corner of a lane is rounded over at most this many world units of each stretch.
const LANE_BEND = 7
// Land that is not a mound lies this high above the water, in meters: a step below one.
const LAND_HEIGHT = 0.16
const SMOKE_RISE = 18
const SMOKE_DRIFT = 14
// The sun sits on the horizon. The light that shades the village comes from the same side,
// a little higher, so its shadows stay shorter than the plots.
const KEY_LIGHT = new Vector3( SUN_DIRECTION.x, 0.24, SUN_DIRECTION.z ).normalize()
// The shadow map covers the plain out to its furthest mound: that far to both sides of the
// way to the sun, and far less up and down, since it looks along the ground.
const SHADOW_REACH = 160
const SHADOW_RISE = [-42, 60]

const TIMBER = 0x2B2019
const RIDGE = 0x3A3125
const LOG = 0x6E4D30
const BARK = { from: 0x241915, to: 0x5C4232 }
// Stone, from its damp foot to where the last light lies on it: a boulder, one with moss
// on its back, and the wash that runs up anything carved.
const BOULDER = { from: 0x4A4753, to: 0xD6CDB8 }
const MOSSY = { from: 0x4A4F4A, to: 0xA9B866 }
const STONE = [0x3E4640, 0x5A5861, 0x8E8985, 0xBDB5A6, 0xE2D9C2]
const BIB = 0xC43A2A
const BUND = 0x8E6A40
const SHEAVES = [0xA88232, 0xB8913E, 0xC9A250, 0xD2B060]
const CEDAR = { from: 0x16281C, to: 0x4A6A3C }
const BAMBOO = { from: 0x55702E, to: 0xA8B255 }
const BAMBOO_LEAVES = [0x5C8A30, 0x7FA63A, 0xA6BC4C]
// Foliage, from its deepest shade to where the sun lies on it.
const MAPLE = [0x6A1A24, 0xA42A1E, 0xD84A1E, 0xF4882C, 0xFFC556]
const PINE = [0x173A30, 0x2A5C38, 0x4A8040, 0x86A84C]
const STEM = { from: 0x4A7A34, to: 0x8CAC4C }
const PLUME = { from: 0xD9C48C, to: 0xFFF0C4 }
const SPIDER_LILY = { from: 0xFF6E3E, to: 0xBE1E2C }
const COSMOS = [{ from: 0xFFE4EE, to: 0xF2A6C8 }, { from: 0xFFB8D6, to: 0xE0669E }, { from: 0xFFFFFF, to: 0xEADFE6 }, { from: 0xF07AAE, to: 0xB93C7C }]
const VERMILION = 0xC8421F
const LACQUER = 0x1B1614
const STRAW = 0xCDB27A
const WASHI = 0xF4F0E6
// Linear colors above 1: they bloom, and the lighting pipeline lets them light what is near.
const LANTERN_GLOW = [1.7, 0.62, 0.17]
const PERSIMMON = [1.13, 0.25, 0.015]
const AUTUMN_LEAF = 0xA4471F

const rect = ( hx, hz ) => [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]]
/** A repeatable value in [0, 1) for a spot on the plain: it takes nothing from the seeded random. */
const dice = ( x, z ) => {
	const drawn = Math.sin( x * 12.9898 + z * 78.233 ) * 43758.5453
	return drawn - Math.floor( drawn )
}

/** `rect()` with its corners rounded to `radius`, in the same order. */
function roundRect( hx, hz, radius, steps = 4 ) {
	const r = Math.min( radius, hx, hz )
	if ( r < 0.05 ) return rect( hx, hz )
	const corners = [[hx - r, -hz + r, -Math.PI / 2], [hx - r, hz - r, 0], [-hx + r, hz - r, Math.PI / 2], [-hx + r, -hz + r, Math.PI]]
	return corners.flatMap( ( [x, z, start] ) => times( steps + 1, i => {
		const angle = start + i / steps * Math.PI / 2
		return [x + Math.cos( angle ) * r, z + Math.sin( angle ) * r]
	} ) )
}

/**
 * The width of a tapered ribbon at `progress`: `count` teeth, each from nothing up to full
 * width and back. One tooth is a diamond, and of several the middle ones are the widest.
 */
function teeth( progress, count ) {
	const tooth = Math.min( count - 1, Math.floor( progress * count ) )
	const crown = 1 - 0.4 * Math.abs( tooth * 2 - count + 1 ) / count
	return Math.max( 0.001, ( 1 - Math.abs( progress * count % 1 * 2 - 1 ) ) * crown )
}

/** World-space ribbons that share one material, built as a single MeshLine. */
class Surfaces {
	lines = []
	closed = []
	widths = []
	banks = []
	tapers = []

	/**
	 * With `roundCaps`, an open ribbon ends in a half disc: a wide one is a rounded mound.
	 * A ribbon receives the shadows of the village, and casts its own unless `castShadow` is
	 * false. An `overlay` is laid over the picture instead: no shadow touches it. The water
	 * mirrors the batch unless `mirrored` is false.
	 */
	constructor( { roundCaps = false, castShadow = true, overlay = false, mirrored = true } = {} ) {
		Object.assign( this, { roundCaps, castShadow: castShadow && !overlay, overlay, mirrored } )
	}

	/** A ribbon with `taper` narrows to nothing `taper` times along its length: once for a diamond. */
	add( points, { width, bank = 0, closed = false, taper = 0 } ) {
		this.lines.push( points )
		this.closed.push( closed )
		this.widths.push( width * M )
		this.banks.push( bank )
		this.tapers.push( taper )
	}

	/** Empty the batch for another village. Its line stays, with its buffers and its shader. */
	clear() {
		for ( const list of [this.lines, this.closed, this.widths, this.banks, this.tapers] ) list.length = 0
	}

	/** Draw what was added since clear(): in the line of the village before, once there is one. */
	update( parent, look ) {
		if ( this.line ) this.line.visible = this.lines.length > 0
		if ( !this.lines.length ) return
		if ( this.line ) this.line.lines( this.lines, this.closed )
		else parent.add( this.line = this.build( look ) )
	}

	build( look ) {
		const { widths, banks, tapers } = this
		const line = new MeshLine()
			.lines( this.lines, this.closed )
			// Every village has another point count: a dynamic line keeps its buffers through it.
			.dynamic( true )
			.lineWidth( 1 )
			.widthCallback( ( progress, point, index ) => widths[index] * ( tapers[index] ? teeth( progress, tapers[index] ) : 1 ) )
			.needsUV( true )
			.surface( { frame: 'fixed-up', bank: ( progress, point, index ) => banks[index], side: DoubleSide } )
			// The top courses of a hip roof are short loops: clip their inner corners.
			.join( { type: 'miter', inner: 'clip' } )
			.cap( { type: this.roundCaps ? 'round' : 'butt', segments: 14 } )
			.shadow( this.castShadow, !this.overlay )
			.build()
		// The surface material is a standard node material: paint() fills its node slots.
		paint( line.material, look )
		if ( !this.mirrored ) line.layers.set( VIEW_ONLY )
		return line
	}
}

const _from = new Color()
const _to = new Color()
const _rgb = [0, 0, 0]
const _rgbTo = [0, 0, 0]
const hazed = Fn( ( [color] ) => vec4( veil( color.rgb ), color.a ) )
const fading = Fn( ( [alpha] ) => alpha.mul( presence ) )
// A plant bends to the gusts that roll over the plain: a flower nods, a crown sways, and
// the taller it stands the stiffer it is for its height.
const swaying = Fn( ( [position] ) => windblown( position, reach => reach.mul( 0.05 ).div( reach.mul( 0.15 ).add( 1 ) ) ) )

/** Billboard strokes of any width, color and profile, built as a single MeshLine. */
class Strokes {
	lines = []
	widths = []
	profiles = []
	colors = []

	/** With `sway`, every stroke moves in the wind: a batch of plants. */
	constructor( { sway = false, mirrored = true } = {} ) {
		this.sway = sway
		this.mirrored = mirrored
	}

	/**
	 * `tint` is a hex color, a linear [r, g, b] that may exceed 1, `{ from, to }` for a
	 * gradient along the stroke, or `tint( i )` for the tint of each point. `profile( t, i )`
	 * scales the width at point i, t along the stroke.
	 */
	add( points, width, tint, profile = null ) {
		this.lines.push( new Float32Array( points.flat() ) )
		this.widths.push( width * M )
		this.profiles.push( profile )
		if ( typeof tint === 'function' ) {
			points.forEach( ( point, i ) => {
				const at = tint( i )
				this.colors.push( ...( Array.isArray( at ) ? at : _from.set( at ).toArray( _rgb ) ) )
			} )
			return
		}
		// One color conversion per stroke, not per point: a village has tens of thousands of points.
		const from = Array.isArray( tint ) ? tint : _from.set( tint.from ?? tint ).toArray( _rgb )
		const to = tint.to === undefined ? from : _to.set( tint.to ).toArray( _rgbTo )
		const last = points.length - 1
		for ( let i = 0; i <= last; i++ ) {
			const t = last ? i / last : 0
			this.colors.push( from[0] + ( to[0] - from[0] ) * t, from[1] + ( to[1] - from[1] ) * t, from[2] + ( to[2] - from[2] ) * t )
		}
	}

	clear() {
		for ( const list of [this.lines, this.widths, this.profiles, this.colors] ) list.length = 0
	}

	update( parent ) {
		if ( this.line ) this.line.lines( this.lines ).vertexColors( new Float32Array( this.colors ) )
		else parent.add( this.line = this.build() )
	}

	build() {
		const { widths, profiles } = this
		const line = new MeshLine()
			.lines( this.lines )
			.dynamic( true )
			.lineWidth( 1 )
			.widthCallback( ( progress, point, index ) => widths[index] * ( profiles[index] ? profiles[index]( progress, point ) : 1 ) )
			.vertexColors( new Float32Array( this.colors ) )
			.colorFn( hazed )
			.opacityFn( fading )
			// No hook here reads a UV. Without that attribute a line that sways still fits the
			// eight vertex buffers every WebGPU adapter offers.
			.needsUV( false )
			.shadow( true )
			.autoResize()
		if ( this.sway ) line.positionFn( swaying )
		// Near the camera a stroke fades out through the samples of each pixel, not in dots.
		line.build().material.alphaToCoverage = true
		if ( !this.mirrored ) line.layers.set( VIEW_ONLY )
		return line
	}
}

/** A local frame in meters: +x runs along the facade, +z faces the paddies, y is up. */
class Site {
	constructor( village, x, z, yaw, y ) {
		const cos = Math.cos( yaw )
		const sin = Math.sin( yaw )
		// The way to the sun in this frame, along x and z.
		const sun = [SUN_DIRECTION.x * cos + SUN_DIRECTION.z * sin, SUN_DIRECTION.z * cos - SUN_DIRECTION.x * sin]
		Object.assign( this, { village, x, z, yaw, y, cos, sin, sun } )
	}

	at( px, py, pz ) {
		return [this.x + ( px * this.cos - pz * this.sin ) * M, this.y + py * M, this.z + ( px * this.sin + pz * this.cos ) * M]
	}

	/** Where the point [px, pz] of this frame lies on the plain, as a world [x, z]. */
	spot( px, pz ) {
		const [x, , z] = this.at( px, 0, pz )
		return [x, z]
	}

	/** A world x and z in this frame, in meters: the reverse of at(). */
	local( x, z ) {
		const dx = ( x - this.x ) / M
		const dz = ( z - this.z ) / M
		return [dx * this.cos + dz * this.sin, dz * this.cos - dx * this.sin]
	}

	child( px, pz, yaw ) {
		const [x, , z] = this.at( px, 0, pz )
		return new Site( this.village, x, z, this.yaw + yaw, this.y )
	}

	path( points ) {
		return points.flatMap( point => this.at( ...point ) )
	}

	/** An upright band from y0 to y1 along a polyline of [x, z] points. */
	band( name, outline, y0, y1, closed = false ) {
		const y = ( y0 + y1 ) / 2
		this.village[name].add( this.path( outline.map( ( [x, z] ) => [x, y, z] ) ), { width: y1 - y0, bank: Math.PI / 2, closed } )
	}

	/** A closed ribbon along `outline` at height `y`, level or banked like a roof course. */
	loop( name, outline, y, width, bank = 0 ) {
		this.village[name].add( this.path( outline.map( ( [x, z] ) => [x, y, z] ) ), { width, bank, closed: true } )
	}

	/** A level ribbon from [x0, z0] to [x1, z1], `width` meters wide. */
	strip( name, [x0, z0], [x1, z1], y, width ) {
		this.village[name].add( this.path( [[x0, y, z0], [x1, y, z1]] ), { width } )
	}

	/** A level slab along x, `depth` meters deep. */
	slab( name, x0, x1, z, y, depth ) {
		this.village[name].add( this.path( [[x0, y, z], [x1, y, z]] ), { width: depth } )
	}

	/**
	 * A sloped course along x, falling toward +z when `eave` is 1 and toward -z when it is -1.
	 * Like a hip loop, it runs with the eave on its right, so uv.y is 1 along its lower edge.
	 */
	slope( name, x0, x1, z, y, width, pitch, eave ) {
		const ends = eave > 0 ? [[x1, y, z], [x0, y, z]] : [[x0, y, z], [x1, y, z]]
		this.village[name].add( this.path( ends ), { width, bank: -pitch } )
	}

	/** A gable along z at `x`: a diamond centered on `y`, `height` meters from its middle to its apex. */
	gable( name, x, halfSpan, y, height ) {
		this.village[name].add( this.path( [[x, y, -halfSpan], [x, y, 0], [x, y, halfSpan]] ), { width: height * 2, bank: Math.PI / 2, taper: 1 } )
	}

	/**
	 * A tuft of grass rooted at [x, y, z], `height` meters tall, like a gable with several
	 * peaks. Its level path is the foot of the tuft, turned by `yaw`, and its width tapers to
	 * nothing between one blade and the next: the upper half of that row of diamonds is the
	 * grass, leaning by `lean` radians, and the lower half stays under the turf.
	 */
	tuft( x, y, z, height, yaw, lean, blades ) {
		const points = new Float32Array( ( blades * 2 + 1 ) * 3 )
		const dx = Math.cos( yaw ) * BLADE_FOOT / 2
		const dz = Math.sin( yaw ) * BLADE_FOOT / 2
		for ( let i = 0, o = 0; i <= blades * 2; i++ ) {
			const px = x + dx * ( i - blades )
			const pz = z + dz * ( i - blades )
			points[o++] = this.x + ( px * this.cos - pz * this.sin ) * M
			points[o++] = this.y + y * M
			points[o++] = this.z + ( px * this.sin + pz * this.cos ) * M
		}
		this.village.blade.add( points, { width: height * 2, bank: Math.PI / 2 + lean, taper: blades } )
	}

	stroke( points, width, tint, profile ) {
		this.village.strokes.add( points.map( point => this.at( ...point ) ), width, tint, profile )
	}

	/** A stroke of something that grows: it sways in the wind. */
	leaf( points, width, tint, profile ) {
		this.village.foliage.add( points.map( point => this.at( ...point ) ), width, tint, profile )
	}
}

/**
 * A thatched roof over an eave outline of `hx` by `hz` meters, `thickness` meters deep at the
 * eaves. `style` is 'irimoya' (hip below, gable above), 'yosemune' (hip) or 'kirizuma' (gable).
 * Returns the local point the hearth smoke leaves from.
 */
function thatchRoof( site, { hx, hz, eaveY, pitch, style, overhang, gableDepth = 0.5, kera = 0.5, thickness = 0.75 } ) {
	const cos = Math.cos( pitch )
	const tan = Math.tan( pitch )
	const top = eaveY + thickness
	const ridgeY = top + hz * tan
	const inset = k => ( COURSE / 2 + k * COURSE_STEP ) * cos
	const height = k => top + ( COURSE / 2 + k * COURSE_STEP ) * Math.sin( pitch )
	const lastCourse = hz - COURSE * cos * 0.25
	let k = 0

	if ( style === 'kirizuma' ) {
		for ( const side of [-1, 1] ) {
			site.band( 'thatchEdge', [[-hx, side * hz], [hx, side * hz]], eaveY, top )
			site.slab( 'thatchEdge', -hx, hx, side * ( hz - overhang / 2 ), eaveY, overhang )
		}
	} else {
		// The thick cut edge of the thatch around the eaves, its underside, then the hipped
		// courses: thatch rounds every corner.
		site.band( 'thatchEdge', roundRect( hx, hz, HIP_RADIUS ), eaveY, top, true )
		site.loop( 'thatchEdge', roundRect( hx - overhang / 2, hz - overhang / 2, HIP_RADIUS / 2 ), eaveY, overhang )
		// A loop narrower than its own course would fold over: the last hip loop stops short of
		// the ridge, and straight courses close the top.
		const hipUntil = style === 'irimoya' ? hz * ( 1 - gableDepth ) : hz - COURSE * 0.6
		for ( ; inset( k ) < hipUntil; k++ ) {
			const c = inset( k )
			site.loop( 'thatch', roundRect( hx - c, hz - c, HIP_RADIUS ), height( k ), COURSE, -pitch - COURSE_KICK )
		}
	}

	// Above the hip, the front and back courses run on: between the two gables, or along
	// the short ridge of a hipped roof.
	let ridgeX = Math.max( 0.4, hx - hz )
	let gableX = hx
	let gableZ = hz
	let gableY = top
	for ( let course = k; style === 'yosemune' && inset( course ) < lastCourse; course++ ) {
		// Each one reaches the hipped ends at its own height.
		const reach = ridgeX + hz - inset( course )
		for ( const side of [-1, 1] ) site.slope( 'thatch', -reach, reach, side * ( hz - inset( course ) ), height( course ), COURSE, pitch + COURSE_KICK, side )
	}
	if ( style !== 'yosemune' ) {
		if ( style === 'irimoya' ) {
			const base = inset( k - 1 ) + COURSE * cos / 2
			gableX = hx - base + kera
			gableZ = hz - base
			gableY = top + base * tan
			// The gable wall stops under the thatch, not at its surface.
			const span = Math.max( 0.3, gableZ - thickness / tan )
			for ( const end of [-1, 1] ) site.gable( 'wood', end * ( gableX - kera ), span, gableY - 0.05, span * tan )
		}
		ridgeX = style === 'irimoya' ? gableX - kera * 0.4 : hx
		for ( ; inset( k ) < lastCourse; k++ ) {
			for ( const side of [-1, 1] ) site.slope( 'thatch', -gableX, gableX, side * ( hz - inset( k ) ), height( k ), COURSE, pitch + COURSE_KICK, side )
		}
		// The verges: the cut edge of the thatch up both slopes of each gable.
		for ( const end of [-1, 1] ) {
			for ( const side of [-1, 1] ) {
				site.village.thatchEdge.add(
					site.path( [[end * gableX, gableY - thickness / 2, side * gableZ], [end * gableX, ridgeY - thickness / 2, 0]] ),
					{ width: thickness * cos, bank: Math.PI / 2 },
				)
			}
		}
		// The underside of the roof between its gables: one sloped ribbon a hand under the
		// courses, so the gap between two of them never shows from below.
		for ( const side of [-1, 1] ) {
			site.slope( 'thatchEdge', -gableX, gableX, side * gableZ / 2, ( gableY + ridgeY ) / 2 - 0.2, gableZ / cos, pitch, side )
		}
	}

	// A wrapped ridge bundle, a ridge pole, and crossed sticks riding over it.
	site.stroke( [[-ridgeX, ridgeY + 0.12, 0], [ridgeX, ridgeY + 0.12, 0]], 0.75, RIDGE )
	site.stroke( [[-ridgeX - 0.15, ridgeY + 0.42, 0], [ridgeX + 0.15, ridgeY + 0.42, 0]], 0.24, TIMBER )
	// A small roof carries smaller sticks.
	const reach = Math.min( 1, Math.max( 0.5, hz / 4.5 ) )
	const sticks = Math.max( 2, Math.round( ridgeX * 2 / 1.1 ) )
	for ( let i = 0; i <= sticks; i++ ) {
		const x = -ridgeX + 0.2 + ( ridgeX * 2 - 0.4 ) * i / sticks
		for ( const side of [-1, 1] ) site.stroke( [[x, ridgeY - 0.3 * reach, side * 0.62 * reach], [x, ridgeY + 0.62 * reach, side * -0.28 * reach]], 0.1 * reach, TIMBER )
	}

	return style === 'irimoya' ? [gableX - kera + 0.2, ridgeY - 0.9, 0] : [ridgeX * 0.5, ridgeY + 0.5, 0]
}

/**
 * A roof of split cedar shingles: one sloped ribbon per side, under a ridge pole. Battens
 * run along it, and a row of stones on each keeps the shingles down when the wind gets up.
 */
function shingleRoof( site, { hx, hz, eaveY, pitch } ) {
	const tan = Math.tan( pitch )
	const ridgeY = eaveY + hz * tan
	for ( const side of [-1, 1] ) {
		site.slope( 'shingles', -hx, hx, side * hz / 2, eaveY + hz * tan / 2, hz / Math.cos( pitch ), pitch, side )
		site.stroke( [[-hx, eaveY - 0.03, side * hz], [hx, eaveY - 0.03, side * hz]], 0.1, TIMBER )
		for ( const up of [0.3, 0.68] ) {
			const z = side * hz * ( 1 - up )
			const y = eaveY + hz * up * tan + 0.05
			site.stroke( [[-hx + 0.05, y, z], [hx - 0.05, y, z]], 0.07, TIMBER )
			for ( let x = -hx + random( 0.2, 0.5 ); x < hx - 0.15; x += random( 0.5, 0.95 ) ) stone( site, x, y + 0.2, z, random( 0.17, 0.26 ) )
		}
	}
	site.stroke( [[-hx - 0.06, ridgeY + 0.06, 0], [hx + 0.06, ridgeY + 0.06, 0]], 0.17, TIMBER )
}

/** Posts at every bay of a `hx` by `hz` footprint, and the sill and head beams around it. */
function frame( site, hx, hz, baysX, baysZ, sill, head ) {
	for ( let i = 0; i <= baysX; i++ ) {
		const x = -hx + i * hx * 2 / baysX
		for ( const z of [-hz - 0.05, hz + 0.05] ) site.stroke( [[x, 0, z], [x, head + 0.1, z]], 0.2, TIMBER )
	}
	for ( let i = 1; i < baysZ; i++ ) {
		const z = -hz + i * hz * 2 / baysZ
		for ( const x of [-hx - 0.05, hx + 0.05] ) site.stroke( [[x, 0, z], [x, head + 0.1, z]], 0.2, TIMBER )
	}
	for ( const [y, width] of [[sill, 0.16], [head, 0.2]] ) {
		for ( const z of [-hz - 0.06, hz + 0.06] ) site.stroke( [[-hx - 0.12, y, z], [hx + 0.12, y, z]], width, TIMBER )
		for ( const x of [-hx - 0.06, hx + 0.06] ) site.stroke( [[x, y, -hz - 0.12], [x, y, hz + 0.12]], width, TIMBER )
	}
}

/**
 * Shade gathers on the ground around a footprint of `hx` by `hz` meters: a ribbon laid over
 * the turf, darkest against the walls.
 */
function grounded( site, hx, hz ) {
	site.loop( 'contact', roundRect( hx + 0.8, hz + 0.8, 0.7 ), 0.06, 1.8 )
}

/**
 * Lamplight spilled on the ground from [x0, z] to [x1, z] and `depth` meters across: a level
 * ribbon that tapers to both ends, laid over the picture. It only shows in the shade, so the
 * side of a house that faces the sun gets none.
 */
function lampPool( site, x0, x1, z, depth ) {
	site.village.lampPool.add( site.path( [[x0, 0.08, z], [( x0 + x1 ) / 2, 0.08, z], [x1, 0.08, z]] ), { width: depth, taper: 1 } )
}

/**
 * The front bays of a raised house. One is the earthen-floor entrance: a slatted door under
 * an indigo noren. The others are shoji (lit from inside when `lit`), wooden storm shutters
 * or plain wall. Returns the x of the entrance.
 */
function facade( site, hx, hz, baysX, floor, head, lit ) {
	const entrance = pickInArray( [0, baysX - 1] )
	const center = -hx + ( entrance + 0.5 ) * BAY
	for ( let i = 0; i < baysX; i++ ) {
		const x0 = -hx + i * BAY + 0.08
		const x1 = x0 + BAY - 0.16
		const kind = random()
		if ( i === entrance ) site.band( lit ? 'door' : 'wood', [[x0, hz + 0.04], [x1, hz + 0.04]], 0, head - 0.2 )
		else if ( kind < 0.66 ) site.band( lit ? 'shoji' : 'paper', [[x0, hz + 0.03], [x1, hz + 0.03]], floor + 0.04, head - 0.06 )
		else if ( kind < 0.88 ) site.band( 'wood', [[x0, hz + 0.03], [x1, hz + 0.03]], floor + 0.04, head - 0.06 )
		// The front faces +z: away from the sun, the lamp behind the paper lights the yard.
		if ( lit && site.sun[1] < -0.2 && ( i === entrance || kind < 0.66 ) ) lampPool( site, x0 - 0.3, x1 + 0.3, hz + 1.6, i === entrance ? 2 : 2.8 )
	}
	site.band( 'noren', [[center - 0.75, hz + 0.12], [center + 0.75, hz + 0.12]], head - 0.98, head - 0.18 )
	site.stroke( [[center - 0.85, head - 0.17, hz + 0.12], [center + 0.85, head - 0.17, hz + 0.12]], 0.05, BAMBOO.to )
	return center
}

/** Small lattice windows here and there along the sides and the back, one shoji panel wide. */
function sideWindows( site, hx, hz, floor, lit ) {
	const look = lit ? 'window' : 'pane'
	const baysZ = Math.round( hz * 2 / BAY )
	for ( const x of [-hx - 0.03, hx + 0.03] ) {
		for ( let i = 0; i < baysZ; i++ ) {
			if ( random() > 0.4 ) continue
			const z = -hz + ( i + 0.5 ) * hz * 2 / baysZ
			site.band( look, [[x, z - 0.415], [x, z + 0.415]], floor + 0.95, floor + 1.75 )
		}
	}
	for ( let x = -hx + BAY / 2; x < hx; x += BAY ) {
		if ( random() < 0.3 ) site.band( look, [[x - 0.415, -hz - 0.03], [x + 0.415, -hz - 0.03]], floor + 0.95, floor + 1.75 )
	}
}

/**
 * A stone that tops out at [x, y, z], `size` meters high and half as wide again: a short
 * billboard line with the outline of a pebble, lighter on top.
 */
function stone( site, x, y, z, size, tint = BOULDER ) {
	site.stroke( times( 9, i => [x, y - size * ( 1 - Math.cos( Math.PI * i / 8 ) ) / 2, z] ), size * 1.5, { from: tint.to, to: tint.from }, disc )
}

/** A boulder sunk to its middle in the ground at [x, z], some with moss on their back. */
function boulder( site, x, z, size, y = 0 ) {
	stone( site, x, y + size * 0.55, z, size, random() < 0.45 ? MOSSY : BOULDER )
}

/**
 * Something cut of stone, or stacked of several: one billboard line from its foot up, whose
 * width steps where one piece ends and the next begins. A single line has no two faces in
 * one plane, so nothing flickers, and one wash runs up the whole of it, from its damp foot
 * to the light on its top. `pieces` are [height, width at its foot, width at its top, tint]
 * from the ground up, in meters times `size`: a `tint` replaces the wash for that piece, by
 * one color or by `{ from, to }` from its foot to its top.
 */
function carved( site, x, y, z, pieces, size = 1 ) {
	const total = pieces.reduce( ( sum, [height] ) => sum + height, 0 )
	const widest = Math.max( ...pieces.flatMap( ( [, foot, top] ) => [foot, top] ) )
	const points = []
	const widths = []
	const tints = []
	let at = 0
	for ( const [height, foot, top, tint] of pieces ) {
		// A piece starts a hair above the one below, so the width steps at once.
		points.push( [x, y + ( at + 0.002 ) * size, z], [x, y + ( at + height ) * size, z] )
		widths.push( foot / widest, top / widest )
		tints.push( tint?.from ?? tint ?? foliage( STONE, at / total ), tint?.to ?? tint ?? foliage( STONE, ( at + height ) / total ) )
		at += height
	}
	site.stroke( points, widest * size, i => tints[i], ( t, i ) => widths[i] )
}

/** Jizo: a small stone guardian of travellers and children, in a red bib. */
function jizo( site, x, z, y = 0 ) {
	const tall = random( 0.5, 0.66 )
	// His robe, his bib, then his chin, his head and the crown of it.
	carved( site, x, y, z, [[0.5, 0.5, 0.4], [0.14, 0.42, 0.36, BIB], [0.07, 0.2, 0.32], [0.12, 0.34, 0.34], [0.07, 0.32, 0.16]], tall )
}

/** A wayside stone: a standing slab cut with a name or a prayer, worn round at the top. */
function marker( site, x, z, y = 0 ) {
	carved( site, x, y, z, [[0.72, 0.42, 0.4], [0.18, 0.4, 0.3], [0.1, 0.3, 0.1]], random( 0.7, 1.15 ) )
}

/** A persimmon: a short billboard line swollen in the middle, so it reads as round. */
const round = t => Math.sin( Math.PI * ( 0.12 + t * 0.76 ) )
/** The width of a disc along its height: with it, a short billboard line is a round puff of leaves. */
const disc = t => Math.sqrt( Math.max( 0.001, 1 - ( t * 2 - 1 ) ** 2 ) )
function fruit( site, x, y, z, size, onTree = false ) {
	const points = times( 5, i => [x, y - i / 4 * size, z] )
	if ( onTree ) site.leaf( points, size * 1.15, PERSIMMON, round )
	else site.stroke( points, size * 1.15, PERSIMMON, round )
}

/** Firewood stacked along a wall from [x0, z0] to [x1, z1]: every log is one billboard line. */
function woodpile( site, [x0, z0], [x1, z1], height ) {
	for ( let y = 0.08; y < height; y += 0.15 ) {
		const jitter = random( -0.08, 0.08 )
		site.stroke( [[x0 + jitter, y, z0], [x1 + jitter, y, z1]], 0.15, LOG )
	}
}

/** Chochin: a paper lantern, one billboard line swollen in the middle. It glows when `lit`. */
function paperLantern( site, x, y, z, lit ) {
	const belly = t => Math.pow( Math.sin( Math.PI * ( 0.08 + t * 0.84 ) ), 0.7 )
	site.stroke( times( 7, i => [x, y - i / 6 * 0.48, z] ), 0.36, lit ? LANTERN_GLOW : 0xB9A27C, belly )
	site.stroke( [[x, y + 0.07, z], [x, y - 0.01, z]], 0.15, TIMBER )
	site.stroke( [[x, y - 0.47, z], [x, y - 0.54, z]], 0.15, TIMBER )
}

/** Hoshigaki: persimmons peeled and strung up to dry under the eaves. */
function dryingPersimmons( site, x0, x1, y, z ) {
	for ( let x = x0; x < x1; x += random( 0.16, 0.24 ) ) {
		const count = randomInt( 5, 8 )
		site.stroke( [[x, y, z], [x, y - count * 0.15, z]], 0.015, TIMBER )
		for ( let i = 0; i < count; i++ ) fruit( site, x, y - 0.07 - i * 0.15, z, 0.1 )
	}
}

/** Minka: a farmhouse on a raised floor under a deep thatched roof. */
function minka() {
	const baysX = randomInt( 5, 7 )
	const baysZ = randomInt( 3, 4 )
	const hx = baysX * BAY / 2
	const hz = baysZ * BAY / 2
	const floor = random( 0.5, 0.65 )
	const head = floor + random( 2.2, 2.45 )
	const pitch = random( 0.78, 0.9 )
	const overhang = random( 1.05, 1.3 )
	const style = random() < 0.65 ? 'irimoya' : 'yosemune'
	const gableDepth = random( 0.42, 0.55 )
	const veranda = random() < 0.8
	const pile = random() < 0.4 ? pickInArray( [-1, 1] ) : 0
	const persimmons = random() < 0.45
	// White lime plaster or bare clay between the dark posts, over a skirt of charred boards.
	const finish = random() < 0.6 ? 'white' : 'plaster'

	return { hx: hx + overhang, hz: hz + overhang, build: ( site, lit ) => {
		const eaveY = head - 0.12
		// The walls stop just under the thatch.
		const wallTop = eaveY + overhang * Math.tan( pitch ) - 0.04
		grounded( site, hx, hz )
		site.band( 'wood', rect( hx - 0.15, hz - 0.15 ), 0, floor, true )
		site.band( finish, rect( hx, hz ), floor, wallTop, true )
		site.band( 'char', rect( hx + 0.02, hz + 0.02 ), floor, floor + 0.85, true )
		const entrance = facade( site, hx, hz, baysX, floor, head, lit )
		sideWindows( site, hx, hz, floor, lit )
		frame( site, hx, hz, baysX, baysZ, floor, head )
		if ( veranda ) {
			site.slab( 'deck', -hx, hx, hz + 0.5, floor - 0.05, 0.9 )
			site.band( 'wood', [[-hx, hz + 0.95], [hx, hz + 0.95]], floor - 0.19, floor - 0.05 )
			for ( let i = 0; i <= baysX; i++ ) site.stroke( [[-hx + i * BAY, 0, hz + 0.9], [-hx + i * BAY, floor - 0.05, hz + 0.9]], 0.12, TIMBER )
		}
		if ( pile ) woodpile( site, [pile * ( hx + 0.3 ), -hz + 0.4], [pile * ( hx + 0.3 ), hz - 0.6], 1.2 )
		for ( const side of [-1, 1] ) paperLantern( site, entrance + side * 0.62, head - 0.3, hz + 0.45, lit )
		if ( persimmons ) dryingPersimmons( site, -entrance * 0.2 - 0.9, -entrance * 0.2 + 0.9, head - 0.2, hz + 0.8 )
		return site.at( ...thatchRoof( site, { hx: hx + overhang, hz: hz + overhang, eaveY, pitch, style, overhang, gableDepth } ) )
	} }
}

/** Gassho-zukuri: a steep A-frame of thatch, its gable ends stacked with lit floors. */
function gassho() {
	const baysX = randomInt( 6, 8 )
	const hx = baysX * BAY / 2
	const hz = random( 3.6, 4.5 )
	const floor = 0.45
	const head = floor + 1.9
	const pitch = random( 0.98, 1.06 )
	const overhang = random( 0.85, 1.05 )
	const kera = random( 0.6, 0.85 )

	return { hx: hx + kera, hz: hz + overhang, build: ( site, lit ) => {
		const tan = Math.tan( pitch )
		const eaveY = head - 0.3
		const gableY = eaveY + overhang * tan - 0.04
		const gableHeight = hz * tan * 0.98
		grounded( site, hx, hz )
		site.band( 'wood', rect( hx, hz ), 0, gableY, true )
		const entrance = facade( site, hx, hz, baysX, floor, head, lit )
		frame( site, hx, hz, baysX, Math.round( hz * 2 / BAY ), floor, head )
		paperLantern( site, entrance, head - 0.45, hz + 0.4, lit )
		const shoji = lit ? 'window' : 'pane'
		for ( const end of [-1, 1] ) {
			site.gable( 'wood', end * ( hx - 0.05 ), hz * 0.98, gableY, gableHeight )
			// Window rows shrink with the gable, one floor above the other.
			for ( let y = 0.45; y + 1.4 < gableHeight; y += 2.1 ) {
				const half = hz * ( 1 - ( y + 1 ) / gableHeight ) - 0.3
				const count = Math.floor( half * 2 / 1.2 )
				site.stroke( [[end * ( hx + 0.03 ), gableY + y - 0.15, -half - 0.2], [end * ( hx + 0.03 ), gableY + y - 0.15, half + 0.2]], 0.16, TIMBER )
				for ( let i = 0; i < count; i++ ) {
					const z = ( i - ( count - 1 ) / 2 ) * 1.2
					site.band( shoji, [[end * ( hx - 0.02 ), z - 0.415], [end * ( hx - 0.02 ), z + 0.415]], gableY + y, gableY + y + 0.95 )
				}
			}
		}
		const vent = thatchRoof( site, { hx: hx + kera, hz: hz + overhang, eaveY, pitch, style: 'kirizuma', overhang, thickness: 0.9 } )
		return site.at( ...vent )
	} }
}

/**
 * Naya: a small storehouse of clay over a skirt of charred boards, on a footing of field
 * stones, under a low roof of shingles weighted with stones.
 */
function naya() {
	const hx = random( 1.6, 2.2 )
	const hz = random( 1.25, 1.55 )
	const head = random( 2.5, 2.9 )
	const pitch = random( 0.36, 0.44 )
	const overhang = 0.5
	const kera = 0.4

	return { hx: hx + kera, hz: hz + overhang, build: site => {
		const tan = Math.tan( pitch )
		const wallTop = head + 0.1
		grounded( site, hx + 0.08, hz + 0.08 )
		site.band( 'stone', rect( hx + 0.08, hz + 0.08 ), 0, 0.32, true )
		site.band( 'plaster', rect( hx, hz ), 0.32, wallTop, true )
		site.band( 'char', rect( hx + 0.02, hz + 0.02 ), 0.32, 1.2, true )
		for ( const end of [-1, 1] ) site.gable( 'plaster', end * ( hx - 0.03 ), hz, wallTop, hz * tan )
		// A plank door, and a small barred window high on one gable end.
		site.band( 'wood', [[-0.55, hz + 0.05], [0.55, hz + 0.05]], 0.32, 2.05 )
		site.band( 'pane', [[hx + 0.04, -0.3], [hx + 0.04, 0.3]], head - 0.75, head - 0.2 )
		frame( site, hx, hz, 2, 1, 0.32, head )
		shingleRoof( site, { hx: hx + kera, hz: hz + overhang, eaveY: wallTop - overhang * tan, pitch } )
	} }
}

/** Koya: a board shed under a small thatched gable, firewood stacked along one side. */
function koya() {
	const hx = random( 1.8, 2.5 )
	const hz = random( 1.4, 1.8 )
	const head = random( 2, 2.3 )
	const pitch = random( 0.75, 0.85 )
	const overhang = 0.6
	const kera = 0.45

	return { hx: hx + kera, hz: hz + overhang, build: site => {
		const tan = Math.tan( pitch )
		const eaveY = head - 0.25
		const gableY = eaveY + overhang * tan - 0.04
		grounded( site, hx, hz )
		site.band( 'wood', rect( hx, hz ), 0, gableY, true )
		for ( const end of [-1, 1] ) site.gable( 'wood', end * ( hx - 0.04 ), hz * 0.98, gableY, hz * tan * 0.98 )
		frame( site, hx, hz, 2, 1, 0.1, head )
		woodpile( site, [-hx + 0.2, hz + 0.25], [hx - 0.2, hz + 0.25], 1.3 )
		thatchRoof( site, { hx: hx + kera, hz: hz + overhang, eaveY, pitch, style: 'kirizuma', overhang, thickness: 0.45 } )
	} }
}

/** Hasa: a rice-drying rack, its rails hung with sheaves. Each sheaf is one billboard line. */
function dryingRack( site, { x, z, bays } ) {
	const length = bays * 1.8
	for ( let i = 0; i <= bays; i++ ) site.stroke( [[x + i * 1.8, 0, z], [x + i * 1.8, 2.7, z]], 0.12, TIMBER )
	for ( const y of [0.95, 1.5, 2.05, 2.6] ) {
		site.stroke( [[x - 0.2, y, z], [x + length + 0.2, y, z]], 0.07, TIMBER )
		if ( random() > 0.85 ) continue
		for ( let s = x + 0.12; s < x + length - 0.08; s += 0.19 ) {
			// A sheaf hangs over the rail by its tied stalks, and its heavy ears flare below.
			site.stroke( [[s, y + 0.06, z], [s + random( -0.05, 0.05 ), y - random( 0.38, 0.5 ), z]], 0.2, pickInArray( SHEAVES ), t => 0.75 + t * 0.45 )
		}
	}
}

/**
 * Sugi: a cedar is one wide billboard line, a tall narrow column. Its width steps in a little
 * at every tier of branches, under a crown that rounds off to a point.
 */
function cedar( site, x, z, height ) {
	const tiers = Math.round( height * random( 0.7, 0.9 ) )
	const trunk = 0.1
	const lean = random( -0.3, 0.3 )
	const crown = t => {
		if ( t <= trunk ) return 0.14
		const up = ( t - trunk ) / ( 1 - trunk )
		return Math.pow( 1 - up, 0.5 ) * ( 1 - 0.2 * ( up * tiers % 1 ) ) + 0.02
	}
	// Two points per tier: its wide foot, and its narrow top just under the next tier.
	const levels = [0, trunk, ...times( tiers * 2, i => trunk + ( 1 - trunk ) * ( Math.floor( i / 2 ) + ( i % 2 ) * 0.93 + 0.001 ) / tiers ), 1]
	const shade = random( 0.8, 1.15 )
	const tint = { from: _from.set( CEDAR.from ).multiplyScalar( shade ).getHex(), to: _to.set( CEDAR.to ).multiplyScalar( shade ).getHex() }
	site.leaf( levels.map( t => [x + lean * t, height * t, z] ), height * random( 0.15, 0.19 ), tint, crown )
}

/** Take: a bamboo culm is one thin line bowing over at the top, with sprays of leaves along its upper half. */
function bamboo( site, x, z ) {
	const height = random( 6.5, 10 )
	const way = random( 0, TAU )
	const bow = random( 0.6, 2 )
	const culm = t => [x + Math.cos( way ) * bow * t * t, height * ( t - 0.08 * t * t ), z + Math.sin( way ) * bow * t * t]
	site.leaf( times( 7, i => culm( i / 6 ) ), 0.075, BAMBOO, t => 1 - t * 0.65 )
	for ( let spray = randomInt( 6, 9 ); spray > 0; spray-- ) {
		const [sx, sy, sz] = culm( random( 0.45, 1 ) )
		const angle = random( 0, TAU )
		const reach = random( 0.5, 1.1 )
		site.leaf(
			[[sx, sy, sz], [sx + Math.cos( angle ) * reach * 0.6, sy - 0.05, sz + Math.sin( angle ) * reach * 0.6], [sx + Math.cos( angle ) * reach, sy - random( 0.25, 0.5 ), sz + Math.sin( angle ) * reach]],
			0.2, { from: 0x3E6C2C, to: pickInArray( BAMBOO_LEAVES ) }, t => Math.sin( Math.PI * ( 0.15 + t * 0.85 ) ),
		)
	}
}

/**
 * What grows behind the house from x0 to x1, around depth z: a grove of bamboo, or a windbreak
 * of cedars in `rows` staggered rows.
 */
function backdrop( site, { kind, x0, x1, z, rows = 1 } ) {
	if ( kind === 'bamboo' ) {
		for ( let x = x0; x < x1; x += 0.55 * random( 0.6, 1.4 ) ) bamboo( site, x, z + random( -1.5, 1.5 ) )
		return
	}
	for ( let row = 0; row < rows; row++ ) {
		for ( let x = x0 + random( 0, 1.6 ); x < x1; x += random( 1.9, 3.1 ) ) cedar( site, x, z - row * 1.9 + random( -0.5, 0.5 ), random( 9, 14.5 ) )
	}
}

/** `palette` at `light`, from 0 in its deepest shade to 1 where the sun lies on it. */
function foliage( palette, light ) {
	const at = Math.min( 0.999, Math.max( 0, light ) ) * ( palette.length - 1 )
	return _from.set( palette[Math.floor( at )] ).lerp( _to.set( palette[Math.floor( at ) + 1] ), at % 1 ).getHex()
}

/**
 * A clump of leaves: one short billboard line, a disc `width` meters wide and `height` tall
 * that tops out at [x, y, z]. It is washed from its sunlit top down to its shaded underside,
 * like the cedars, and `light` says how much sun the whole clump gets.
 */
function clump( site, x, y, z, width, height, palette, light ) {
	const tint = { from: foliage( palette, light + 0.3 ), to: foliage( palette, light - 0.3 ) }
	// Leaves break the outline of a clump: it swells and narrows a little, each one its own way.
	const lumps = random( 5, 8 )
	const phase = random( 0, TAU )
	const outline = t => disc( t ) * ( 0.9 + 0.1 * Math.cos( t * lumps + phase ) )
	// Its points close in toward both ends, where a disc turns fastest.
	site.leaf( times( 13, i => [x, y - height * ( 1 - Math.cos( Math.PI * i / 12 ) ) / 2, z] ), width, tint, outline )
}

/**
 * A tree in flat pads on a winding trunk, `height` meters tall: each pad is a few clumps of
 * leaves, wider than they are tall, in the tones of `palette`. The lower pads reach out to
 * one side then the other, and the top one sits on the trunk.
 */
function layered( site, x, z, height, palette, bark ) {
	const size = height / 5
	const sway = random( 0.5, 1.1 ) * pickInArray( [-1, 1] ) * size
	const trunk = t => [x + Math.sin( t * 3.1 ) * sway * 0.6 + sway * t * 0.5, height * t, z + Math.sin( t * 2.3 ) * 0.3 * size]
	site.leaf( times( 7, i => trunk( i / 6 ) ), 0.3 * size, bark, t => 1 - t * 0.55 )
	for ( let pad = 0; pad < 5; pad++ ) {
		const [px, py, pz] = trunk( Math.min( 1, 0.45 + pad * 0.14 ) )
		const reach = ( 2.1 - pad * 0.26 ) * random( 0.85, 1.15 ) * size
		const side = pad < 4 ? ( pad % 2 ? 1 : -1 ) * reach * 0.5 : 0
		for ( const [dx, dz] of [[1, 0], [0.3, 0.6], [-0.2, -0.5]] ) {
			const light = 0.22 + pad * 0.1 + ( dx * site.sun[0] + dz * site.sun[1] ) * 0.2 + random( -0.06, 0.06 )
			clump( site, px + side * dx + random( -0.2, 0.2 ) * size, py + 0.42 * size, pz + dz * reach * 0.5, reach * random( 0.75, 1 ), 0.62 * size, palette, light )
		}
	}
}

/** Matsu: a red pine, its needles in flat pads. */
const pine = ( site, x, z, height = random( 4, 6 ) ) => layered( site, x, z, height, PINE, { from: 0x3A241C, to: 0x8A5238 } )

/** Momiji: a maple in autumn, its leaves in spreading tiers of red and gold. */
const maple = ( site, x, z, height = random( 3.4, 4.6 ) ) => layered( site, x, z, height, MAPLE, BARK )

/** Kaki: a persimmon tree in autumn, bare branches forking four times and heavy with fruit. */
function persimmon( site, x, z ) {
	const grow = ( [sx, sy, sz], [dx, dy, dz], length, width, depth ) => {
		const bend = length * 0.12
		const middle = [sx + dx * length / 2 + random( -bend, bend ), sy + dy * length / 2 + random( -bend, bend ) / 2, sz + dz * length / 2 + random( -bend, bend )]
		const end = [sx + dx * length, sy + dy * length, sz + dz * length]
		site.leaf( [[sx, sy, sz], middle, end], width, BARK, t => 1 - t * 0.38 )
		if ( depth === 0 ) {
			for ( const [fx, fy, fz] of [middle, end] ) {
				if ( random() < 0.75 ) fruit( site, fx, fy - 0.02, fz, 0.13, true )
				else if ( random() < 0.5 ) site.leaf( [[fx, fy, fz], [fx + random( -0.12, 0.12 ), fy - 0.16, fz + random( -0.12, 0.12 )]], 0.11, AUTUMN_LEAF, t => 1 - t * 0.7 )
			}
			return
		}
		// Every shoot leaves at an angle, more level than its parent, then reaches up again.
		for ( let shoot = depth > 2 ? randomInt( 2, 3 ) : 2; shoot > 0; shoot-- ) {
			const angle = random( 0, TAU )
			const spread = random( 0.55, 0.95 )
			const dirX = dx * 0.6 + Math.cos( angle ) * spread
			const dirY = dy * 0.6 + random( 0.2, 0.55 )
			const dirZ = dz * 0.6 + Math.sin( angle ) * spread
			const invNorm = 1 / Math.sqrt( dirX * dirX + dirY * dirY + dirZ * dirZ )
			grow( end, [dirX * invNorm, dirY * invNorm, dirZ * invNorm], length * random( 0.62, 0.8 ), width * 0.62, depth - 1 )
		}
	}
	grow( [x, 0, z], [random( -0.12, 0.12 ), 1, random( -0.12, 0.12 )], random( 1.5, 2 ), 0.28, 4 )
}

const TREES = { persimmon, pine, maple }

/**
 * Toro: a stone lantern. Near the middle, where the camera can walk up to it, it is built in
 * the round like a house, of the same soft grey stone: a foot, a shaft, a platform, the
 * firebox with its paper windows, a roof of four slopes and a jewel. Further out it is carved in one line, which is all a
 * lantern is from across the paddies. Its firebox glows when `lit`.
 */
function stoneLantern( site, x, z, lit, size = 1, y = 0 ) {
	const [wx, wz] = site.spot( x, z )
	if ( wx * wx + wz * wz < GRASS_DETAIL * GRASS_DETAIL ) {
		// Each one stands turned its own way.
		const stand = new Site( site.village, wx, wz, site.yaw + dice( wx, wz ) * 1.4, site.y + y * M )
		const box = half => rect( half * size, half * size )
		const top = ( half, at ) => stand.slab( 'granite', -half * size, half * size, 0, at * size, half * 2 * size )
		stand.band( 'granite', box( 0.28 ), 0, 0.16 * size, true )
		top( 0.28, 0.16 )
		stand.band( 'granite', box( 0.1 ), 0.16 * size, 0.92 * size, true )
		stand.band( 'granite', box( 0.25 ), 0.92 * size, 1.02 * size, true )
		top( 0.25, 1.02 )
		stand.band( lit ? 'window' : 'pane', box( 0.17 ), 1.02 * size, 1.3 * size, true )
		stand.loop( 'granite', box( 0.245 ), 1.4 * size, 0.35 * size, -0.6 )
		top( 0.1, 1.5 )
		stand.band( 'granite', box( 0.045 ), 1.5 * size, 1.68 * size, true )
	} else {
		// Its foot, its shaft, the platform, the firebox, the roof and the jewel on top.
		carved( site, x, y, z, [
			[0.16, 0.56, 0.5],
			[0.76, 0.2, 0.18],
			[0.1, 0.5, 0.52],
			[0.28, 0.34, 0.34, lit ? LANTERN_GLOW : 0x3A352E],
			[0.2, 0.78, 0.32],
			[0.18, 0.14, 0.08],
		], size )
	}
	if ( lit && !y ) lampPool( site, x - 1.1 * size, x + 1.1 * size, z, 2.2 * size )
}

/**
 * Kakashi: a scarecrow on a bamboo cross, in a faded work coat and a straw hat. He is one
 * line from his pole to the point of his hat, so he turns to whoever looks at him, arms
 * out, and no part of him lies over another.
 */
function scarecrow( site, x, z ) {
	const coat = pickInArray( [0x2B4A72, 0x7A6A52, 0x8A3A2A] )
	const shade = _from.set( coat ).multiplyScalar( 0.6 ).getHex()
	const bamboo = BAMBOO.to
	carved( site, x, 0, z, [
		[0.72, 0.06, 0.06, BAMBOO],
		// The coat hangs straight to its hem, and its sleeves from the arms of the cross.
		[0.5, 0.54, 0.5, { from: shade, to: coat }],
		[0.32, 1.14, 1.32, { from: shade, to: coat }],
		[0.045, 1.66, 1.66, bamboo],
		[0.05, 0.3, 0.2, coat],
		[0.04, 0.07, 0.07, bamboo],
		// A head of cloth stuffed with straw, under a hat that comes to a point.
		[0.07, 0.2, 0.3, 0xCFC2A6],
		[0.12, 0.32, 0.32, { from: 0xCFC2A6, to: 0xEDE3CC }],
		[0.05, 0.3, 0.22, 0xEDE3CC],
		[0.24, 0.92, 0.07, { from: 0xA98A4E, to: 0xE2CB8E }],
	] )
}

/**
 * Torii: the gate of a shrine, drawn with billboard lines alone. Two vermilion pillars
 * leaning in, a lintel with upswept ends under a black cap, a tie beam, and a straw rope
 * hung with folded paper.
 */
function torii( site, x, z, base, size = 1 ) {
	const half = 1.75 * size
	const top = 3.75 * size
	const sweep = t => 0.24 * size * Math.pow( Math.abs( t * 2 - 1 ), 2.2 )
	for ( const side of [-1, 1] ) {
		site.stroke( [[x + side * ( half + 0.14 * size ), base, z], [x + side * half, top - 0.12 * size, z]], 0.3 * size, { from: 0x8E2A14, to: VERMILION } )
		site.stroke( [[x + side * ( half + 0.14 * size ), base, z], [x + side * ( half + 0.125 * size ), base + 0.85 * size, z]], 0.37 * size, LACQUER )
	}
	site.stroke( times( 9, i => [x + ( i / 8 - 0.5 ) * 5.2 * size, top + sweep( i / 8 ), z] ), 0.3 * size, VERMILION )
	site.stroke( times( 9, i => [x + ( i / 8 - 0.5 ) * 5.44 * size, top + 0.2 * size + sweep( i / 8 ) * 1.15, z] ), 0.12 * size, LACQUER )
	site.stroke( [[x - 2.2 * size, top - 0.78 * size, z], [x + 2.2 * size, top - 0.78 * size, z]], 0.2 * size, VERMILION )
	site.stroke( [[x, top - 0.74 * size, z], [x, top - 0.1 * size, z]], 0.24 * size, VERMILION )
	shimenawa( site, x - 1.6 * size, x + 1.6 * size, top - 1.08 * size, z, size )
}

/** Shimenawa: a straw rope, thickest in the middle, hung with zigzags of white paper. */
function shimenawa( site, x0, x1, y, z, size = 1 ) {
	const sag = t => y - Math.sin( Math.PI * t ) * 0.16 * size
	site.stroke( times( 9, i => [x0 + ( x1 - x0 ) * i / 8, sag( i / 8 ), z] ), 0.13 * size, STRAW, t => 0.55 + Math.sin( Math.PI * t ) * 0.45 )
	const papers = size < 0.7 ? 2 : 4
	for ( let i = 1; i <= papers; i++ ) {
		const t = i / ( papers + 1 )
		const x = x0 + ( x1 - x0 ) * t
		site.stroke( times( 4, k => [x + ( k % 2 ? 0.07 : -0.03 ) * size, sag( t ) - ( 0.06 + k * 0.11 ) * size, z] ), 0.09 * size, WASHI )
	}
}

/**
 * A wayside shrine: a small wooden box under a shingled gable, on a footing of stone, with
 * a lamp behind its lattice door. It stands a little above the ground it is given, at `y`.
 */
function waysideShrine( site, lit ) {
	const hx = 0.52
	const hz = 0.42
	const foot = 0.5
	const head = 1.22
	const pitch = 0.72
	const overhang = 0.3
	const tan = Math.tan( pitch )
	site.band( 'stone', rect( hx + 0.22, hz + 0.22 ), 0, foot, true )
	site.slab( 'stone', -hx - 0.22, hx + 0.22, 0, foot, ( hz + 0.22 ) * 2 )
	site.band( 'wood', rect( hx, hz ), foot, head, true )
	site.band( lit ? 'door' : 'wood', [[-hx * 0.72, hz + 0.02], [hx * 0.72, hz + 0.02]], foot + 0.07, head - 0.07 )
	for ( const end of [-1, 1] ) site.gable( 'wood', end * ( hx - 0.02 ), hz, head, hz * tan )
	const eaveY = head - overhang * tan + 0.02
	const reach = hz + overhang
	for ( const side of [-1, 1] ) site.slope( 'shingles', -hx - overhang, hx + overhang, side * reach / 2, eaveY + reach * tan / 2, reach / Math.cos( pitch ), pitch, side )
	site.stroke( [[-hx - overhang - 0.04, eaveY + reach * tan + 0.04, 0], [hx + overhang + 0.04, eaveY + reach * tan + 0.04, 0]], 0.1, TIMBER )
	shimenawa( site, -hx * 0.95, hx * 0.95, head - 0.02, hz + overhang * 0.75, 0.42 )
}

/**
 * Hokora: a small shrine on a stone podium. A raised sanctuary with slatted doors under a
 * deep roof of cypress bark, forked finials at both ends of the ridge.
 */
function hokora() {
	const hx = 1.15
	const hz = 0.95
	const pitch = 0.82
	const overhang = 0.95

	return { hx: hx + 1.1, hz: hz + 1.3, build: ( site, lit ) => {
		grounded( site, hx + 0.55, hz + 0.55 )
		site.band( 'stone', rect( hx + 0.55, hz + 0.55 ), 0, 0.5, true )
		site.slab( 'stone', -hx - 0.55, hx + 0.55, 0, 0.5, ( hz + 0.55 ) * 2 )
		site.slab( 'stone', -0.75, 0.75, hz + 0.8, 0.25, 0.5 )
		site.band( 'stone', [[-0.75, hz + 1.05], [0.75, hz + 1.05]], 0, 0.25 )
		for ( const x of [-hx, hx] ) for ( const z of [-hz, hz] ) site.stroke( [[x, 0.5, z], [x, 2.5, z]], 0.16, TIMBER )
		site.slab( 'deck', -hx - 0.3, hx + 0.3, 0, 1, ( hz + 0.3 ) * 2 )
		site.band( 'wood', rect( hx, hz ), 1, 2.45, true )
		site.band( lit ? 'door' : 'wood', [[-0.6, hz + 0.03], [0.6, hz + 0.03]], 1.05, 2.25 )
		shimenawa( site, -0.95, 0.95, 2.3, hz + 0.85 )
		const eaveY = 2.3
		const thickness = 0.32
		thatchRoof( site, { hx: hx + 0.8, hz: hz + overhang, eaveY, pitch, style: 'kirizuma', overhang, thickness } )
		// Chigi: the bargeboards cross at the ridge and run on into the sky.
		const ridgeY = eaveY + thickness + ( hz + overhang ) * Math.tan( pitch )
		for ( const end of [-1, 1] ) {
			for ( const side of [-1, 1] ) site.stroke( [[end * ( hx + 0.8 ), ridgeY - 0.75, side * 0.72], [end * ( hx + 0.8 ), ridgeY + 0.95, side * -0.62]], 0.13, TIMBER )
		}
	} }
}

/** The outline of a mound around `bounds`: a capsule centered on [cx, cz], `half` long each way and `radius` wide. */
function capsule( { minX, maxX, minZ, maxZ } ) {
	const hx = ( maxX - minX ) / 2
	const hz = ( maxZ - minZ ) / 2
	// Just wide enough for the corners of the yard to stay on it.
	return { cx: ( minX + maxX ) / 2, cz: ( minZ + maxZ ) / 2, half: Math.max( 0.1, hx - hz * 0.5 ), radius: hz * 1.12 }
}

/**
 * The shore of a mound: the capsule that holds a farmstead, swollen here and there, as a hand
 * would draw an island. Everything is in meters, in the frame of the farmstead.
 * `reach( angle )` is how far the shore lies from the middle of the mound, [cx, cz], never
 * less than the capsule. `outline( out )` is the shore as points around that middle, pushed
 * `out` meters outward. `holds( x, z, inset )` tells whether a point stands on the mound,
 * `inset` meters or more from its shore. `rim( inset )` is a point somewhere along the shore,
 * and `front( x )` the z where a walk toward the paddies along x reaches it.
 */
function shoreOf( { cx, cz, half, radius } ) {
	const swells = [[2, 0.13], [3, 0.12], [5, 0.07]].map( ( [turns, most] ) => [turns, random( 0.35, 1 ) * most, random( 0, TAU )] )
	const reach = angle => {
		const c = Math.abs( Math.cos( angle ) )
		const s = Math.abs( Math.sin( angle ) )
		// A ray from the middle leaves the capsule through its straight side, or through a round end.
		const side = radius / Math.max( s, 1e-6 )
		const capsule = side * c <= half ? side : half * c + Math.sqrt( Math.max( 0, radius * radius - half * half * s * s ) )
		return capsule * ( 1 + swells.reduce( ( sum, [turns, swell, phase] ) => sum + swell * Math.max( 0, Math.sin( angle * turns + phase ) ), 0 ) )
	}
	const around = times( SHORE_STEPS, i => {
		const angle = i / SHORE_STEPS * TAU
		return [Math.cos( angle ) * reach( angle ), Math.sin( angle ) * reach( angle )]
	} )
	const outline = ( out = 0 ) => around.map( ( [x, z], i ) => {
		const [ax, az] = around[( i + SHORE_STEPS - 1 ) % SHORE_STEPS]
		const [bx, bz] = around[( i + 1 ) % SHORE_STEPS]
		const dx = bx - ax
		const dz = bz - az
		const length = Math.sqrt( dx * dx + dz * dz )
		// The outline turns with the angle, so the water is on the right of its way.
		return [x + dz / length * out, z - dx / length * out]
	} )
	const holds = ( x, z, inset = 0 ) => {
		const dx = x - cx
		const dz = z - cz
		const r = reach( Math.atan2( dz, dx ) ) - inset
		return dx * dx + dz * dz < r * r
	}
	const rim = inset => {
		const angle = random( 0, TAU )
		return [cx + Math.cos( angle ) * ( reach( angle ) - inset ), cz + Math.sin( angle ) * ( reach( angle ) - inset )]
	}
	const front = x => {
		let [on, off] = [cz, cz + ( half + radius ) * 2]
		for ( let step = 0; step < 18; step++ ) {
			const z = ( on + off ) / 2
			if ( holds( x, z ) ) on = z
			else off = z
		}
		return on
	}
	// How far the mound reaches from its middle along x and along z.
	const span = [0, 1].map( axis => Math.max( ...around.map( point => Math.abs( point[axis] ) ) ) )
	return { cx, cz, reach, outline, holds, rim, front, span }
}

/**
 * The mound a farmstead stands on, `height` meters above the water, or any other piece of
 * land. Its turf is rings of ribbon, from the shore in to the middle: the outermost follows
 * the shore, so the island keeps the outline a hand drew. A grassy bank slopes from the
 * shore into the water, and a bund runs along its foot, like the bund of a paddy: the
 * paddies around the mound end against it.
 */
function mound( site, shore, height = PLOT_HEIGHT ) {
	const island = site.child( shore.cx, shore.cz, 0 )
	const ring = shore.outline( -TURF_RING / 2 )
	const radii = ring.map( ( [x, z] ) => Math.sqrt( x * x + z * z ) )
	// Each ring laps the one outside it. They lie in one plane and wear one paint, so the lap never shows.
	const step = TURF_RING * 0.8 / Math.max( ...radii )
	let scale = 1
	for ( ; scale * Math.min( ...radii ) > TURF_RING * 0.75; scale -= step ) {
		island.loop( 'grass', ring.map( ( [x, z] ) => [x * scale, z * scale] ), 0, TURF_RING )
	}
	// What is left in the middle, inside the last ring: one strip with round ends.
	const [spanX, spanZ] = shore.span.map( reach => reach * ( scale + step ) )
	const length = Math.max( 0.1, spanX - spanZ )
	island.strip( 'grass', [-length, 0], [length, 0], 0, spanZ * 2 )
	island.loop( 'grass', shore.outline( 0.57 ), -0.33, 1.3, -0.5 )
	const bund = shore.outline( SHORE_BUND )
	island.stroke( [...bund, bund[0]].map( ( [x, z] ) => [x, 0.03 - height, z] ), 0.11, BUND )
}

/**
 * Grass at [x, y, z]: a tuft of three blades, turned any way. There is always another beside
 * it, turned another. Blades are the smallest triangles of the picture, and the costliest
 * for what they cover: a tuft has no more of them than it needs to read as one.
 */
function grass( site, x, y, z, height ) {
	site.tuft( x, y, z, height, random( 0, Math.PI ), random( -0.3, 0.3 ), 3 )
}

/**
 * Grass on a mound. It grows tall along the water and short across the turf, `density`
 * tufts of it to the square meter, and keeps off `clear( x, z )`.
 */
function blades( site, shore, clear, density ) {
	const edge = shore.outline( -0.15 )
	edge.forEach( ( [x0, z0], i ) => {
		const [x1, z1] = edge[( i + 1 ) % edge.length]
		const dx = x1 - x0
		const dz = z1 - z0
		const length = Math.sqrt( dx * dx + dz * dz )
		for ( let d = random( 0, 0.3 ); d < length; d += random( 0.12, 0.3 ) / density ) {
			grass( site, shore.cx + x0 + ( x1 - x0 ) * d / length + random( -0.4, 0.4 ), 0, shore.cz + z0 + ( z1 - z0 ) * d / length + random( -0.4, 0.4 ), random( 0.35, 0.95 ) )
		}
	} )
	const [spanX, spanZ] = shore.span
	for ( let count = Math.round( spanX * spanZ * 7.4 * density ); count > 0; count-- ) {
		const x = shore.cx + random( -spanX, spanX )
		const z = shore.cz + random( -spanZ, spanZ )
		if ( !shore.holds( x, z, 0.4 ) || clear( x, z ) ) continue
		grass( site, x, 0, z, random( 0.14, 0.46 ) )
	}
}

/**
 * Susuki: pampas grass. A sheaf of arching leaves, and stalks that bow under pale plumes: the
 * low sun lights them like lamps.
 */
function susuki( site, x, z ) {
	const arch = ( angle, reach, height ) => t => [x + Math.cos( angle ) * reach * t * t, height * ( t - 0.14 * t * t ), z + Math.sin( angle ) * reach * t * t]
	for ( let leaf = randomInt( 7, 10 ); leaf > 0; leaf-- ) {
		const at = arch( random( 0, TAU ), random( 0.5, 1.1 ), random( 0.7, 1.2 ) )
		site.leaf( times( 5, i => at( i / 4 ) ), 0.05, STEM, t => 1 - t * 0.8 )
	}
	for ( let stalk = randomInt( 3, 6 ); stalk > 0; stalk-- ) {
		const at = arch( random( 0, TAU ), random( 0.3, 0.8 ), random( 1.5, 2.2 ) )
		site.leaf( times( 5, i => at( i / 4 * 0.8 ) ), 0.03, { from: STEM.from, to: 0xC6B878 } )
		// The plume runs on from the stalk, long and thin, and droops under its own seed.
		site.leaf( times( 7, i => {
			const t = i / 6
			const [px, py, pz] = at( 0.72 + t * 0.42 )
			return [px, py - t * t * 0.32, pz]
		} ), 0.1, PLUME, t => Math.sin( Math.PI * ( 0.06 + t * 0.9 ) ) ** 0.7 )
	}
}

/** Higanbana: a red spider lily, a bare stem under a flame of red. They flower where the turf meets the water. */
function spiderLily( site, x, z ) {
	const height = random( 0.36, 0.55 )
	const top = [x + random( -0.06, 0.06 ), height, z + random( -0.06, 0.06 )]
	site.leaf( [[x, 0, z], top], 0.028, STEM )
	site.leaf( times( 5, i => [top[0], height + 0.1 - i / 4 * 0.18, top[2]] ), 0.24, SPIDER_LILY, round )
}

/** Cosmos: a pink or white flower nodding on a thin stem. */
function cosmos( site, x, z ) {
	const height = random( 0.55, 0.95 )
	const top = [x + random( -0.12, 0.12 ), height, z + random( -0.12, 0.12 )]
	site.leaf( [[x, 0, z], [( x + top[0] ) / 2 + random( -0.05, 0.05 ), height * 0.55, ( z + top[2] ) / 2], top], 0.02, STEM )
	site.leaf( times( 5, i => [top[0], height + 0.08 - i / 4 * 0.16, top[2]] ), 0.17, pickInArray( COSMOS ), disc )
}

/**
 * What flowers on a mound: pampas grass and drifts of spider lilies along the water, cosmos
 * across the turf. Everything keeps off `clear( x, z )`.
 */
function flowers( site, shore, clear ) {
	const drift = ( [x, z], count, spread, plant ) => {
		for ( let i = 0; i < count; i++ ) {
			const fx = x + random( -spread, spread ) + random( -spread, spread )
			const fz = z + random( -spread, spread ) + random( -spread, spread )
			if ( shore.holds( fx, fz, 0.2 ) && !clear( fx, fz ) ) plant( site, fx, fz )
		}
	}
	const [spanX, spanZ] = shore.span
	for ( let sheaf = Math.round( ( spanX + spanZ ) * 0.3 ); sheaf > 0; sheaf-- ) drift( shore.rim( random( 0.5, 1.4 ) ), 1, 0, susuki )
	for ( let lilies = randomInt( 3, 5 ); lilies > 0; lilies-- ) drift( shore.rim( random( 0.6, 1.6 ) ), randomInt( 9, 18 ), 0.8, spiderLily )
	for ( let patch = randomInt( 1, 3 ); patch > 0; patch-- ) drift( shore.rim( random( 2, spanZ * 0.6 ) ), randomInt( 12, 22 ), 1.2, cosmos )
}

/** A farmhouse with up to two annexes, its yard, its trees and what grows behind it. */
function planFarmstead() {
	const main = ( random() < 0.8 ? minka : gassho )()
	const buildings = [{ plan: main, x: 0, z: 0, yaw: 0 }]
	let minX = -main.hx
	let maxX = main.hx
	let minZ = -main.hz
	let maxZ = main.hz
	for ( const side of [-1, 1] ) {
		if ( random() > 0.6 ) continue
		const annex = ( random() < 0.5 ? naya : koya )()
		// An annex may turn its gable end to the yard.
		const turned = random() < 0.4
		const [ax, az] = turned ? [annex.hz, annex.hx] : [annex.hx, annex.hz]
		const x = side * ( main.hx + random( 1, 2.6 ) + ax )
		const z = random( -main.hz * 0.6, main.hz * 0.25 )
		buildings.push( { plan: annex, x, z, yaw: turned ? side * Math.PI / 2 : 0, hx: ax, hz: az } )
		minX = Math.min( minX, x - ax )
		maxX = Math.max( maxX, x + ax )
		minZ = Math.min( minZ, z - az )
		maxZ = Math.max( maxZ, z + az )
	}

	// The yard in front of the house: a drying rack, a stone lantern, a scarecrow by the path.
	const yard = maxZ
	let rack = null
	if ( random() < 0.55 ) {
		const bays = randomInt( 3, 5 )
		rack = { x: random( minX + 1, maxX - 1 - bays * 1.8 ), z: yard + 1.6, bays }
		maxZ += 1.2
	}
	const lantern = random() < 0.7 ? { x: random( -main.hx * 0.6, main.hx * 0.6 ), z: main.hz + random( 1.2, 2 ) } : null
	// Trees stand clear of the roofs, each in a strip of yard of its own.
	const trees = []
	for ( const side of [-1, 1] ) {
		const pick = random()
		const kind = pick < 0.3 ? 'persimmon' : pick < 0.55 ? 'pine' : pick < 0.75 ? 'maple' : null
		if ( !kind ) continue
		trees.push( { kind, x: side < 0 ? minX - 2.6 : maxX + 2.6, z: yard + random( -2.5, 1 ) } )
		if ( side < 0 ) minX -= 3.4
		else maxX += 3.4
	}
	// What shelters the house from behind: a windbreak of tall cedars, as around the shrine,
	// for some farmsteads, a bamboo grove for others, and the open paddies for the rest.
	const shelter = random()
	const behind = shelter < 0.45
		? { kind: 'cedar', x0: minX - 0.5, x1: maxX + 0.5, z: minZ - 1.9, rows: random() < 0.5 ? 2 : 1 }
		: shelter < 0.8 ? { kind: 'bamboo', x0: minX - 0.5, x1: maxX + 0.5, z: minZ - 1.7 } : null
	if ( behind ) minZ -= behind.rows === 2 ? 5 : 3.2
	// Yashiki-gami: the small shrine of the household, in a back corner of its ground.
	const side = pickInArray( [-1, 1] )
	const householdShrine = random() < 0.4 ? { x: side < 0 ? minX - 1.5 : maxX + 1.5, z: minZ + 2.2, yaw: side * -0.5 } : null
	if ( householdShrine && side < 0 ) minX -= 2.6
	else if ( householdShrine ) maxX += 2.6

	return {
		buildings,
		rack,
		lantern,
		trees,
		behind,
		householdShrine,
		scarecrow: random() < 0.45,
		yard: { hx: main.hx * 0.8, z: main.hz + 1.5 },
		lit: random() < 0.85,
		bounds: { minX: minX - 1.2, maxX: maxX + 1.2, minZ: minZ - 1, maxZ: maxZ + 2.4 },
	}
}

/** The village shrine: a hokora in a grove of tall cedars, a maple beside it, stone lanterns along its path. */
function planShrine() {
	return {
		shrine: true,
		buildings: [{ plan: hokora(), x: 0, z: -1.6, yaw: 0 }],
		trees: [{ kind: 'maple', x: pickInArray( [-4.4, 4.4] ), z: 1.2 }],
		yard: { hx: 0, z: 0 },
		lit: true,
		bounds: { minX: -7.5, maxX: 7.5, minZ: -8, maxZ: 5 },
	}
}

/**
 * Build `plan` on `site`: its mound, its buildings and what grows and stands around them.
 * Returns the farmstead as the lanes need it: where its hearth smoke leaves the roof of the
 * main house, if it has one, its `gate` at the foot of the mound, as a world [x, z], its
 * `shore`, the ground the rice has to leave to it, as `claims`, and for the shrine the spot
 * of `water` its torii stands in.
 */
function buildFarmstead( plan, site ) {
	const shore = shoreOf( capsule( plan.bounds ) )
	mound( site, shore )
	const pathX = plan.shrine ? 0 : random( -1.5, 1.5 )
	const front = shore.front( pathX )
	// A worn footpath crosses the yard and steps down the bank to the lane.
	site.strip( 'earth', [pathX, plan.yard.z], [pathX, front - 0.3], 0.03, 0.6 )
	site.village.earth.add( site.path( [[pathX, 0.03, front - 0.5], [pathX, LANE_HEIGHT + 0.025, front + GATE]] ), { width: 0.6 } )
	if ( plan.yard.hx ) site.strip( 'earth', [-plan.yard.hx, plan.yard.z], [plan.yard.hx, plan.yard.z], 0.02, 3.4 )

	// Only the main house, built first, returns where its hearth smoke leaves the roof.
	const [vent] = plan.buildings.map( ( { plan: building, x, z, yaw } ) => building.build( site.child( x, z, yaw ), plan.lit ) )
	const roofs = plan.buildings.map( ( { plan: building, x, z, hx = building.hx, hz = building.hz } ) => [x, z, hx + 0.3, hz + 0.3] )
	const yard = plan.yard
	const clear = ( x, z ) => {
		if ( Math.abs( x - pathX ) < 0.6 && z > yard.z ) return true
		// The yard ends in two half discs, as wide as it is deep.
		if ( yard.hx && Math.abs( x ) < yard.hx + 1.9 && Math.abs( z - yard.z ) < 2 ) return true
		return roofs.some( ( [bx, bz, hx, hz] ) => Math.abs( x - bx ) < hx && Math.abs( z - bz ) < hz )
	}
	// Level of detail: far from the middle no camera comes near enough to tell the tufts apart.
	const density = site.x * site.x + site.z * site.z < GRASS_DETAIL * GRASS_DETAIL ? 1 : 0.4
	blades( site, shore, clear, density )
	flowers( site, shore, clear )
	// Boulders lie where the turf meets the water.
	for ( let count = randomInt( 2, 5 ); count > 0; count-- ) {
		const [x, z] = shore.rim( random( -0.3, 0.5 ) )
		boulder( site, x, z, random( 0.45, 1.05 ), -0.12 )
	}

	if ( plan.rack ) dryingRack( site, plan.rack )
	if ( plan.lantern ) stoneLantern( site, plan.lantern.x, plan.lantern.z, plan.lit )
	if ( plan.behind ) backdrop( site, plan.behind )
	if ( plan.scarecrow ) scarecrow( site, pathX + pickInArray( [-1.6, 1.6] ), front - 0.8 )
	for ( const { kind, x, z } of plan.trees ) TREES[kind]( site, x, z )
	if ( plan.householdShrine ) {
		const { x, z, yaw } = plan.householdShrine
		waysideShrine( site.child( x, z, yaw ), plan.lit )
		stone( site, x + Math.sin( yaw ) * 0.9 + 0.5, 0.2, z + Math.cos( yaw ) * 0.9, 0.24 )
	}

	const claims = [{ area: shore.outline( SHORE_CLAIM ).map( ( [x, z] ) => site.spot( shore.cx + x, shore.cz + z ) ) }]
	let gate = front + GATE
	let water = null
	if ( plan.shrine ) {
		// The path runs from the lane under the torii, which stands in the water, between
		// stone lanterns and two guardians, and up to the steps. Tall cedars close the grove behind.
		site.strip( 'stone', [0, 0.4], [0, front - 0.6], 0.04, 1.3 )
		torii( site, 0, front + 1.9, -PLOT_HEIGHT - 0.25 )
		water = site.spot( 0, front + 1.9 )
		claims.push( { path: [site.spot( -2, front + 1.9 ), site.spot( 2, front + 1.9 )], radius: 1.9 } )
		gate = front + 3.6
		for ( const side of [-1, 1] ) {
			stoneLantern( site, side * 1.5, 2.3, true )
			stoneLantern( site, side * 1.25, front - 1.4, true, 0.8 )
			// Komainu: a guardian on a plinth, either side of the way.
			carved( site, side * 1.5, 0, 4, [[0.5, 0.52, 0.5], [0.12, 0.3, 0.52], [0.36, 0.56, 0.46], [0.08, 0.3, 0.34], [0.2, 0.36, 0.26]] )
		}
		for ( let angle = 0.25; angle < Math.PI - 0.2; angle += random( 0.16, 0.3 ) ) {
			const out = random( 5.2, 7.2 )
			cedar( site, Math.cos( angle ) * out * 1.25, -1.2 - Math.sin( angle ) * out, random( 11, 17 ) )
		}
	}
	return { vent, site, shore, claims, water, lit: plan.lit, gate: site.spot( pathX, gate ), door: site.spot( pathX, front + 0.2 ) }
}

/** `points` without those that lie in line between their neighbours, unless `keep( point )`. */
function straightened( points, keep ) {
	return points.filter( ( [x, z], i ) => {
		if ( i === 0 || i === points.length - 1 || keep( points[i] ) ) return true
		const [ax, az] = points[i - 1]
		const [bx, bz] = points[i + 1]
		return Math.abs( ( x - ax ) * ( bz - z ) - ( z - az ) * ( bx - x ) ) > 0.01
	} )
}

/**
 * A lane through `points`, as a hand would draw it: every corner is rounded over at most
 * LANE_BEND units of the two stretches that meet in it, and the lane wanders a little off the
 * straight line between two corners. A point `keep( point )` accepts stays where it is:
 * another lane ends on it.
 */
function wandering( points, keep ) {
	const corners = straightened( points, keep )
	const rounded = [corners[0]]
	for ( let i = 1; i < corners.length - 1; i++ ) {
		const [x, z] = corners[i]
		if ( keep( corners[i] ) ) {
			rounded.push( corners[i] )
			continue
		}
		const [from, to] = [corners[i - 1], corners[i + 1]].map( ( [ox, oz] ) => {
			const dx = ox - x
			const dz = oz - z
			const length = Math.sqrt( dx * dx + dz * dz )
			const along = Math.min( LANE_BEND, length * 0.45 ) / length
			return [x + dx * along, z + dz * along]
		} )
		for ( let step = 0; step <= 4; step++ ) {
			const t = step / 4
			rounded.push( [0, 1].map( axis => from[axis] * ( 1 - t ) ** 2 + corners[i][axis] * 2 * t * ( 1 - t ) + to[axis] * t ** 2 ) )
		}
	}
	rounded.push( corners.at( -1 ) )

	// A point every few steps along the straight stretches, so they can wander too.
	const stepped = [rounded[0]]
	for ( let i = 1; i < rounded.length; i++ ) {
		const [ax, az] = rounded[i - 1]
		const [bx, bz] = rounded[i]
		const dx = bx - ax
		const dz = bz - az
		const pieces = Math.max( 1, Math.round( Math.sqrt( dx * dx + dz * dz ) / 5 ) )
		for ( let piece = 1; piece < pieces; piece++ ) stepped.push( [ax + dx * piece / pieces, az + dz * piece / pieces] )
		stepped.push( rounded[i] )
	}
	const phase = random( 0, TAU )
	let walked = 0
	const fixed = stepped.map( ( point, i ) => i === 0 || i === stepped.length - 1 || keep( point ) )
	return stepped.map( ( [x, z], i ) => {
		if ( fixed[i] ) return [x, z]
		const [ax, az] = stepped[i - 1]
		const [bx, bz] = stepped[i + 1]
		const dax = x - ax
		const daz = z - az
		walked += Math.sqrt( dax * dax + daz * daz )
		// No wandering right next to an end or a joint: the lane has to arrive there.
		const free = Math.min( 1, ...[-2, -1, 1, 2].map( step => fixed[i + step] ?? true ? Math.abs( step ) / 3 : 1 ) )
		const stray = ( Math.sin( walked * 0.13 + phase ) * 0.7 + Math.sin( walked * 0.047 + phase * 2 ) * 0.75 ) * free
		const dbx = bx - ax
		const dbz = bz - az
		const length = Math.sqrt( dbx * dbx + dbz * dbz ) || 1
		return [x + dbz / length * stray, z - dbx / length * stray]
	} )
}

/**
 * The lanes of the village: grassy dykes with a worn track, which follow the canals between
 * the paddies from the gate of one farmstead to the next and on to every one of the
 * `islands`, so every house and every small place can be walked to from every other, and
 * one way leads out across the plain. Stone lanterns, small guardians
 * and wayside shrines stand along them. Returns the `lanes`, each a line of world [x, z]
 * points, and the ground the rice leaves to them, as `claims`.
 */
function layLanes( village, canals, steads, islands, onMound ) {
	const plain = new Site( village, 0, 0, 0, PLOT_HEIGHT * M )
	const opened = new Map()
	const open = node => opened.get( node ) ?? opened.set( node, !onMound( canals.at( node ) ) ).get( node )
	const between = ( a, b ) => canals.at( a ).map( ( value, axis ) => ( value + canals.at( b )[axis] ) / 2 )
	// A stretch of canal a lane already follows is the cheapest way on: lanes join up.
	const worn = new Set()
	const key = ( a, b ) => a < b ? a + ':' + b : b + ':' + a
	const whim = new Map()
	const cost = ( a, b, length ) => {
		if ( !open( b ) || onMound( between( a, b ) ) ) return Infinity
		const link = key( a, b )
		if ( !whim.has( link ) ) whim.set( link, random( 1, 1.35 ) )
		return length * ( worn.has( link ) ? 0.3 : whim.get( link ) )
	}

	const joined = new Set()
	const joints = new Set()
	const ways = []
	const walk = ( way, lead = [] ) => {
		way.forEach( ( node, i ) => {
			joined.add( node )
			if ( i ) worn.add( key( way[i - 1], node ) )
		} )
		joints.add( canals.at( way.at( -1 ) ).join() )
		ways.push( [...lead, ...way.map( canals.at )] )
	}
	const distSq2 = ( [x, z] ) => x * x + z * z
	// The farmsteads nearest the middle are joined first, each to the lanes already laid.
	const nearestFirst = [...steads].sort( ( a, b ) => distSq2( a.gate ) - distSq2( b.gate ) )
	nearestFirst.forEach( ( stead, i ) => {
		const start = canals.nearest( ...stead.gate, open )
		if ( start < 0 ) return
		const way = i === 0 ? [start] : canals.route( start, node => joined.has( node ), cost )
		if ( way ) walk( way, [stead.door, stead.gate] )
	} )
	// Every island out among the paddies is reached too: from the corner of a canal nearest
	// its shore, where the lane lands on it a step in.
	for ( const { x, z, site, shore } of islands ) {
		const start = canals.nearest( x, z, node => open( node ) && !shore.holds( ...site.local( ...canals.at( node ) ), -GATE ) )
		const way = start < 0 ? null : canals.route( start, node => joined.has( node ), cost )
		if ( !way ) continue
		const [px, pz] = site.local( ...canals.at( start ) )
		const angle = Math.atan2( pz - shore.cz, px - shore.cx )
		const landing = shore.reach( angle ) - 0.8
		walk( way, [site.spot( shore.cx + Math.cos( angle ) * landing, shore.cz + Math.sin( angle ) * landing )] )
	}
	// And one way out, to wherever the plain goes.
	const away = [...joined].sort( ( a, b ) => distSq2( canals.at( b ) ) - distSq2( canals.at( a ) ) )[0]
	const outReachSq = ( LAND_REACH * 0.8 ) ** 2
	const out = away === undefined ? null : canals.route( away, node => distSq2( canals.at( node ) ) > outReachSq, cost )
	// A lane that already reaches that far needs no way out: one corner is no lane.
	if ( out?.length > 1 ) walk( out.reverse() )

	const keep = point => joints.has( point.join() )
	const lanes = ways.map( way => wandering( way, keep ) )
	const laid = ( points, y, width, look ) => village[look].add( plain.path( points.map( ( [x, z] ) => [x / M, y, z / M] ) ), { width } )
	for ( const lane of lanes ) {
		laid( lane, LANE_HEIGHT, LANE_WIDTH, 'grass' )
		laid( lane, LANE_HEIGHT + 0.025, 0.6, 'earth' )
		lane.forEach( ( [x, z], i ) => {
			if ( !i ) return
			const [ax, az] = lane[i - 1]
			const dx = x - ax
			const dz = z - az
			const length = Math.sqrt( dx * dx + dz * dz ) || 1
			const [nx, nz] = [dz / length, -dx / length]
			const density = x * x + z * z < GRASS_DETAIL * GRASS_DETAIL ? 1 : 0.4
			// Grass edges the lane on both sides.
			for ( let d = random( 0, 0.6 ); d < length; d += random( 0.55, 1.2 ) * M / density ) {
				const off = pickInArray( [-1, 1] ) * random( 0.42, 0.7 ) * M
				grass( plain, ( ax + dx * d / length + nx * off ) / M, LANE_HEIGHT, ( az + dz * d / length + nz * off ) / M, random( 0.14, 0.36 ) )
			}
		} )
	}

	// What stands along the lanes: a place every so often, a step off the track.
	const beside = ( lane, i, off ) => {
		const [x, z] = lane[i]
		const [ax, az] = lane[i - 1]
		const dx = x - ax
		const dz = z - az
		const length = Math.sqrt( dx * dx + dz * dz ) || 1
		// `yaw` turns a site so that its x runs along the lane.
		return { x: ( x + dz / length * off * M ) / M, z: ( z - dx / length * off * M ) / M, yaw: Math.atan2( dz, dx ) }
	}
	const shrines = []
	const claims = lanes.map( path => ( { path, radius: LANE_CLAIM } ) )
	for ( const lane of lanes ) {
		for ( let i = randomInt( 2, 7 ); i < lane.length - 1; i += randomInt( 5, 12 ) ) {
			const side = pickInArray( [-1, 1] )
			const pick = random()
			const near = beside( lane, i, side * 0.56 )
			if ( pick < 0.3 ) {
				stoneLantern( plain, near.x, near.z, random() < 0.8, random( 0.75, 0.95 ), LANE_HEIGHT )
			} else if ( pick < 0.5 ) {
				// Jizo stand in a row, shoulder to shoulder along the verge.
				for ( let count = randomInt( 2, 6 ), k = 0; k < count; k++ ) {
					jizo( plain, near.x + Math.cos( near.yaw ) * ( k - count / 2 ) * 0.42, near.z + Math.sin( near.yaw ) * ( k - count / 2 ) * 0.42, LANE_HEIGHT )
				}
			} else if ( pick < 0.64 ) {
				marker( plain, near.x, near.z, LANE_HEIGHT )
			} else if ( pick < 0.8 ) {
				boulder( plain, near.x, near.z, random( 0.4, 0.8 ), LANE_HEIGHT - 0.1 )
			} else {
				// A wayside shrine on a hump of turf of its own, turned to face the lane, with a
				// small torii, a lantern and a cedar or two at its back.
				const at = beside( lane, i, side * 2.9 )
				const spot = [at.x * M, at.z * M]
				if ( onMound( spot, 6 ) || shrines.some( ( [sx, sz] ) => ( sx - spot[0] ) ** 2 + ( sz - spot[1] ) ** 2 < 2025 ) ) continue
				shrines.push( spot )
				// The shrine stands to one side of the lane and its z, its front, points back at it.
				const hump = new Site( village, spot[0], spot[1], at.yaw + ( side > 0 ? 0 : Math.PI ), PLOT_HEIGHT * M )
				hump.strip( 'grass', [-0.3, 0], [0.3, 0], 0, 4.4 )
				hump.loop( 'grass', times( 20, k => [Math.cos( k / 20 * TAU ) * 2.9, Math.sin( k / 20 * TAU ) * 2.9] ), -0.33, 1.3, -0.5 )
				claims.push( { path: [spot, spot], radius: 3.3 * M } )
				waysideShrine( hump.child( 0, -0.6, 0 ), true )
				torii( hump, 0, 1.25, 0, 0.36 )
				stoneLantern( hump, pickInArray( [-1, 1] ) * 0.95, 0.7, true, 0.6 )
				for ( let count = randomInt( 1, 3 ), k = 0; k < count; k++ ) cedar( hump, ( k - ( count - 1 ) / 2 ) * 1.5 + random( -0.3, 0.3 ), -1.75 + random( -0.2, 0.2 ), random( 7, 11 ) )
				for ( let count = randomInt( 0, 2 ); count > 0; count-- ) jizo( hump, random( -1.5, 1.5 ), random( 0.4, 1.3 ) )
			}
		}
	}
	// A lantern lights the gate of a farmstead whose lamps are lit.
	for ( const { gate, door, lit } of steads ) {
		if ( !lit || random() < 0.35 ) continue
		const dx = gate[0] - door[0]
		const dz = gate[1] - door[1]
		const length = Math.sqrt( dx * dx + dz * dz ) || 1
		const side = pickInArray( [-1, 1] ) * 0.62 * M
		stoneLantern( plain, ( gate[0] + dz / length * side ) / M, ( gate[1] - dx / length * side ) / M, true, 0.85, LANE_HEIGHT )
	}
	return { lanes, claims }
}

/**
 * Grass on open land: tall along the water, a tuft here and there across the turf, `density`
 * of what would be thick. It keeps off `taken( x, z )`.
 */
function meadowGrass( site, shore, taken, density ) {
	const edge = shore.outline( -0.15 )
	edge.forEach( ( [x0, z0], i ) => {
		const [x1, z1] = edge[( i + 1 ) % edge.length]
		const dx = x1 - x0
		const dz = z1 - z0
		const length = Math.sqrt( dx * dx + dz * dz )
		for ( let d = random( 0, 0.8 ); d < length; d += random( 0.45, 0.9 ) / density ) {
			const x = shore.cx + x0 + ( x1 - x0 ) * d / length + random( -0.4, 0.4 )
			const z = shore.cz + z0 + ( z1 - z0 ) * d / length + random( -0.4, 0.4 )
			if ( !taken( x, z ) ) grass( site, x, 0, z, random( 0.3, 0.85 ) )
		}
	} )
	const [spanX, spanZ] = shore.span
	for ( let count = Math.round( spanX * spanZ * 0.9 * density ); count > 0; count-- ) {
		const x = shore.cx + random( -spanX, spanX )
		const z = shore.cz + random( -spanZ, spanZ )
		if ( shore.holds( x, z, 0.4 ) && !taken( x, z ) ) grass( site, x, 0, z, random( 0.14, 0.42 ) )
	}
}

/** `count` flowers in a drift around [x, z], `spread` meters wide, on the land inside `shore`. */
function drift( site, shore, taken, [x, z], count, spread, plant ) {
	for ( ; count > 0; count-- ) {
		const fx = x + random( -spread, spread ) + random( -spread, spread )
		const fz = z + random( -spread, spread ) + random( -spread, spread )
		if ( shore.holds( fx, fz, 0.3 ) && !taken( fx, fz ) ) plant( site, fx, fz )
	}
}

/**
 * Small places out among the paddies, each on a piece of land of its own: `half` and
 * `radius` are the least and the most its capsule can measure, in meters. Far from the
 * middle (`near` is false) a place keeps its shape and loses its detail.
 */
const PLACES = [
	// A great old tree alone, a stone lantern at its foot and lilies in its shade.
	{ half: [0.5, 2.5], radius: [4.4, 5.8], build( site, shore, taken, near ) {
		const [x, z] = [random( -1, 1 ), random( -0.6, 0.6 )]
		pickInArray( [pine, maple] )( site, x, z, random( 6.5, 8 ) )
		stoneLantern( site, x + 1.9, z + 1.3, random() < 0.7, 0.8 )
		if ( near ) drift( site, shore, taken, [x - 1.2, z + 1.4], randomInt( 9, 16 ), 0.8, spiderLily )
	} },
	// A stand of cedars, as behind the shrine, and the guardians of the way under them.
	{ half: [0.5, 2], radius: [3.6, 4.8], build( site, shore, taken, near ) {
		for ( let count = randomInt( 3, 5 ), i = 0; i < count; i++ ) cedar( site, ( i - ( count - 1 ) / 2 ) * 1.5 + random( -0.4, 0.4 ), -0.6 + random( -0.9, 0.9 ), random( 9, 15 ) )
		for ( let count = randomInt( 2, 4 ), i = 0; i < count; i++ ) jizo( site, ( i - ( count - 1 ) / 2 ) * 0.42, 1.5 )
		if ( near ) stoneLantern( site, pickInArray( [-1, 1] ) * 1.6, 1.3, true, 0.7 )
	} },
	// A clump of bamboo over pampas grass.
	{ half: [0.5, 2], radius: [3.4, 4.4], build( site, shore, taken, near ) {
		for ( let count = near ? randomInt( 8, 12 ) : 5; count > 0; count-- ) bamboo( site, random( -1.3, 1.3 ), random( -1, 1 ) )
		if ( near ) for ( const side of [-1, 1] ) susuki( site, side * random( 1.8, 2.4 ), random( 0.4, 1.4 ) )
		boulder( site, random( -2, 2 ), 1.9, random( 0.5, 0.9 ) )
	} },
	// The harvest drying on its racks, and a scarecrow to mind it.
	{ half: [3.5, 5], radius: [3.2, 4], build( site, shore, taken, near ) {
		const bays = near ? randomInt( 3, 4 ) : 2
		dryingRack( site, { x: -bays * 0.9, z: random( -0.5, 0.5 ), bays } )
		scarecrow( site, bays * 0.9 + 1.6, random( -1, 1 ) )
	} },
	// Persimmon trees, heavy with fruit, over a drift of cosmos.
	{ half: [1.5, 3.5], radius: [3.8, 4.8], build( site, shore, taken, near ) {
		for ( const side of [-1, 1] ) ( near ? persimmon : TREES.maple )( site, side * random( 1.6, 2.6 ), random( -0.8, 0.8 ) )
		if ( near ) drift( site, shore, taken, [0, 1.4], randomInt( 12, 20 ), 1.1, cosmos )
	} },
	// A pine over boulders and a marker stone.
	{ half: [0.5, 2], radius: [3.4, 4.4], build( site, shore, taken, near ) {
		pine( site, random( -0.8, 0.8 ), random( -0.8, 0 ) )
		for ( let count = randomInt( 2, 4 ); count > 0; count-- ) boulder( site, random( -2.4, 2.4 ), random( 0.6, 2.2 ), random( 0.4, 0.9 ) )
		marker( site, random( -1.4, 1.4 ), 1.6 )
		if ( near ) drift( site, shore, taken, [random( -1.5, 1.5 ), 1.8], randomInt( 6, 12 ), 0.7, spiderLily )
	} },
]

/**
 * The land of the village beyond its mounds, all of it drawn by hand like an island, and
 * none of it large: the grounds each house stands in, a few open meadows, and small places
 * here and there among the paddies. The field in the middle stays all rice, and so does the
 * ground the opening camera looks in over. Returns each piece of land, turfed but bare, with
 * what the lanes and dressLands() need of it, and the ground the rice leaves to them.
 */
function planLands( village, steads, clearAzimuth, onMound ) {
	const lands = []
	const claims = []
	const offView = ( x, z ) => {
		const azimuth = Math.atan2( z, x ) - clearAzimuth
		return Math.abs( Math.atan2( Math.sin( azimuth ), Math.cos( azimuth ) ) )
	}
	const land = ( x, z, yaw, half, radius, more ) => {
		const site = new Site( village, x, z, yaw, LAND_HEIGHT * M )
		const shore = shoreOf( { cx: 0, cz: 0, half, radius } )
		mound( site, shore, LAND_HEIGHT )
		claims.push( { area: shore.outline( SHORE_CLAIM ).map( point => site.spot( ...point ) ) } )
		lands.push( { x, z, site, shore, near: x * x + z * z < GRASS_DETAIL * GRASS_DETAIL, ...more } )
	}

	// The grounds of a house: a little land all around its mound, more behind it than in front.
	for ( const stead of steads ) {
		if ( stead.water ) continue
		const [spanX, spanZ] = stead.shore.span
		const radius = spanZ + random( 1.5, 3 )
		const half = Math.max( 0.5, spanX + random( 1.5, 3.5 ) - radius )
		const [x, z] = stead.site.spot( stead.shore.cx + random( -1, 1 ), stead.shore.cz - random( 0.3, 1.5 ) )
		land( x, z, stead.site.yaw, half, radius, { grounds: true } )
	}

	const wet = ( x, z, reach ) => steads.some( ( { water } ) => water && ( water[0] - x ) ** 2 + ( water[1] - z ) ** 2 < ( reach + 8 ) ** 2 )
	const spots = []
	// Settle `wanted` islands between two distances from the middle, each apart from the
	// others, off the mounds and off the view the opening camera has within `open`.
	const settle = ( wanted, [nearest, furthest], open, plan ) => {
		for ( let attempt = 0, settled = 0; attempt < 240 && settled < wanted; attempt++ ) {
			const angle = random( 0, TAU )
			const distance = random( nearest, furthest )
			const [x, z] = [Math.cos( angle ) * distance, Math.sin( angle ) * distance]
			const planned = plan()
			const reach = ( planned.half + planned.radius ) * 1.3 * M
			if ( Math.abs( x ) < FIELD_HALF + reach && Math.abs( z ) < FIELD_HALF + reach ) continue
			if ( offView( x, z ) < 0.6 && distance < open ) continue
			if ( wet( x, z, reach ) || onMound( [x, z], reach / M + 3 ) ) continue
			if ( spots.some( ( [sx, sz, taken] ) => ( sx - x ) ** 2 + ( sz - z ) ** 2 < ( taken + reach + 10 ) ** 2 ) ) continue
			spots.push( [x, z, reach] )
			land( x, z, random( 0, TAU ), planned.half, planned.radius, { island: true, place: planned.place } )
			settled++
		}
	}
	// A few open meadows first, while there is room, then the small places between them.
	settle( randomInt( 2, 4 ), [40, 120], 85, () => ( { half: random( 3, 7 ), radius: random( 4, 6 ) } ) )
	settle( randomInt( 9, 12 ), [44, 125], 95, () => {
		const place = pickInArray( PLACES )
		return { place, half: random( ...place.half ), radius: random( ...place.radius ) }
	} )
	return { lands, claims }
}

/** What grows and stands on the `lands`, once the `lanes` are laid: nothing grows on a lane, or up through a mound. */
function dressLands( lands, steads, lanes ) {
	const stretches = lanes.flatMap( lane => lane.slice( 1 ).map( ( to, i ) => [...lane[i], ...to] ) )
	for ( const { x, z, site, shore, near, grounds, place } of lands ) {
		// Only the mounds and the lanes that come near this land can be in its way.
		const reach = ( Math.sqrt( shore.span[0] ** 2 + shore.span[1] ** 2 ) + 2 ) * M
		const mounds = steads.filter( stead => ( stead.site.x - x ) ** 2 + ( stead.site.z - z ) ** 2 < ( reach + 40 ) ** 2 )
		const ways = stretches.filter( ( [ax, az, bx, bz] ) => {
			const dx = ( ax + bx ) * 0.5 - x
			const dz = ( az + bz ) * 0.5 - z
			const segX = bx - ax
			const segZ = bz - az
			const limit = reach + Math.sqrt( segX * segX + segZ * segZ )
			return dx * dx + dz * dz < limit * limit
		} )
		const laneHalfSq = ( LANE_WIDTH * M * 0.6 ) ** 2
		const taken = ( px, pz ) => {
			const [wx, wz] = site.spot( px, pz )
			if ( mounds.some( stead => stead.shore.holds( ...stead.site.local( wx, wz ), -0.6 ) ) ) return true
			return ways.some( ( [ax, az, bx, bz] ) => {
				const segX = bx - ax
				const segZ = bz - az
				const along = Math.min( 1, Math.max( 0, ( ( wx - ax ) * segX + ( wz - az ) * segZ ) / ( segX * segX + segZ * segZ || 1 ) ) )
				const dx = wx - ax - segX * along
				const dz = wz - az - segZ * along
				return dx * dx + dz * dz < laneHalfSq
			} )
		}
		place?.build( site, shore, taken, near )
		meadowGrass( site, shore, taken, ( near ? 0.55 : 0.2 ) * ( grounds ? 0.9 : 1 ) )
		if ( !near || place ) continue
		// Flowers on the grounds of a house, and all over an open meadow.
		for ( let drifts = grounds ? 1 : randomInt( 2, 3 ); drifts > 0; drifts-- ) drift( site, shore, taken, shore.rim( random( 1, 2.5 ) ), randomInt( 10, 18 ), 1.1, random() < 0.6 ? cosmos : spiderLily )
		if ( !grounds ) for ( let sheaves = randomInt( 1, 2 ); sheaves > 0; sheaves-- ) drift( site, shore, taken, shore.rim( random( 0.5, 1.4 ) ), 1, 0, susuki )
	}
}

/**
 * The shrine faces the field from straight across the opening view, where the sun sets
 * behind its grove, and the first farmsteads take the two sides the opening view looks at.
 * The others stand anywhere around the field, or further out among the paddies, except in
 * a wedge around `clearAzimuth`, where the opening camera looks in. Lanes along the `canals`
 * then join them all, and land is laid around the houses and here and there among the
 * paddies. Returns the vents of the hearths that smoke, and the ground the rice leaves to
 * the village.
 */
function placeFarmsteads( village, clearAzimuth, canals ) {
	const placed = []
	const smoke = []
	const steads = []
	const facing = [Math.cos( clearAzimuth + Math.PI ), Math.sin( clearAzimuth + Math.PI )]
	const toward = ( [x, z] ) => x * facing[0] + z * facing[1]
	// The four sides of the field, the ones the opening view looks at first.
	const sides = [[1, 0], [0, 1], [-1, 0], [0, -1]].sort( ( a, b ) => toward( b ) - toward( a ) )
	for ( let attempt = 0; attempt < 140 && placed.length / 2 <= FARMSTEADS; attempt++ ) {
		const plan = attempt === 0 ? planShrine() : planFarmstead()
		const land = capsule( plan.bounds )
		const front = land.cz + land.radius
		// Once the sides of the field are taken, the next ones stand out among the paddies.
		const near = placed.length / 2 < 4 && attempt < 40
		const normal = plan.shrine ? sides[0] : placed.length / 2 < 3 ? sides[randomInt( 0, 1 )] : pickInArray( sides )
		const gap = plan.shrine ? 5.5 : near ? random( 3, 8 ) : random( 22, 50 )
		const distance = FIELD_HALF + gap + front * M
		const along = plan.shrine
			? distance * ( -normal[1] * facing[0] + normal[0] * facing[1] ) / toward( normal )
			: near ? random( -FIELD_HALF - 8, FIELD_HALF + 8 ) : random( -70, 70 )
		const yaw = Math.atan2( normal[0], -normal[1] ) + ( plan.shrine ? 0 : random( -0.06, 0.06 ) )
		const x = normal[0] * distance - normal[1] * along
		const z = normal[1] * distance + normal[0] * along
		const site = new Site( village, x, z, yaw, PLOT_HEIGHT * M )

		// The shore swells past the capsule by up to a third.
		const reachX = ( land.half + land.radius ) * 1.32
		const reachZ = land.radius * 1.32
		const corners = [[-reachX, -reachZ], [reachX, -reachZ], [reachX, reachZ], [-reachX, reachZ]].map( ( [px, pz] ) => site.at( land.cx + px, 0, land.cz + pz ) )
		const box = {
			minX: Math.min( ...corners.map( c => c[0] ) ) - 1.2, maxX: Math.max( ...corners.map( c => c[0] ) ) + 1.2,
			minZ: Math.min( ...corners.map( c => c[2] ) ) - 1.2, maxZ: Math.max( ...corners.map( c => c[2] ) ) + 1.2,
		}
		// Its gate needs clear ground too, a few steps out in front.
		const path = site.at( 0, 0, front + 6 )
		const lane = { minX: Math.min( x, path[0] ) - 2, maxX: Math.max( x, path[0] ) + 2, minZ: Math.min( z, path[2] ) - 2, maxZ: Math.max( z, path[2] ) + 2 }
		// No corner of the plot may stand in the wedge the opening camera looks in through.
		const facingCamera = [[box.minX, box.minZ], [box.maxX, box.minZ], [box.maxX, box.maxZ], [box.minX, box.maxZ]].some( ( [cornerX, cornerZ] ) => {
			const azimuth = Math.atan2( cornerZ, cornerX ) - clearAzimuth
			return Math.abs( Math.atan2( Math.sin( azimuth ), Math.cos( azimuth ) ) ) < 0.55
		} )
		const meets = ( a, b ) => a.minX < b.maxX && a.maxX > b.minX && a.minZ < b.maxZ && a.maxZ > b.minZ
		if ( facingCamera || placed.some( other => meets( box, other ) || meets( lane, other ) ) ) continue

		placed.push( box, lane )
		const stead = buildFarmstead( plan, site )
		steads.push( stead )
		if ( plan.lit && stead.vent && random() < 0.6 ) smoke.push( stead.vent )
	}
	// A lane keeps off the mounds, with a few steps to spare.
	const onMound = ( [x, z], spare = LANE_KEEPS_OFF ) => steads.some( ( { site, shore } ) => shore.holds( ...site.local( x, z ), -spare ) )
	const { lands, claims: land } = planLands( village, steads, clearAzimuth, onMound )
	const lanes = layLanes( village, canals, steads, lands.filter( island => island.island ), onMound )
	dressLands( lands, steads, lanes.lanes )
	return { smoke, claims: [...steads.flatMap( stead => stead.claims ), ...land, ...lanes.claims] }
}

/**
 * Hearth smoke: three ribbons from each chimney, every one a line that starts straight up.
 * `.positionFn()` carries them downwind and winds them around each other as they rise.
 * `.opacityFn()` paints them with the brush of the village, `paint`: its long strokes run up
 * the ribbon and scroll through it, fast where the smoke leaves the roof and slower as it
 * climbs, in puffs that thicken and thin, so it is seen to pour out of the house. The
 * ribbon itself never shows its edge. `.colorFn()` warms its foot with the fire, and
 * cools it to a soft grey above.
 */
function createSmoke( paint ) {
	const downwind = vec2( WIND_DIRECTION )
	const across = vec2( -WIND_DIRECTION.y, WIND_DIRECTION.x )
	// A ribbon leaves the chimney a hand apart from the next: that is all that tells them apart.
	const ribbon = varying( positionGeometry.x.add( positionGeometry.z ).mul( 9.7 ) )
	const smoke = new MeshLine()
		.dynamic( true )
		.color( 0xF4EADB )
		.lineWidth( 1 )
		// Tight where it leaves the roof, it spreads as it climbs.
		.widthCallback( t => 0.22 + Math.sin( Math.PI * t ** 0.55 ) ** 1.2 * ( 1.3 + t * 1.9 ) )
		.transparent( true )
		.positionFn( Fn( ( [position, progress] ) => {
			const wisp = position.x.add( position.z ).mul( 9.7 )
			const sway = sin( time.mul( 0.55 ).add( progress.mul( 5.5 ) ).add( wisp ) ).mul( progress ).mul( 1.5 )
			const weave = sin( progress.mul( 7.5 ).sub( time.mul( 0.4 ) ).add( wisp.mul( 1.7 ) ) ).mul( progress ).mul( 0.9 )
			const drift = downwind.mul( pow( progress, 1.7 ).mul( SMOKE_DRIFT ).add( weave ) ).add( across.mul( sway ) )
			return position.add( vec3( drift.x, 0, drift.y ) )
		} ) )
		.colorFn( Fn( ( [color, progress] ) => {
			const cooled = mix( color.rgb, vec3( 0.74, 0.72, 0.74 ), smoothstep( 0.15, 0.9, progress ).mul( 0.6 ) )
			return vec4( mix( vec3( 1, 0.6, 0.3 ), veil( cooled ), smoothstep( 0, 0.16, progress ) ), color.a )
		} ) )
		.opacityFn( Fn( ( [alpha, progress, side] ) => {
			// How far the smoke has come: it leaves the roof fast and slows as it climbs,
			// and what is painted on it travels with it.
			const climbed = pow( progress, 1.45 )
			const rising = time.mul( 0.19 )
			const travel = climbed.mul( 0.9 ).sub( rising )
			// Two layers of strokes, a broad one and a fine one that outruns it.
			const broad = texture( paint, vec2( side.mul( 0.13 ).add( ribbon.mul( 0.37 ) ), travel ) ).g
			const fine = texture( paint, vec2( side.mul( 0.34 ).add( ribbon.mul( 0.11 ) ), climbed.mul( 2.3 ).sub( rising.mul( 2.8 ) ) ) ).b
			// Thick where it leaves the roof, it comes apart into strokes as it climbs: less and
			// less of the paint is smoke.
			const worn = mix( 0.06, 0.5, smoothstep( 0, 0.8, progress ) )
			const streaks = smoothstep( worn, worn.add( 0.32 ), broad.mul( 0.65 ).add( fine.mul( 0.35 ) ) )
			// It comes out in puffs, each one climbing with the strokes: a puff swells the
			// column as it passes, and the smoke thins away toward both edges.
			const puff = sin( travel.mul( Math.PI * 5 ).add( ribbon ) ).mul( 0.5 ).add( 0.5 )
			const reach = puff.mul( 0.42 ).add( 0.58 )
			const body = pow( side.div( reach ).pow( 2 ).oneMinus().max( 0 ), 1.6 )
			// And it fades as it goes, to nothing at its top.
			return alpha.mul( streaks ).mul( puff.mul( 0.45 ).add( 0.55 ) ).mul( body ).mul( smoothstep( 0, 0.03, progress ) ).mul( pow( progress.oneMinus(), 1.3 ) )
		} ) )
		.autoResize()
	// A wisp of smoke is lost in the ripples.
	smoke.layers.set( VIEW_ONLY )
	return smoke
}

// Trim, recessed openings and flat ground do not read in rippled canal reflections.
const UNMIRRORED = new Set( ['blade', 'thatchEdge', 'char', 'deck', 'window', 'pane', 'door', 'noren', 'granite', 'earth'] )

// Like MeshLine, dispose() leaves the scene and frees everything it holds.
class Village extends Group {
	batches = { strokes: new Strokes(), foliage: new Strokes( { sway: true, mirrored: !isMobile } ) }
	// The ground the village takes from the rice, in world units: `{ area }` for a closed
	// outline of [x, z] points, `{ path, radius }` for the ground along a line.
	claims = []

	constructor( noiseTexture, clearAzimuth, paddies, textures, seed ) {
		super()
		this.clearAzimuth = clearAzimuth
		this.textures = textures
		this.smoke = createSmoke( textures.paint )
		// The lanes of every village follow the canals between the same paddies.
		this.canals = createCanals( paddies )
		this.looks = createVillageLooks( noiseTexture, this.textures )
		for ( const [name, look] of Object.entries( this.looks ) ) {
			this.batches[name] = new Surfaces( {
				// Turf and earth end in round caps.
				roundCaps: name === 'grass' || name === 'earth',
				// What lies flat on the ground would only shadow itself, in stripes, under so low a sun.
				castShadow: !['grass', 'earth', 'blade'].includes( name ),
				overlay: Boolean( look.shade || look.glow ),
				// Tiny trim, flat surfaces and washes of shade or lamplight are lost in the ripples.
				mirrored: !UNMIRRORED.has( name ) && !look.shade && !look.glow,
			} )
		}

		// Only the lit surfaces respond to these: the rice and the water shade themselves.
		// A village stands still, so its shadow map is drawn once per village.
		const { sun, sky } = VILLAGE_LIGHT
		this.sun = new DirectionalLight( sun.color, sun.intensity )
		this.sun.position.copy( KEY_LIGHT ).multiplyScalar( 180 )
		this.sun.castShadow = true
		const { shadow } = this.sun
		// A coarse map and a wide filter: shadows here are soft shapes, not outlines.
		shadow.mapSize.setScalar( 1024 )
		Object.assign( shadow, { bias: -0.0008, normalBias: 0.16, autoUpdate: false, filterNode: softShadow( this.textures.paint ) } )
		Object.assign( shadow.camera, { left: -SHADOW_REACH, right: SHADOW_REACH, bottom: SHADOW_RISE[0], top: SHADOW_RISE[1], near: 20, far: 380 } )
		useOpaqueShadowPass( this.sun )
		this.add( this.smoke, new HemisphereLight( sky.color, sky.ground, sky.intensity ), this.sun )
		this.grow( seed )
	}

	/**
	 * Draw another village: the one `seed` stands for, kept as `village.seed`, or a new one.
	 * The same seed draws the same village among the same paddies. The lines of the village
	 * before take its points in place: nothing is disposed, so no shader is compiled again.
	 */
	grow( seed = newSeed() ) {
		seedRandom( seed )
		this.seed = seed
		const { batches, looks, smoke } = this
		for ( const batch of Object.values( batches ) ) batch.clear()
		const { smoke: vents, claims } = placeFarmsteads( batches, this.clearAzimuth, this.canals )
		for ( const [name, batch] of Object.entries( batches ) ) batch.update( this, looks[name] )
		this.claims = claims

		smoke.visible = vents.length > 0
		// Three wisps a chimney, a hand apart around it.
		if ( vents.length ) smoke.lines( vents.flatMap( ( [x, y, z] ) => times( 3, wisp => linePoints( 32, t => [x + Math.cos( wisp * 2.1 ) * 0.14, y + t * SMOKE_RISE, z + Math.sin( wisp * 2.1 ) * 0.14] ) ) ) )
		this.sun.shadow.needsUpdate = true
	}

	/** Show or hide the village. */
	show( visible ) {
		this.visible = visible
	}

	dispose() {
		this.removeFromParent()
		for ( const child of [...this.children] ) child.dispose?.()
	}
}

/**
 * The village `seed` stands for, among `paddies` (see createPaddies() in ricefieldLand.js):
 * `village.grow( seed )` draws another one. It keeps the wedge around `clearAzimuth` open
 * for the camera, and is painted with `textures` (see createVillageTextures() in
 * ricefieldVillageTextures.js), which stay the caller's.
 */
export const createVillage = ( noiseTexture, { clearAzimuth = 0, paddies, textures, seed } ) => new Village( noiseTexture, clearAzimuth, paddies, textures, seed )
