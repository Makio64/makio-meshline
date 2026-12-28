/**
 * Groom — a mascot wearing 36,000 strands of fur, simulated in WebGPU compute shaders.
 * Stroke the fur to style it, click the mascot to shake it out, click the floor to call it:
 * it trots over on four tiny legs, or rolls when the way is long. The arrows walk it too.
 * Demonstrates: MeshLineCompute with homes() (the rest pose of every strand), pinRoots(),
 * forceFn() (spring, breeze, comb and the body's own motion), restyling by calling homes()
 * again, and fur shading in widthFn() / colorFn() / fragmentColorFn().
 * The mascot is in utils/groomCreature.js, its shape and hairstyles in utils/groomBody.js,
 * its coats in utils/groomCoats.js, the comb in utils/groomPointer.js.
 */
import { MeshLineCompute } from 'makio-meshline'
import { cross, dot, float, Fn, If, instanceIndex, inverseSqrt, length, max, min, mix, select, sin, smoothstep, storage, uint, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { Color, Quaternion, StorageBufferAttribute, Vector3, Vector4 } from 'three/webgpu'
import { markRaw, reactive } from 'vue'

import MeshlineCompute from '@/components/MeshlineCompute.vue'
import { stage } from '@/makio/core/stage'
import stage3d from '@/makio/three/stage3d'
import { isMobile, reducedMotion } from '@/makio/utils/detect'
import { onClick } from '@/makio/utils/input/mouse'
import { menuOpen } from '@/store'
import { onShortcut } from '@/utils/demoControls'
import { WebGPURequiredError } from '@/utils/demoFailure'
import { createDemoHint } from '@/utils/demoHint'
import { dither } from '@/utils/dither'
import { BODY_CENTER, BODY_RADII, EARS, EYE_FRAMES, EYE_RADIUS, EYE_SHAPE, plantFur, styleFur, STYLES } from '@/utils/groomBody'
import { COATS, paintFur } from '@/utils/groomCoats'
import { createCreature, NOSES, RUN_SPEED, underLid } from '@/utils/groomCreature'
import { coarsePointer, CombPointer } from '@/utils/groomPointer'

const POINTS = 10 // per strand
const LIGHT = new Vector3( -0.45, 0.8, 0.55 ).normalize()
// How far over the floor a hair lies on it: above the floor's own discs.
const FLOOR_GAP = 0.012
// The chase camera swings this fast round behind a run, in radians a second per unit of speed,
// rises this much, and looks this many seconds of the run ahead.
const CHASE_SWING = 0.45
const CHASE_LIFT = 0.2
const LOOK_AHEAD = 0.3
// What a coat colours besides the fur: the bare parts, the light, the page.
const COAT_COLORS = ['paws', 'earInner', 'iris', 'blush', 'shade', 'rim', 'sky', 'skyEdge', 'floor']

// The keys that walk the mascot, by where they sit on the keyboard: across, and ahead.
const MOVES = { ArrowUp: [0, 1], KeyW: [0, 1], ArrowDown: [0, -1], KeyS: [0, -1], ArrowLeft: [-1, 0], KeyA: [-1, 0], ArrowRight: [1, 0], KeyD: [1, 0] }

const hex = value => `#${value.toString( 16 ).padStart( 6, '0' )}`
const labelled = list => Object.entries( list ).map( ( [id, { label }] ) => ( { id, label } ) )
const _unturn = new Quaternion()
const _spot = new Vector3()

const backdrop = look => Fn( () => vec4( dither( mix( look.sky, look.skyEdge, smoothstep( 0.05, 0.8, length( uv().sub( vec2( 0.5, 0.52 ) ) ) ) ) ), 1 ) )()

/**
 * Where the root of a hair of the lids sits on its eye, in eye radii across and up it: the
 * same place as on the eye's own shader.
 */
const lidSpot = root => {
	const frame = key => select( root.x.greaterThan( 0 ), vec3( ...EYE_FRAMES[1][key] ), vec3( ...EYE_FRAMES[0][key] ) )
	const local = root.sub( frame( 'center' ) )
	return vec2( dot( local, frame( 'x' ) ).div( EYE_RADIUS * EYE_SHAPE[0] ), dot( local, frame( 'y' ) ).div( EYE_RADIUS * EYE_SHAPE[1] ) )
}

// Thick at the foot, a point at the tip. A hair of the lids grows in only once its lid has
// closed over the eye, and leaves the edge of the lid clean.
const furWidth = ( look, fur ) => ( width, progress ) => {
	const strand = instanceIndex.toUint()
	const lid = float( 1 ).toVar()
	If( strand.greaterThanEqual( uint( fur.planted.lidStart ) ), () => {
		const root = fur.points().element( strand.mul( uint( POINTS ) ) )
		lid.assign( smoothstep( 0.04, 0.18, underLid( look, lidSpot( root ) ) ) )
	} )
	return width.mul( progress.oneMinus().pow( 0.8 ) ).mul( lid )
}

// Across its width a strand is round, and made of a few finer hairs.
const furGrain = ( color, lineUv, progress, side ) => vec4( color.rgb.mul( side.mul( side ).mul( -0.34 ).add( side.mul( 13 ).cos().mul( 0.07 ) ).add( 1.11 ) ), color.a )

/**
 * What moves a point of a strand, in the mascot's own space. MeshLineCompute keeps each
 * strand's length and plants its root; this decides everything else.
 */
const furForce = ( sim, fur ) => Fn( ( [, position, , home, progress, seed] ) => {
	const strand = instanceIndex.toUint().div( uint( POINTS ) )
	const lean = fur.leansRead.element( strand ).xyz
	// The tip of a hair is free, its foot hardly moves.
	const free = progress.mul( progress.mul( 0.8 ).add( 0.2 ) )

	// A spring to the rest pose, bent the way the comb last left this hair.
	const rest = home.add( lean.mul( progress.mul( progress ) ) )
	const spring = rest.sub( position ).mul( mix( 420, 110, progress ) )

	// A breeze in gusts that cross the body, and a flutter of each hair's own.
	const breeze = vec3( 0 ).toVar()
	If( sim.breeze.greaterThan( 0 ), () => {
		const gust = sin( position.x.mul( 1.9 ).add( position.y.mul( 0.8 ) ).sub( sim.time.mul( 1.6 ) ) ).mul( 0.5 ).add( 0.5 )
		const flutter = sin( sim.time.mul( 6.1 ).add( seed.x.mul( 60 ) ) ).mul( 0.4 ).add( gust )
		breeze.assign( vec3( 1, 0.15, 0.35 ).mul( gust.mul( flutter ).mul( sim.breeze ).mul( 9 ) ) )
	} )

	// The comb drags the hairs it touches along with it, and parts them.
	const comb = vec3( 0 ).toVar()
	If( sim.combPower.greaterThan( 0 ), () => {
		const reach = position.sub( sim.comb )
		const gap = length( reach )
		const touch = smoothstep( sim.combRadius, sim.combRadius.mul( 0.3 ), gap ).mul( sim.combPower )
		comb.assign( sim.combVelocity.mul( touch.mul( 55 ) ).add( reach.div( gap.max( 0.001 ) ).mul( touch.mul( 14 ) ) ) )
	} )

	// The body turns, hops, trots and rolls under its fur: the air holds each hair back by
	// how fast its patch of skin moves, and a fast turn flings the hairs out.
	const arm = position.sub( vec3( ...BODY_CENTER ) )
	const swept = cross( sim.spin, arm ).mul( 6 ).add( sim.drift.mul( 9 ) )
	const flung = arm.mul( dot( sim.spin, sim.spin ) ).sub( sim.spin.mul( dot( sim.spin, arm ) ) ).mul( 0.35 )

	// A hair pushed into the body comes back out.
	const inBody = arm.div( vec3( ...BODY_RADII ).mul( 1.03 ) )
	const inBodyLenSq = dot( inBody, inBody ).toVar()
	const bodyPush = vec3( 0 ).toVar()
	If( inBodyLenSq.lessThan( 1 ), () => {
		const invLen = inverseSqrt( inBodyLenSq.max( 1e-8 ) ).toVar()
		const sunk = float( 1 ).sub( inBodyLenSq.mul( invLen ) )
		bodyPush.assign( inBody.mul( invLen.mul( sunk.mul( 1400 ) ) ) )
	} )

	return spring.add( breeze.add( comb ).add( flung ).sub( swept ).mul( free ) ).add( bodyPush )
} )

/**
 * The floor, seen from the body: `floor.xyz · position + floor.w` is how high a point is over
 * it. A hair that goes into it, rolling over or standing on its spikes, lies on it instead.
 */
const furFloor = sim => Fn( ( [position] ) => {
	const height = dot( sim.floor.xyz, position ).add( sim.floor.w )
	return position.sub( sim.floor.xyz.mul( height.min( 0 ).div( dot( sim.floor.xyz, sim.floor.xyz ) ) ) )
} )

/**
 * Remembers the comb: one compute pass over the strands that leans each hair the way the
 * comb slid over it. `furForce` springs the hair to that leaning pose from then on.
 */
const combMemory = ( sim, fur ) => Fn( () => {
	const lean = fur.leans.element( instanceIndex )
	const hair = fur.hairs.element( instanceIndex )
	const nearTip = fur.points().element( instanceIndex.toUint().mul( uint( POINTS ) ).add( uint( POINTS - 2 ) ) )
	const touch = smoothstep( sim.combRadius, sim.combRadius.mul( 0.3 ), length( nearTip.sub( sim.comb ) ) ).mul( sim.combPower )
	// Only the comb's slide along the skin styles a hair.
	const slide = sim.combVelocity.sub( hair.xyz.mul( dot( sim.combVelocity, hair.xyz ) ) )
	const styled = lean.xyz.add( slide.mul( touch.mul( sim.delta ).mul( 1.6 ) ) ).toVar()
	const most = hair.w.mul( 0.85 )
	lean.assign( vec4( styled.mul( most.div( length( styled ).max( 0.00001 ) ).min( 1 ) ).mul( sim.relax ), 0 ) )
} )().compute( fur.count )

/**
 * Fur lit per point of each strand. Its colour is the coat's, painted hair by hair. On it:
 * two soft tones from the body's own normal, dark roots, pale tips, a rim against the
 * light, and a sheen that follows the way the hair lies, so a stroke of the comb shows.
 */
const computePointColor = ( look, fur, strand, index, progress ) => {
	const hair = fur.hairs.element( strand )
	const mark = fur.marks.element( strand )
	const first = strand.mul( uint( POINTS ) )
	const points = fur.points()
	const here = points.element( first.add( index ) )
	const ahead = points.element( first.add( min( index.add( uint( 1 ) ), uint( POINTS - 1 ) ) ) )
	const behind = points.element( first.add( max( index, uint( 1 ) ).sub( uint( 1 ) ) ) )
	const tangent = ahead.sub( behind ).normalize().toVar()
	const normal = hair.xyz
	const view = look.eye.sub( here ).normalize().toVar()

	const tone = smoothstep( 0.22, 0.88, dot( normal, look.lightLocal ).mul( 0.5 ).add( 0.5 ) )
	const along = dot( tangent, look.lightLocal )
	const velvet = along.mul( along ).oneMinus().max( 0 ).sqrt()
	const glance = dot( tangent, look.lightLocal.add( view ).normalize() )
	const sheen = glance.mul( glance ).oneMinus().max( 0 ).pow( 18 ).mul( tone )
	const depth = smoothstep( 0, 0.8, progress ).toVar()

	// The coat, and the pink of the cheeks.
	const flushed = mix( mark.rgb, look.blush, mark.w.mul( look.blushing ).min( 1 ).mul( 0.8 ) )
	// No two hairs are quite the same shade.
	const shade = float( strand ).mul( 12.9898 ).sin().mul( 43758.5453 ).fract().sub( 0.5 ).mul( 0.14 ).add( 1 )
	const base = flushed.mul( shade ).toVar()
	const lit = mix( base.mul( look.shade ), base, tone )
	// Dark at the roots, and under the body where little light reaches.
	const shelter = mix( 0.6, 1, depth ).mul( mix( 0.8, 1, smoothstep( -0.9, 0.15, normal.y ) ) )
	const body = lit.mul( shelter ).mul( velvet.mul( 0.2 ).add( 0.84 ) )
	// Pale tips, rim and sheen belong to pale fur: black fur keeps a quarter of them, and stays black.
	const pale = smoothstep( 0, 0.3, dot( base, vec3( 0.3, 0.6, 0.1 ) ) ).mul( 0.75 ).add( 0.25 ).toVar()
	const tipped = mix( body, look.rim, depth.mul( depth ).mul( 0.26 ).mul( pale ) )
	const halo = float( 1 ).sub( dot( normal, view ).clamp( 0, 1 ) ).pow( 2.5 ).mul( depth ).mul( 0.3 ).mul( pale )
	return vec4( mix( tipped, mix( base, look.rim, 0.6 ), halo ).add( look.rim.mul( sheen.mul( 0.25 ).mul( pale ) ) ), 1 )
}

const furColor = ( _look, fur ) => Fn( ( [, progress] ) => {
	const strand = instanceIndex.toUint()
	const index = progress.mul( POINTS - 1 ).add( 0.5 ).toUint()
	return fur.colorsRead.element( strand.mul( uint( POINTS ) ).add( index ) )
} )

const furColorPass = ( look, fur ) => Fn( () => {
	const pointIdx = instanceIndex.toUint()
	const strand = pointIdx.div( uint( POINTS ) ).toConst()
	const index = pointIdx.mod( uint( POINTS ) ).toConst()
	const progress = index.toFloat().div( POINTS - 1 ).toConst()
	fur.colorsWrite.element( pointIdx ).assign( computePointColor( look, fur, strand, index, progress ) )
} )().compute( fur.count * POINTS )

export default class MeshLineComputeExample {
	uiComponent = markRaw( MeshlineCompute )
	isCompactGui = false
	params = reactive( {
		open: true,
		style: 'fluffy',
		coat: 'shiba',
		ears: COATS.shiba.ears,
		nose: COATS.shiba.nose,
		strands: isMobile ? 12000 : 36000,
		length: 1,
		breeze: 0.5,
		mood: 'Calm',
	} )
	// What the controls offer.
	styles = labelled( STYLES )
	earKinds = labelled( EARS )
	noses = labelled( NOSES )
	coats = Object.entries( COATS ).map( ( [id, { label, swatch, blush }] ) => ( { id, label, colors: swatch.map( hex ), accent: hex( blush ) } ) )
	// Colours and lights shared by the fur and the mascot under it.
	look = {
		...Object.fromEntries( COAT_COLORS.map( key => [key, uniform( new Color() )] ) ),
		blushing: uniform( 0.75 ),
		// How far the lids have closed: in a smile, and in a blink or a squeeze.
		smile: uniform( 0 ),
		closed: uniform( 0 ),
		light: uniform( LIGHT ),
		lightLocal: uniform( LIGHT.clone() ),
		eye: uniform( new Vector3( 0, 1, 6 ) ),
	}
	// What the simulation reads each step.
	sim = {
		time: uniform( 0 ),
		delta: uniform( 1 / 60 ),
		breeze: uniform( 0.5 ),
		comb: uniform( new Vector3( 0, -99, 0 ) ),
		combVelocity: uniform( new Vector3() ),
		combRadius: uniform( 0.36 ),
		combPower: uniform( 0 ),
		spin: uniform( new Vector3() ),
		drift: uniform( new Vector3() ),
		floor: uniform( new Vector4( 0, 1, 0, 0 ) ),
		relax: uniform( 1 ),
	}
	// Where the pointer is, and how hard it strokes: what the mascot reacts to.
	mood = { x: 0, y: 0, onPage: false, touch: null, stroke: 0 }
	// The walking keys held down, and the way they add up to: across the page, and into it. They
	// walk it the way the camera looked when they were pressed, so it runs straight on while the
	// camera swings round.
	keys = new Set()
	across = 0
	ahead = 0
	basis = new Vector3( 0, 0, -1 )
	// The chase camera: how far it rides into its chase, how much it has lifted the view, and the
	// mascot's run as the camera sees it.
	clock = 0
	chase = 0
	lifted = 0
	drivenAt = -Infinity
	draggedAt = -Infinity
	rolledByKey = false
	run = new Vector3()
	lastPlace = new Vector3()
	_computeNodes = []

	async init() {
		const coat = COATS[this.params.coat]
		await stage3d.initRender( { background: coat.sky, fov: 30, near: 0.1, far: 60 } )
		if ( !stage3d.isWebGPU ) {
			throw new WebGPURequiredError( 'MeshLineCompute simulates the fur in WebGPU compute shaders, and this browser is running the WebGL2 fallback.' )
		}
		this.control = stage3d.orbit( this.fitRadius(), { target: [0, 1.12, 0], phi: 1.42, minRadius: 3.2, maxRadius: 24, minPhi: 0.55, maxPhi: 1.6 } )
		stage3d.camera.layers.enable( 1 )
		stage3d.own( () => stage3d.camera.layers.disable( 1 ) )
		stage3d.scene.backgroundNode = backdrop( this.look )
		for ( const key of COAT_COLORS ) this.look[key].value.set( coat[key] )

		this.mascot = createCreature( this.look, stage3d.camera )
		this.mascot.setEars( this.params.ears )
		this.mascot.setNose( this.params.nose )
		stage3d.add( this.mascot.floor, this.mascot.root, this.mascot.hearts )
		this.pointer = new CombPointer( this.mascot.body, this.control )

		stage3d.own( () => this.fur.dispose() )
		this.createFur()

		this.syncGuiLayout()
		// The controls sit where the hint usually goes: MeshlineCompute.vue places it beside them.
		this.hint = createDemoHint( coarsePointer.matches ? 'Stroke the fur · tap it to shake · tap the floor to call it' : 'Stroke the fur · arrows to walk · space to shake', {
			accent: hex( coat.blush ),
			attributes: { 'data-beside-controls': '' },
		} )
		onShortcut( 'r', this.roll )
		stage3d.listen( onClick, this.onClick )
		// The arrows, WASD and Space belong to the mascot here. This demo takes them on their way
		// down, before the gallery hears of them: its arrows would open the next demo.
		stage3d.listen( window, 'keydown', this.onKey, true )
		stage3d.listen( window, 'keyup', this.onKey, true )
		stage3d.listen( window, 'blur', this.releaseKeys )
	}

	onKey = event => {
		const isMove = event.code in MOVES
		if ( !isMove && event.code !== 'Space' ) return
		if ( event.type === 'keyup' ) {
			if ( this.keys.delete( event.code ) ) this.steer()
			return
		}
		// Not while the menu is open, and never a key meant for a slider or the browser.
		if ( menuOpen.value || event.metaKey || event.ctrlKey || event.altKey || event.target.matches?.( 'input, textarea, select, [contenteditable="true"]' ) ) return
		event.preventDefault()
		event.stopPropagation()
		this.hint.hide()
		if ( !isMove ) {
			if ( !event.repeat ) this.shake()
		} else if ( !this.keys.has( event.code ) ) {
			this.keys.add( event.code )
			this.steer()
		}
	}

	releaseKeys = () => {
		this.keys.clear()
		this.steer()
	}

	// Adds up the keys held down, and takes the way the camera looks now as the way up goes.
	steer() {
		this.across = this.ahead = 0
		for ( const code of this.keys ) {
			this.across += MOVES[code][0]
			this.ahead += MOVES[code][1]
		}
		stage3d.camera.getWorldDirection( this.basis )
	}

	createFur() {
		this.fur?.dispose()

		const planted = plantFur( this.params.strands )
		const { count } = planted
		const buffers = {
			hairs: new StorageBufferAttribute( count, 4 ), // normal of the skin under the hair, and its length
			marks: new StorageBufferAttribute( count, 4 ), // the coat's colour there, and the blush of the cheeks
			leans: new StorageBufferAttribute( count, 4 ), // how the comb left it
			colors: new StorageBufferAttribute( count * POINTS, 4 ),
		}
		const fur = {
			count,
			planted,
			buffers,
			homes: new Float32Array( count * POINTS * 3 ),
			hairs: storage( buffers.hairs, 'vec4', count ).toReadOnly(),
			marks: storage( buffers.marks, 'vec4', count ).toReadOnly(),
			leans: storage( buffers.leans, 'vec4', count ), // written by combMemory
			leansRead: storage( buffers.leans, 'vec4', count ).toReadOnly(), // read by furForce
			colorsRead: storage( buffers.colors, 'vec4', count * POINTS ).toReadOnly(),
			colorsWrite: storage( buffers.colors, 'vec4', count * POINTS ),
			// The line's own points, once it is built.
			points: () => storage( fur.line.positionBuffer, 'vec3', count * POINTS ).toReadOnly(),
		}
		this.fur = fur
		this.comb()
		this.paint()

		// `bounds` holds the tallest mohawk, at the longest fur.
		fur.line = new MeshLineCompute( { pointsPerCurve: POINTS, bounds: 3.8, damping: 0.9, lineWidth: 0.024 } )
			.homes( fur.homes ) // one rest curve per strand, which also sets how many there are
			.pinRoots() // the foot of each hair stays on the skin
			.forceFn( furForce( this.sim, fur ) )
			.collideFn( furFloor( this.sim ) ) // the hairs bend on the floor
			.widthFn( furWidth( this.look, fur ) )
			.colorFn( furColor( this.look, fur ) )
			.fragmentColorFn( furGrain )
			.needsUV( false )
			.autoResize()
			.build()
		fur.memory = combMemory( this.sim, fur )
		fur.colorPass = furColorPass( this.look, fur )
		stage3d.renderer.compute( fur.colorPass )
		fur.dispose = () => {
			fur.line.dispose()
			fur.memory.dispose()
			fur.colorPass?.dispose()
			for ( const buffer of Object.values( buffers ) ) stage3d.release( buffer )
		}
		this.mascot.body.add( fur.line )
	}

	// The rest pose of the current hairstyle, at the current length.
	comb() {
		const { fur, params } = this
		styleFur( fur.planted, POINTS, STYLES[params.style], params.length, fur.homes, fur.buffers.hairs.array )
		fur.buffers.hairs.needsUpdate = true
	}

	// The coat, on the fur and on the mascot under it.
	paint() {
		const coat = COATS[this.params.coat]
		paintFur( this.fur.planted, coat, this.fur.buffers.marks.array )
		this.fur.buffers.marks.needsUpdate = true
		this.mascot.setCoat( coat )
	}

	// A new style keeps every root where it is: homes() moves the rest pose, and the strands spring to it.
	restyle() {
		const { fur } = this
		this.comb()
		fur.buffers.leans.array.fill( 0 )
		fur.buffers.leans.needsUpdate = true
		fur.line.homes( fur.homes )
	}

	// Other ears move the roots too: the same strands are planted again and spring to their new place.
	replant() {
		const planted = plantFur( this.params.strands )
		if ( planted.count !== this.fur.count ) return this.createFur()
		this.fur.planted = planted
		this.restyle()
		this.paint()
	}

	setStyle( style ) {
		this.params.style = style
		this.restyle()
	}

	// A coat comes with the ears and the nose that suit it. Both can be changed after.
	setCoat( id ) {
		const coat = COATS[id]
		this.params.coat = id
		for ( const key of COAT_COLORS ) this.look[key].value.set( coat[key] )
		this.hint.setAccent( hex( coat.blush ) )
		this.setNose( coat.nose )
		if ( coat.ears !== this.params.ears ) return this.setEars( coat.ears )
		this.paint()
	}

	setEars( ears ) {
		this.params.ears = ears
		this.mascot.setEars( ears )
		this.replant()
	}

	setNose( nose ) {
		this.params.nose = nose
		this.mascot.setNose( nose )
	}

	setStrands( strands, commit = false ) {
		this.params.strands = strands
		if ( commit ) this.createFur()
	}

	setLength( length, commit = false ) {
		this.params.length = length
		if ( commit ) this.restyle()
	}

	setBreeze( breeze ) {
		this.params.breeze = breeze
		this.sim.breeze.value = breeze
	}

	shake = () => {
		this.mascot.shake()
		this.hint.hide()
	}

	roll = () => {
		this.drive()
		this.mascot.roll()
		this.rolledByKey = true
		this.hint.hide()
	}

	// Tells the mascot which way the keys walk it: up is away from the camera, as it looked when
	// they were pressed, or as it looks while you turn it.
	drive() {
		if ( !this.across && !this.ahead ) return this.mascot.steer( 0, 0 )
		if ( this.control.isDown ) stage3d.camera.getWorldDirection( this.basis )
		const { x, z } = this.basis
		const scale = 1 / ( Math.sqrt( ( x * x + z * z ) * ( this.across * this.across + this.ahead * this.ahead ) ) || 1 )
		this.mascot.steer( ( x * this.ahead - z * this.across ) * scale, ( z * this.ahead + x * this.across ) * scale )
	}

	/**
	 * The camera runs after the mascot like a platformer's: driven by the keys, it swings round
	 * behind the way it runs, rises a little to show the way ahead, and looks a step ahead of it.
	 * Running at the camera, it backs away rather than spinning round. A drag of the view, or a
	 * walk to a spot you clicked, leaves the camera to you.
	 */
	chaseCamera( delta ) {
		const { control, mascot } = this
		const { place } = mascot
		this.clock += delta
		const smooth = 1 - Math.exp( -10 * delta )
		this.run.x += ( ( place.x - this.lastPlace.x ) / delta - this.run.x ) * smooth
		this.run.z += ( ( place.z - this.lastPlace.z ) / delta - this.run.z ) * smooth
		this.lastPlace.copy( place )
		const speed = Math.sqrt( this.run.x * this.run.x + this.run.z * this.run.z )

		if ( mascot.gait !== 'roll' ) this.rolledByKey = false
		if ( this.keys.size || this.rolledByKey ) this.drivenAt = this.clock
		if ( control.isDown && !this.pointer.isTouching ) this.draggedAt = this.clock
		const chasing = this.clock - this.drivenAt < 0.5 && this.clock - this.draggedAt > 1.5 && speed > 0.3
		this.chase += ( ( chasing ? 1 : 0 ) - this.chase ) * ( 1 - Math.exp( -( chasing ? 3 : 1.2 ) * delta ) )

		if ( chasing && !reducedMotion.matches ) {
			// The camera sits at `theta` round its target: behind the run is the way it came from.
			const behind = Math.atan2( -this.run.z, -this.run.x )
			const off = Math.atan2( Math.sin( behind - control.theta ), Math.cos( behind - control.theta ) )
			const facing = 1 - Math.min( 1, Math.max( 0, ( Math.abs( off ) - 2.2 ) / 0.6 ) )
			control.theta += Math.sin( off ) * Math.min( speed, RUN_SPEED ) * CHASE_SWING * facing * delta
		}
		// It rises while it chases, by an offset that leaves where you put the view alone.
		const phi = Math.min( control.maxPhi, Math.max( control.minPhi, control.phi + this.lifted - this.chase * CHASE_LIFT ) )
		this.lifted += control.phi - phi
		control.phi = phi

		// It keeps the mascot in the middle of the page as it goes about, a step ahead of it on a run.
		const follow = 1 - Math.exp( -4 * delta )
		const aheadX = place.x + this.run.x * LOOK_AHEAD * this.chase
		const aheadZ = place.z + this.run.z * LOOK_AHEAD * this.chase
		control.target.x = control.cameraOffset.x += ( aheadX - control.cameraOffset.x ) * follow
		control.target.z = control.cameraOffset.z += ( aheadZ - control.cameraOffset.z ) * follow
	}

	// A click on the mascot shakes it out. A click on the floor calls it there.
	onClick = mouse => {
		// A click on a button or a link of the page is not for the mascot.
		if ( document.elementFromPoint( mouse.x, mouse.y )?.closest( 'a, button, input, aside' ) ) return
		if ( this.pointer.isTouching ) return this.shake()
		if ( this.pointer.floorPoint( _spot ) ) this.mascot.goTo( _spot.x, _spot.z )
		this.hint.hide()
	}

	syncGuiLayout() {
		const compact = stage.width <= 700
		if ( compact && !this.isCompactGui ) this.params.open = false
		this.isCompactGui = compact
	}

	// Far enough to hold the whole mascot, however narrow the page.
	fitRadius() {
		return Math.max( 7.2, 6.8 / ( stage.width / stage.height ) )
	}

	onResize = () => {
		this.syncGuiLayout()
		this.control.snapRadius( this.fitRadius() )
	}

	update = dt => {
		const delta = Math.max( dt * 0.001, 0.001 )
		const { sim, look, pointer, mascot, mood } = this

		this.drive()
		pointer.update( delta )
		mood.x = pointer.screen.x
		mood.y = pointer.screen.y
		mood.onPage = pointer.isOnPage
		mood.touch = pointer.isTouching ? pointer.position : null
		mood.stroke = pointer.stroke
		mascot.update( delta, mood )
		this.chaseCamera( delta )

		// The fur is lit and combed in the mascot's own space.
		look.lightLocal.value.copy( LIGHT ).applyQuaternion( _unturn.copy( mascot.motion.turn ).invert() )
		mascot.body.worldToLocal( look.eye.value.copy( stage3d.camera.position ) )

		sim.time.value += delta
		sim.delta.value = delta
		sim.comb.value.copy( pointer.position )
		sim.combVelocity.value.copy( pointer.velocity )
		sim.combPower.value = pointer.isTouching ? 1 : 0
		sim.spin.value.copy( mascot.motion.spin )
		sim.drift.value.copy( mascot.motion.drift )
		// The row of the body's world matrix that gives a point's height.
		const world = mascot.body.matrixWorld.elements
		sim.floor.value.set( world[1], world[5], world[9], world[13] - FLOOR_GAP )
		// A shake lets go of every style the comb gave.
		sim.relax.value = mascot.shaking ? 0.88 : 1

		const runMemory = sim.combPower.value > 0 || sim.relax.value < 1
		const stepNodes = this.fur.line._prepareStepNodes?.( stage3d.renderer, delta )
		if ( stepNodes ) {
			const nodes = this._computeNodes
			nodes.length = 0
			if ( runMemory ) nodes.push( this.fur.memory )
			for ( let i = 0; i < stepNodes.length; i++ ) nodes.push( stepNodes[i] )
			if ( this.fur.colorPass ) nodes.push( this.fur.colorPass )
			stage3d.renderer.compute( nodes )
		} else {
			if ( runMemory ) stage3d.renderer.compute( this.fur.memory )
			this.fur.line.step( stage3d.renderer, delta )
			if ( this.fur.colorPass ) stage3d.renderer.compute( this.fur.colorPass )
		}

		const feeling = mascot.shaking ? 'Shaking' : mascot.gait === 'roll' ? 'Rolling' : mascot.gait === 'walk' ? 'Trotting' : mascot.joy > 0.6 ? 'Happy' : pointer.stroke > 0.05 ? 'Purring' : 'Calm'
		if ( feeling !== this.params.mood ) this.params.mood = feeling
	}
}
