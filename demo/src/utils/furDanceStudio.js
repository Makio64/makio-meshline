/**
 * The studio of Fur Dance: a round wall in four panels, each painted with a few big flat shapes
 * (discs, arches, rings, bands) laid out anew for every dance. Every shape is a rounded box
 * measured by its signed distance, so one shape becomes another by moving a few numbers, and the
 * wall passes from one layout and its colours to the next in one of two ways:
 * - morph: each shape springs to its new place, size and roundness, one after another, growing
 *   from nothing or shrinking to it where the layouts differ;
 * - flip: the wall turns over tile by tile, in a wave from behind the dancer.
 */
import { abs, cos, dot, float, floor, Fn, fract, fwidth, If, int, inverseSqrt, length, max, min, mix, positionWorld, select, sin, smoothstep, uniform, uniformArray, uv, vec2, vec3 } from 'three/tsl'
import { BackSide, Color, CylinderGeometry, Mesh, MeshBasicNodeMaterial, Vector2, Vector4 } from 'three/webgpu'

import { dither } from '@/utils/dither'

const PANELS = 4
const SHAPES = 3 // per panel, painted in order
const STRIDE = 1 + SHAPES * 3 // per panel: its colour, then each shape's box, form and colour
const SIZE = PANELS * STRIDE
const HIDDEN = -2 // the size of a shape that is not there: it grows from, or shrinks to, its centre
const SHADOW = vec2( 0.3, -0.4 ) // where a shape's shadow falls on what lies under it
const TILES = 8 // tiles across a panel, for the flip

/** How long each kind of transition takes, in seconds. */
const DURATIONS = { morph: 1.8, flip: 2.1 }

/** The ways the wall passes to the next layout. `cycle` takes each in turn. */
export const WALL_TRANSITIONS = [
	{ id: 'cycle', label: 'Both', title: 'Morph, then flip, in turn' },
	{ id: 'morph', label: 'Morph', title: 'The shapes spring into their new places' },
	{ id: 'flip', label: 'Flip', title: 'The wall turns over, tile by tile' },
]
const STYLES = ['morph', 'flip']

const disc = ( x, y, radius, color ) => ( { c: [x, y], b: [radius, radius], r: radius, band: 0, hollow: 0, color } )
const ring = ( x, y, radius, band, color ) => ( { ...disc( x, y, radius, color ), band, hollow: 1 } )
const box = ( x, y, halfWidth, halfHeight, round, color ) => ( { c: [x, y], b: [halfWidth, halfHeight], r: round, band: 0, hollow: 0, color } )

/**
 * What a panel can show, `w` wide, with the colours of the palette's slots. The camera sees
 * about one panel at a time, from the floor up to 10 or so; the first shape is the big one,
 * the last the small accent, and a morph turns each into the one in the same place next.
 */
const MOTIFS = {
	// The first studio: a quarter disc rising from the panel's edge…
	quarter: w => ( { wall: 'wallA', shapes: [disc( 0, 0, w * 0.78, 'arcA' )] } ),
	// …and a half disc standing on the floor.
	dome: w => ( { wall: 'wallB', shapes: [disc( w * 0.5, -2, w * 0.36, 'arcB' )] } ),
	// Two walls side by side, a sun on their seam.
	split: w => ( { wall: 'wallA', shapes: [box( w * 0.8, 20, w * 0.3, 20, 0, 'wallB' ), disc( w * 0.5, 6.2, 4.4, 'arcA' )] } ),
	// Nested arches, like doorways.
	arch: w => ( { wall: 'wallB', shapes: [box( w * 0.5, 0, 6.6, 9.4, 6.6, 'arcA' ), box( w * 0.5, 0, 3.8, 6.4, 3.8, 'wallA' ), disc( w * 0.5, 12, 1.3, 'arcB' )] } ),
	// A big ring around the dancer, a small disc beside it.
	ring: w => ( { wall: 'wallA', shapes: [ring( w * 0.46, 3.2, 8.8, 1.5, 'arcB' ), disc( w * 0.76, 8.4, 2.4, 'arcA' )] } ),
	// A crescent: a disc bitten by a disc of the wall's colour.
	moon: w => ( { wall: 'wallB', shapes: [disc( w * 0.56, 5.6, 7.4, 'arcA' ), disc( w * 0.56 + 3.2, 7.6, 6.6, 'wallB' ), disc( w * 0.22, 2.6, 1.7, 'arcB' )] } ),
	// A sun rising behind a low band of ground.
	horizon: w => ( { wall: 'wallA', shapes: [disc( w * 0.5, 3.4, 7, 'arcA' ), box( w * 0.5, -9.4, w * 0.62, 12.6, 0, 'wallB' ), disc( w * 0.8, 8.6, 1.5, 'arcB' )] } ),
	// Two quarter discs, one from each corner.
	corners: w => ( { wall: 'wallA', shapes: [disc( 0, 0, w * 0.46, 'arcA' ), disc( w, 0, w * 0.32, 'arcB' )] } ),
	// Three round-topped pillars rising from the floor.
	pillars: w => ( { wall: 'wallB', shapes: [box( w * 0.5, 0, 2.6, 8.6, 2.6, 'arcA' ), box( w * 0.32, 0, 2.6, 5.8, 2.6, 'arcB' ), box( w * 0.68, 0, 2.6, 4.2, 2.6, 'floor' )] } ),
	// The arcs' colour cut by two big discs from the top corners, leaving a pointed arch between.
	coves: w => ( { wall: 'arcA', shapes: [disc( w * -0.04, 16.5, w * 0.5, 'wallA' ), disc( w * 1.04, 16.5, w * 0.5, 'wallB' )] } ),
}

/** A layout per dance: the motif of the even panels, then the odd ones. */
const LAYOUTS = {
	'house': ['quarter', 'dome'],
	'waack': ['split', 'moon'],
	'lock': ['coves', 'arch'],
	'krump': ['corners', 'ring'],
	'la-hiphop': ['pillars', 'horizon'],
	'pop': ['ring', 'coves'],
	'hiphop': ['moon', 'pillars'],
	'jazz': ['arch', 'split'],
	'ballet-jazz': ['horizon', 'corners'],
}
const LAYOUT_IDS = Object.keys( LAYOUTS )

const hide = shape => ( { ...shape, b: [HIDDEN, HIDDEN], r: HIDDEN, hidden: true } )

// 1 - 1/e^5 of a spring that overshoots by about 14%, then settles.
const spring = x => x >= 1 ? 1 : 1 - Math.exp( -5 * x ) * Math.cos( 8 * x )
const easeOut = x => 1 - ( 1 - x ) ** 3
const lerp = ( a, b, k ) => a + ( b - a ) * k
// How far along a part of a morph is at `t`, when it starts at `from`.
const stepOf = ( t, from ) => Math.min( Math.max( ( t - from ) / 0.58, 0 ), 1 )

/**
 * Writes a shape at `o` as the shader reads it: its box, then its corner radius, no wider than
 * the box, and how deep it is filled from its edge (all of it, unless it is hollow), worked
 * out here once and not at every pixel. The band and how hollow it is follow, for snapshot().
 */
const pack = ( data, o, cx, cy, bx, by, r, band, hollow, color ) => {
	const inner = Math.min( bx, by )
	data[o].set( cx, cy, bx, by )
	data[o + 1].set( Math.min( r, inner ), lerp( Math.max( inner, 0 ) * 2 + 1, band, Math.min( Math.max( hollow, 0 ), 1 ) ), band, hollow )
	data[o + 2].set( color.r, color.g, color.b, 1 )
}
const mixed = new Color() // scratch

export class StudioWall {
	style = 'cycle'
	turn = 0 // which style `cycle` takes next
	layoutId = LAYOUT_IDS[0]
	transition = null
	pending = null // what to show once the flip under way is over
	data = Array.from( { length: SIZE * 2 }, () => new Vector4() ) // the wall shown, then the one coming
	uniforms = { progress: uniform( 0 ), flip: uniform( 0 ), origin: uniform( new Vector2() ) }

	/** A wall of `radius`, painted in `palette` with the layout of `id`, lit by `look`. */
	constructor( look, radius, id, palette ) {
		this.width = ( Math.PI * 2 * radius ) / PANELS
		this.radius = radius
		this.layoutId = LAYOUTS[id] ? id : LAYOUT_IDS[0]
		this.shown = this.compose( this.layoutId, palette )
		this.write( this.shown, 0 )
		this.mesh = new Mesh( new CylinderGeometry( radius, radius, 40, 160, 1, true ), this.createMaterial( look ) )
		this.mesh.position.y = 20
	}

	/**
	 * Passes to the layout of `id` in `palette`'s colours. A morph under way turns to it from
	 * where it is; a flip runs to its end first.
	 */
	show( id, palette ) {
		const layoutId = LAYOUTS[id] ? id : this.layoutId
		const { transition } = this
		let target = this.compose( layoutId, palette )
		if ( layoutId === this.layoutId && sameColors( target, transition?.to ?? this.shown ) ) {
			this.pending = null
			return
		}
		if ( transition?.style === 'flip' ) {
			this.pending = { layoutId, palette }
			return
		}
		if ( transition ) {
			// What the new layout lacks shrinks from where it is now.
			this.shown = this.snapshot()
			target = this.compose( layoutId, palette )
		}
		this.layoutId = layoutId
		this.start( target )
	}

	/** The next layout, in the same colours. */
	next( palette ) {
		const at = this.pending?.layoutId ?? this.layoutId
		this.show( LAYOUT_IDS[( LAYOUT_IDS.indexOf( at ) + 1 ) % LAYOUT_IDS.length], palette )
	}

	/** Moves the transition on, `delta` seconds; a flip starts from where `focus` is seen from `eye`. */
	update( delta, eye, focus ) {
		this.lastEye = eye
		this.lastFocus = focus
		const { transition, uniforms } = this
		if ( !transition ) return
		transition.time += delta
		const t = Math.min( transition.time / DURATIONS[transition.style], 1 )
		uniforms.progress.value = t
		if ( transition.style === 'morph' ) this.morph( transition, t )
		if ( t < 1 ) return
		this.shown = transition.to
		this.write( this.shown, 0 )
		uniforms.flip.value = 0
		this.transition = null
		const { pending } = this
		this.pending = null
		if ( pending ) this.show( pending.layoutId, pending.palette )
	}

	start( to ) {
		const style = this.style === 'cycle' ? STYLES[this.turn++ % STYLES.length] : this.style
		const from = this.shown
		// A shape that comes from nothing grows where it will be.
		for ( let panel = 0; panel < PANELS; panel++ ) {
			for ( let k = 0; k < SHAPES; k++ ) {
				if ( from[panel].shapes[k].hidden && !to[panel].shapes[k].hidden ) from[panel].shapes[k] = hide( to[panel].shapes[k] )
			}
		}
		this.transition = { style, from, to, time: 0 }
		const { uniforms } = this
		uniforms.progress.value = 0
		uniforms.flip.value = style === 'flip' ? 1 : 0
		this.origin( uniforms.origin.value )
		if ( style === 'flip' ) this.write( to, SIZE )
	}

	// Each panel's colour, then its shapes, each in turn and a panel after the other.
	morph( { from, to }, t ) {
		const { data } = this
		for ( let panel = 0; panel < PANELS; panel++ ) {
			const at = panel * STRIDE
			const late = panel * 0.04
			const tint = easeOut( stepOf( t, late ) )
			const a = from[panel].wall, b = to[panel].wall
			data[at].set( lerp( a.r, b.r, tint ), lerp( a.g, b.g, tint ), lerp( a.b, b.b, tint ), 1 )
			for ( let k = 0; k < SHAPES; k++ ) {
				const x = stepOf( t, late + 0.1 + k * 0.09 )
				const g = spring( x ), e = easeOut( x )
				const p = from[panel].shapes[k], q = to[panel].shapes[k]
				pack( data, at + 1 + k * 3, lerp( p.c[0], q.c[0], g ), lerp( p.c[1], q.c[1], g ), lerp( p.b[0], q.b[0], g ), lerp( p.b[1], q.b[1], g ), lerp( p.r, q.r, g ), lerp( p.band, q.band, e ), lerp( p.hollow, q.hollow, e ), mixed.lerpColors( p.color, q.color, e ) )
			}
		}
	}

	/** The layout of `id`, in `palette`'s colours; a shape it lacks is hidden where the wall shows one now. */
	compose( id, palette ) {
		const [even, odd] = LAYOUTS[id]
		return Array.from( { length: PANELS }, ( _, panel ) => {
			const motif = MOTIFS[panel % 2 ? odd : even]( this.width )
			return {
				wall: palette[motif.wall].clone(),
				shapes: Array.from( { length: SHAPES }, ( __, k ) => {
					const shape = motif.shapes[k]
					if ( shape ) return { ...shape, color: palette[shape.color].clone() }
					const now = this.shown?.[panel].shapes[k]
					return hide( now ?? { ...disc( this.width * 0.5, 4, 1 ), color: palette.wallA.clone() } )
				} ),
			}
		} )
	}

	// The wall as it is drawn now, part way through a morph.
	snapshot() {
		const { data } = this
		return Array.from( { length: PANELS }, ( _, panel ) => {
			const at = panel * STRIDE
			return {
				wall: new Color( data[at].x, data[at].y, data[at].z ),
				shapes: Array.from( { length: SHAPES }, ( __, k ) => {
					const [shape, form, color] = data.slice( at + 1 + k * 3, at + 4 + k * 3 )
					return { c: [shape.x, shape.y], b: [shape.z, shape.w], r: form.x, band: form.z, hollow: form.w, color: new Color( color.x, color.y, color.z ), hidden: Math.min( shape.z, shape.w ) <= 0 }
				} ),
			}
		} )
	}

	write( wall, offset ) {
		const { data } = this
		wall.forEach( ( { wall: color, shapes }, panel ) => {
			const at = offset + panel * STRIDE
			data[at].set( color.r, color.g, color.b, 1 )
			shapes.forEach( ( shape, k ) => pack( data, at + 1 + k * 3, shape.c[0], shape.c[1], shape.b[0], shape.b[1], shape.r, shape.band, shape.hollow, shape.color ) )
		} )
	}

	// Where on the wall the flip starts: behind the dancer, as the camera sees it.
	origin( target ) {
		const { lastEye: eye, lastFocus: focus, radius, width } = this
		let x = 0, y = 3, z = -radius
		if ( eye && focus ) {
			const dx = focus.x - eye.x, dy = focus.y - eye.y, dz = focus.z - eye.z
			const a = dx * dx + dz * dz
			if ( a > 1e-6 ) {
				const b = 2 * ( eye.x * dx + eye.z * dz )
				const c = eye.x * eye.x + eye.z * eye.z - radius * radius
				const s = ( -b + Math.sqrt( Math.max( b * b - 4 * a * c, 0 ) ) ) / ( 2 * a )
				x = eye.x + dx * s
				y = eye.y + dy * s
				z = eye.z + dz * s
			}
		}
		const around = ( Math.atan2( z, x ) / ( Math.PI * 2 ) + 0.5 ) * PANELS + 0.25
		target.set( around * width, Math.min( Math.max( y, 0.5 ), 12 ) )
	}

	createMaterial( look ) {
		const { width } = this
		const circumference = width * PANELS
		const tile = width / TILES
		const data = uniformArray( this.data, 'vec4' )
		const { progress, flip, origin } = this.uniforms
		const material = new MeshBasicNodeMaterial( { side: BackSide } )
		const kx = look.key.value.x
		const kz = look.key.value.z
		const keyLen = Math.sqrt( kx * kx + kz * kz ) || 1
		const keyDir = vec2( kx / keyLen, kz / keyLen )

		// The signed distance to a rounded box, or to the band inside its edge when it is hollow.
		const distanceTo = ( q, shape, form ) => {
			const corner = abs( q.sub( shape.xy ) ).sub( shape.zw ).add( form.x )
			const distance = length( max( corner, vec2( 0 ) ) ).add( min( max( corner.x, corner.y ), 0 ) ).sub( form.x )
			return max( distance, distance.negate().sub( form.y ) )
		}
		// A panel's colour, its shapes painted over it in order, each shading what lies under it.
		// An edge is no softer than `pixel`, the size of a pixel there: across a seam, where `q`
		// jumps, the distance's own derivatives would blur a column of them.
		const paint = ( q, base, pixel ) => {
			let color = data.element( base ).xyz
			for ( let k = 0; k < SHAPES; k++ ) {
				const shape = data.element( base.add( 1 + k * 3 ) )
				const form = data.element( base.add( 2 + k * 3 ) )
				const distance = distanceTo( q, shape, form ).toVar()
				const soft = fwidth( distance ).min( pixel ).max( 0.001 )
				const fill = smoothstep( soft, soft.negate(), distance )
				const shade = smoothstep( 1.1, -0.25, distanceTo( q.sub( SHADOW ), shape, form ) ).mul( fill.oneMinus() ).mul( 0.14 )
				color = mix( color.mul( shade.oneMinus() ), data.element( base.add( 3 + k * 3 ) ).xyz, fill )
			}
			return color
		}
		// From the flip's origin to a point of the wall, the shorter way around.
		const fromOrigin = ( x, y ) => {
			const dx = x.sub( origin.x ).toVar()
			return vec2( dx.sub( floor( dx.div( circumference ).add( 0.5 ) ).mul( circumference ) ), y.sub( origin.y ) )
		}

		material.colorNode = Fn( () => {
			const height = positionWorld.y
			// Around the wall in panels, from the cylinder's own u: no arctangent, and no seam in it.
			const around = float( 3.25 ).sub( uv().x.mul( PANELS ) ).toVar()
			const panel = floor( around.sub( floor( around.div( PANELS ) ).mul( PANELS ) ) ).toVar()
			const p = vec2( fract( around ).mul( width ), height ).toVar()
			const pixel = fwidth( vec2( around.mul( width ), height ) ).toVar()
			const shownAt = int( panel ).mul( STRIDE ).toVar()
			const painted = vec3( 0 ).toVar()

			// At rest and in a morph the wall is one layout; only a flip reads the one coming.
			If( flip.greaterThan( 0.5 ), () => {
				// Each tile turns about its upright axis, later the farther it is from the origin.
				const cell = floor( p.div( tile ) ).toVar()
				const centre = cell.add( 0.5 ).mul( tile ).toVar()
				const far = length( fromOrigin( panel.mul( width ).add( centre.x ), centre.y ) )
				const seed = fract( sin( dot( cell.add( panel.mul( 17 ) ), vec2( 12.9898, 78.233 ) ) ).mul( 43758.5453 ) )
				const begin = far.div( 34 ).min( 1 ).mul( 0.62 ).add( seed.mul( 0.08 ) ).toVar()
				const turn = smoothstep( begin, begin.add( 0.3 ), progress ).toVar()
				const angle = turn.mul( Math.PI ).toVar()
				const facing = cos( angle ).toVar()
				const breadth = abs( facing ).max( 0.002 ).toVar()
				const local = p.sub( centre ).toVar()
				// Where on the card this is, -1 to 1, and its far edge looks shorter as it turns.
				const along = local.x.mul( facing ).div( facing.mul( facing ).max( 4e-6 ) ).div( tile * 0.5 ).clamp( -1, 1 )
				const tall = float( 1 ).sub( sin( angle ).mul( along.oneMinus() ).mul( 0.1 ) ).toVar()
				const card = vec2( local.x.div( breadth ), local.y.div( tall ) ).add( centre )
				// Flat, the cards close up, with no seam between them.
				const closed = sin( angle ).oneMinus().mul( 0.1 )
				const edgeX = breadth.mul( tile * 0.5 ).sub( abs( local.x ) ).add( closed )
				const edgeY = tall.mul( tile * 0.5 ).sub( abs( local.y ) ).add( closed )
				const onCard = smoothstep( 0, fwidth( edgeX ).max( 0.001 ), edgeX ).mul( smoothstep( 0, fwidth( edgeY ).max( 0.001 ), edgeY ) )
				// The card shows the wall coming once it has turned past its edge.
				const comingAt = shownAt.add( SIZE )
				const face = paint( card, select( turn.greaterThan( 0.5 ), comingAt, shownAt ), pixel.x.div( breadth ).add( pixel.y.div( tall ) ) )
				const behind = mix( data.element( shownAt ).xyz, data.element( comingAt ).xyz, turn ).mul( 0.42 )
				painted.assign( mix( behind, face.mul( mix( 0.7, 1, breadth ) ), onCard ) )
			} ).Else( () => {
				painted.assign( paint( p, shownAt, pixel.x.add( pixel.y ) ) )
			} )

			// Lit a little brighter higher up and on the music's hits, shaded where it meets the floor.
			const toWall = positionWorld.xz.sub( look.center )
			const wallDir = toWall.mul( inverseSqrt( max( dot( toWall, toWall ), 1e-6 ) ) ).toVar()
			const awayFromKey = dot( wallDir, keyDir.negate() ).toVar()
			const sunSide = awayFromKey.mul( 0.5 ).add( 0.5 )
			const spot = smoothstep( 18, 2, height ).mul( float( 0.92 ).add( sunSide.mul( 0.14 ) ).add( look.loud.mul( 0.1 ) ).add( look.pulse.mul( 0.07 ) ).add( look.hard.mul( 0.14 ) ) )
			const behindDancer = smoothstep( 0.55, 0.96, awayFromKey )
			const penumbra = behindDancer.mul( smoothstep( 6.8, 1.2, height ) ).mul( smoothstep( 0, 0.8, height ) ).mul( 0.14 )
			const shaded = mix( painted, painted.mul( look.dark.mul( 0.65 ).add( 0.45 ) ), penumbra )
			const spill = look.middle.mul( smoothstep( 3.6, 0.1, height ).mul( 0.07 ).mul( float( 1 ).add( look.loud.mul( 0.8 ) ).add( look.pulse.mul( 0.5 ) ).add( look.hard.mul( 1.2 ) ) ) )
			const light = mix( 0.82, 1.04, smoothstep( 0, 3.5, height ) ).mul( mix( 1, 1.06, smoothstep( 4, 16, height ) ) ).mul( mix( 0.9, 1.06, spot ) )
			const seam = smoothstep( 0.03, 0.06, height ).mul( 0.85 ).add( 0.15 )
			return dither( shaded.mul( light ).add( spill ).mul( seam ) )
		} )()
		return material
	}
}

const sameColors = ( a, b ) => a.every( ( panel, i ) => panel.wall.equals( b[i].wall ) && panel.shapes.every( ( shape, k ) => shape.color.equals( b[i].shapes[k].color ) ) )
