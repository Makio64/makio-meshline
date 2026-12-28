/**
 * The mascot under the fur: its skin, ears, tail and four tiny legs, a face that looks at
 * you and reacts, the hearts it sends up, its shadow, and its life: breathing, walking,
 * rolling, shaking itself out. The fur itself is in the demo.
 */
import { MeshLine } from 'makio-meshline'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { attribute, cameraPosition, dot, float, Fn, fwidth, length, max, mix, normalWorld, positionLocal, positionWorld, smoothstep, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { BufferAttribute, CircleGeometry, Color, ExtrudeGeometry, Group, Mesh, MeshBasicNodeMaterial, Quaternion, Shape, SphereGeometry, Vector2, Vector3 } from 'three/webgpu'

import { reducedMotion } from '@/makio/utils/detect'
import { random } from '@/makio/utils/random'
import { createMirrorFloor } from '@/utils/mirrorFloor'
import { linePoints } from '@/utils/points'

import { BODY_CENTER, EYE_RADIUS, EYE_SHAPE, FACE, innerEar, LIDS_MEET, normalAt, PARTS, setEars, surface } from './groomBody'
import { coatColor } from './groomCoats'

const TAU = Math.PI * 2
const INK = 0x2b1a2c
const PALE_INK = 0xfff3e6
const HEARTS = 9
const SHAKE_TIME = 1.25
const HOP_TIME = 0.5
/** How far from the middle of the floor the mascot may go. */
export const ROAM = 4
// Rolling off at random, it stays this near the middle.
const ROLL_REACH = 2.2
// It gets about like the hero of a platformer: quick to set off, to turn and to stop. From a
// standstill it faces a new way at once; at a run it turns a little wider, and asked to go
// back the way it came, it skids to a stop first.
export const RUN_SPEED = 2.6
const ACCELERATION = 9
const BRAKING = 12
const SKID = 11
const TURN_STILL = 28
const TURN_RUNNING = 10
// Step cycles per unit walked: many small steps.
const STEPS = TAU * 2.1
// How far the middle of the iris may slide from the middle of the eye, in eye radii.
const IRIS_REACH = 0.6
// Smiling, the upper lid comes down to this height over the middle of the eye, and the lower
// lid comes up to this much below it, in eye radii.
const SMILE_TOP = 0.55
const SMILE_WIDTH = 0.6
// Open, the lids sit just off the eye, this far from its middle in eye radii.
const LIDS_OPEN = 1.05
// The chevron of a squeeze is drawn this far out of the eye, over the fur of its lid.
const CHEVRON_OUT = 0.125
// Where the big glint sits on an open eye, and in the arch of a smile.
const GLINT_SIZE = [0.042, 0.042, 0.02]
const GLINT_OPEN = new Vector3( -0.04, 0.055, EYE_RADIUS * 0.5 )
const GLINT_SMILE = new Vector3( -0.044, 0.033, 0.075 )
// How long the pointer rests before the mascot looks back at you.
const POINTER_REST = 2.5
// A roll is measured at this many angles.
const ROLL_STEPS = 128
const ROLL_SIN = Float32Array.from( { length: ROLL_STEPS }, ( _, step ) => Math.sin( ( step / ROLL_STEPS ) * TAU ) )
const ROLL_COS = Float32Array.from( { length: ROLL_STEPS }, ( _, step ) => Math.cos( ( step / ROLL_STEPS ) * TAU ) )
// How much stroking makes a mess that it shakes out by itself, once the hand stops.
const MESSY = 1.4
// Front pair first: left, right. x and z under the body.
const LEGS = [[-0.4, 0.3], [0.4, 0.3], [-0.4, -0.3], [0.4, -0.3]]
const LEG_HEIGHT = 0.125
const STAND = 0.13

export const NOSES = {
	button: { label: 'Button' },
	bean: { label: 'Bean' },
	cat: { label: 'Cat' },
	fox: { label: 'Fox' },
	heart: { label: 'Heart' },
}

const clamp = ( value, min, max ) => Math.min( max, Math.max( min, value ) )
const lerp = ( a, b, t ) => a + ( b - a ) * t
const ease = ( from, to, rate, dt ) => from + ( to - from ) * ( 1 - Math.exp( -rate * dt ) )
const ramp = ( a, b, x ) => {
	const t = clamp( ( x - a ) / ( b - a ), 0, 1 )
	return t * t * ( 3 - 2 * t )
}
// `from` turned toward the angle `to` by the shorter way, `step` at most.
const turn = ( from, to, step ) => from + clamp( Math.atan2( Math.sin( to - from ), Math.cos( to - from ) ), -step, step )

// A matte toy surface: two soft tones and a pale rim, lit like the fur.
const softToon = ( look, base ) => Fn( () => {
	const tone = smoothstep( 0.25, 0.9, dot( normalWorld, look.light ).mul( 0.5 ).add( 0.5 ) )
	const facing = dot( normalWorld, cameraPosition.sub( positionWorld ).normalize() ).clamp( 0, 1 )
	const lit = mix( base.mul( look.shade ), base, tone )
	return mix( lit, look.rim, float( 1 ).sub( facing ).pow( 3 ).mul( 0.4 ) )
} )()

const toonMaterial = ( look, base ) => {
	const material = new MeshBasicNodeMaterial()
	material.colorNode = softToon( look, base )
	return material
}

/**
 * How far under the lids a point of an eye is, `at` across and up it in eye radii: below 0
 * where the eye shows, above 0 under a lid. `look.smile` closes the lids from above and below
 * in two curves that leave the eye as a dark arch, ^ ^. `look.closed` brings them together
 * across the middle: a blink, or a squeeze. The fur of the lids reads it too.
 */
export const underLid = ( look, at ) => {
	const across = at.x.mul( at.x )
	const upper = mix( mix( float( LIDS_OPEN ), float( SMILE_TOP ).sub( across.mul( 0.55 ) ), look.smile ), float( LIDS_MEET ), look.closed )
	const lower = mix( mix( float( -LIDS_OPEN ), float( SMILE_TOP - SMILE_WIDTH ).sub( across.mul( 0.6 ) ), look.smile ), float( LIDS_MEET ), look.closed )
	return max( at.y.sub( upper ), lower.sub( at.y ) )
}

// A sphere pulled over one part of the body, a little under where the fur is rooted.
function skinOf( part ) {
	const isBody = part.name === 'body'
	const geometry = new SphereGeometry( 1, isBody ? 64 : 24, isBody ? 40 : 16 )
	const position = geometry.attributes.position
	const along = new Float32Array( position.count )
	const point = [0, 0, 0]
	const normal = [0, 0, 0]
	for ( let i = 0; i < position.count; i++ ) {
		const px = position.getX( i )
		const py = position.getY( i )
		const pz = position.getZ( i )
		const scale = 1 / ( Math.sqrt( px * px + py * py + pz * pz ) || 1 )
		const up = py * scale
		const [x, y, z] = surface( part, px * scale, up, pz * scale, point )
		normalAt( part, x, y, z, normal )
		position.setXYZ( i, x - normal[0] * 0.014, y - normal[1] * 0.014, z - normal[2] * 0.014 )
		along[i] = part.name === 'tail' ? ( part.center[2] - z ) / part.radii[2] : up
	}
	geometry.setAttribute( 'tint', new BufferAttribute( new Float32Array( position.count * 3 ), 3 ) )
	geometry.userData.along = along
	return geometry
}

// The skin takes the coat's colours, so nothing else shows between two hairs.
function paintSkin( geometry, part, coat, targetTint = geometry.attributes.tint, vertexOffset = 0 ) {
	const { position } = geometry.attributes
	const normal = [0, 0, 0]
	const color = [0, 0, 0]
	for ( let i = 0; i < position.count; i++ ) {
		const x = position.getX( i )
		const y = position.getY( i )
		const z = position.getZ( i )
		normalAt( part, x, y, z, normal )
		coatColor( coat, part, x, y, z, normal[1], geometry.userData.along[i], color )
		targetTint.setXYZ( vertexOffset + i, color[0], color[1], color[2] )
	}
	targetTint.needsUpdate = true
}

// The bare inside of an ear: a disc laid on its front face.
function innerEarOf( part ) {
	const geometry = new CircleGeometry( 1, 28 )
	const position = geometry.attributes.position
	const point = [0, 0, 0]
	for ( let i = 0; i < position.count; i++ ) {
		innerEar( part, position.getX( i ), position.getY( i ), point )
		position.setXYZ( i, point[0], point[1], point[2] )
	}
	geometry.computeVertexNormals()
	return geometry
}

const ball = ( radii, material ) => {
	const mesh = new Mesh( new SphereGeometry( 1, 32, 20 ), material )
	mesh.scale.set( ...radii )
	return mesh
}

// A stroke of ink that swells in the middle and ends in two points.
const inkLine = ( points, width ) => new MeshLine()
	.lines( points )
	.lineWidth( width )
	.color( INK )
	.widthFn( ( lineWidth, progress ) => lineWidth.mul( progress.mul( Math.PI ).sin().pow( 0.45 ) ) )
	.autoResize()

const heartPoint = t => {
	const a = t * TAU
	return [( 16 * Math.sin( a ) ** 3 ) / 17, ( 13 * Math.cos( a ) - 5 * Math.cos( 2 * a ) - 2 * Math.cos( 3 * a ) - Math.cos( 4 * a ) ) / 17, 0]
}

/** Five noses, one shown at a time: pink or dark, a button, a triangle or a heart. */
function createNoses( look ) {
	const pink = toonMaterial( look, look.blush.mul( 0.82 ) )
	const dark = toonMaterial( look, vec3( 0.045, 0.03, 0.055 ) )
	const shine = new MeshBasicNodeMaterial( { color: 0xffffff } )
	// A wet nose catches the light.
	const glossy = ( nose, x, y ) => {
		const glint = ball( [0.2, 0.16, 0.12], shine )
		glint.position.set( x, y, 0.86 )
		nose.add( glint )
		return nose
	}

	// A triangle with round corners: a ball squeezed toward its foot.
	const wedge = new SphereGeometry( 1, 28, 18 )
	for ( let i = 0; i < wedge.attributes.position.count; i++ ) {
		const y = wedge.attributes.position.getY( i )
		wedge.attributes.position.setX( i, wedge.attributes.position.getX( i ) * ( 0.4 + 0.4 * ( y + 1 ) ) )
	}
	wedge.computeVertexNormals()
	const triangle = ( radii, material ) => {
		const mesh = new Mesh( wedge, material )
		mesh.scale.set( ...radii )
		return mesh
	}

	const outline = new Shape( Array.from( { length: 40 }, ( _, i ) => new Vector2( ...heartPoint( i / 40 ) ) ) )
	const heart = new Mesh( new ExtrudeGeometry( outline, { depth: 0.3, bevelEnabled: true, bevelThickness: 0.3, bevelSize: 0.2, bevelSegments: 5, curveSegments: 10 } ).center(), pink )
	heart.scale.set( 0.062, 0.062, 0.03 )

	const noses = {
		button: ball( [0.06, 0.042, 0.036], pink ),
		bean: glossy( ball( [0.086, 0.062, 0.044], dark ), -0.3, 0.38 ),
		cat: triangle( [0.078, 0.054, 0.038], pink ),
		fox: glossy( triangle( [0.06, 0.05, 0.036], dark ), -0.22, 0.42 ),
		heart,
	}
	const group = new Group()
	group.add( ...Object.values( noses ) )
	return {
		group,
		show( kind ) {
			for ( const [name, nose] of Object.entries( noses ) ) nose.visible = name === kind
		},
	}
}

/** Hearts that rise from the mascot's head: one closed line, drawn once per heart. */
function createHearts( look ) {
	const places = new Float32Array( HEARTS * 4 )
	const fades = new Float32Array( HEARTS )
	const lives = Array.from( { length: HEARTS }, () => ( { age: Infinity, x: 0, sway: 0, size: 1 } ) )

	const line = new MeshLine()
		.lines( linePoints( 44, heartPoint, { closed: true } ), true )
		.instances( HEARTS )
		.lineWidth( 0.02 )
		.positionFn( position => position.mul( attribute( 'heartPlace', 'vec4' ).w ).add( attribute( 'heartPlace', 'vec4' ).xyz ) )
		.colorFn( () => vec4( look.blush, attribute( 'heartFade', 'float' ) ) )
		.transparent( true )
		.needsProgress( false )
		.setFrustumCulled( false )
		.autoResize()
	line.addInstanceAttributes( { heartPlace: 4, heartFade: 1 } )
	line.material.depthWrite = false
	line.renderOrder = 2

	// The hearts face the camera: the group that holds them takes its orientation.
	const group = new Group()
	group.add( line )
	let next = 0

	return {
		group,
		spawn() {
			const life = lives[next]
			next = ( next + 1 ) % HEARTS
			life.age = 0
			life.x = random( -0.7, 0.7 )
			life.sway = random( 0, TAU )
			life.size = random( 0.1, 0.17 )
		},
		update( dt, camera ) {
			group.quaternion.copy( camera.quaternion )
			let alive = false
			for ( let i = 0; i < HEARTS; i++ ) {
				const life = lives[i]
				life.age += dt
				const t = life.age / 1.9
				const shown = t < 1
				alive ||= shown
				places[i * 4] = life.x + Math.sin( life.sway + life.age * 3 ) * 0.07
				places[i * 4 + 1] = t * 0.95
				places[i * 4 + 2] = 0
				// Pops out with a little overshoot, then drifts up and fades.
				places[i * 4 + 3] = shown ? life.size * Math.min( 1, 1.25 * Math.sin( Math.min( t * 5, 1 ) * 2.2 ) / Math.sin( 2.2 ) ) : 0
				fades[i] = shown ? Math.min( 1, ( 1 - t ) * 2.4 ) : 0
			}
			if ( !alive && !line.visible ) return
			line.visible = alive
			line.setInstanceValues( 'heartPlace', places )
			line.setInstanceValues( 'heartFade', fades )
		},
	}
}

/**
 * Builds the mascot. `look` holds the colour and light uniforms it shares with the fur.
 * `update( dt, mood )` plays its life and returns nothing: read `motion` for how the body
 * moved, which is what the fur feels.
 */
export function createCreature( look, camera ) {
	// `root` stands on the floor and turns to face a way. `pivot`, at the heart of the body,
	// is what a roll turns around. `body` holds everything, fur included.
	const root = new Group()
	const pivot = new Group()
	const body = new Group()
	pivot.position.set( 0, BODY_CENTER[1], 0 )
	body.position.set( 0, -BODY_CENTER[1], 0 )
	root.add( pivot )
	pivot.add( body )

	const skinMaterial = new MeshBasicNodeMaterial()
	skinMaterial.colorNode = attribute( 'tint', 'vec3' ).mul( mix( look.shade, vec3( 1 ), 0.45 ) ).mul( 0.86 )
	const bodyParts = [skinOf( PARTS[0] ), skinOf( PARTS[3] )]
	const bodySkin = new Mesh( mergeGeometries( bodyParts ), skinMaterial )
	let earParts = [skinOf( PARTS[1] ), skinOf( PARTS[2] )]
	const earSkin = new Mesh( mergeGeometries( earParts ), skinMaterial )
	const innerEarMaterial = toonMaterial( look, look.earInner )
	const mergeInnerEars = () => mergeGeometries( [innerEarOf( PARTS[1] ), innerEarOf( PARTS[2] )] )
	const innerEars = new Mesh( mergeInnerEars(), innerEarMaterial )
	const skins = [bodySkin, earSkin]
	body.add( bodySkin, earSkin, innerEars )

	// How much higher the body has to be, rolled by an angle, for nothing of it to go through
	// the floor: it rolls up over its ears and its tail the way a plush toy would.
	const rollLift = new Float32Array( ROLL_STEPS + 1 )
	const measureRoll = () => {
		const below = new Float32Array( ROLL_STEPS )
		for ( const skin of skins ) {
			const position = skin.geometry.attributes.position
			for ( let i = 0; i < position.count; i++ ) {
				const y = position.getY( i ) - BODY_CENTER[1]
				const z = position.getZ( i )
				for ( let step = 0; step < ROLL_STEPS; step++ ) below[step] = Math.max( below[step], z * ROLL_SIN[step] - y * ROLL_COS[step] )
			}
		}
		for ( let step = 0; step <= ROLL_STEPS; step++ ) rollLift[step] = Math.max( 0, below[step % ROLL_STEPS] - below[0] )
	}
	const liftAt = angle => {
		const at = ( ( ( angle / TAU ) % 1 ) + 1 ) % 1 * ROLL_STEPS
		const step = Math.floor( at )
		return rollLift[step] + ( rollLift[step + 1] - rollLift[step] ) * ( at - step )
	}
	measureRoll()

	// Four short legs, tucked up into the fur until it walks.
	const pawMaterial = toonMaterial( look, look.paws )
	const legs = LEGS.map( () => ball( [0.085, LEG_HEIGHT, 0.1], pawMaterial ) )
	body.add( ...legs )

	//---------------------------------------------------------- FACE
	const face = new Group()
	body.add( face )
	// A feature of the face stands on the skin, facing out of it.
	const onFace = ( object, point, height ) => {
		const normal = normalAt( PARTS[0], ...point )
		object.position.set( point[0] + normal[0] * height, point[1] + normal[1] * height, point[2] + normal[2] * height )
		object.lookAt( point[0] + normal[0], point[1] + normal[1], point[2] + normal[2] )
		face.add( object )
		return object
	}

	// A dark eye with a coloured iris that slides over it to look somewhere. `iris` is where the
	// middle of the iris sits on the eye, in eye radii: each eye has its own, so both look at
	// the same thing. Its lids, in the colour of the fur around, close over it as `underLid`
	// says, and the fur of the lids grows on them.
	const eyeMaterial = ( iris, lidColor ) => {
		const material = new MeshBasicNodeMaterial()
		material.colorNode = Fn( () => {
			const at = positionLocal.xy
			const fromPupil = at.sub( iris )
			const ring = length( fromPupil.mul( vec2( 1, 0.92 ) ) )
			const ink = vec3( 0.02, 0.012, 0.03 )
			const color = mix( look.iris, look.iris.mul( 0.28 ), smoothstep( -0.5, 0.5, fromPupil.y ) )
			const eye = mix( mix( ink, color, smoothstep( 0.8, 0.7, ring ) ), ink, smoothstep( 0.38, 0.31, ring ) )
			const edge = fwidth( at.y ).mul( 0.75 )
			return mix( softToon( look, lidColor ), eye, smoothstep( edge, edge.negate(), underLid( look, at ) ) )
		} )()
		return material
	}
	const glintMaterial = new MeshBasicNodeMaterial( { color: 0xffffff } )

	const eyes = FACE.eyes.map( ( point, index ) => {
		// The frame EYE_FRAMES describes: the fur of the lids is planted on this eye.
		const socket = onFace( new Group(), point, -0.012 )
		// A rim round the eye, in the colour of the fur around it.
		const lidColor = uniform( new Color() )
		const rim = ball( [EYE_RADIUS * 1.03, EYE_RADIUS * 1.17, EYE_RADIUS * 0.5], toonMaterial( look, lidColor ) )
		rim.position.z = -0.006

		const iris = uniform( new Vector2() )
		const eyeball = ball( EYE_SHAPE.map( radius => radius * EYE_RADIUS ), eyeMaterial( iris, lidColor ) )
		// The big glint slides into the arch of a smile, and the small one goes.
		const glint = ball( GLINT_SIZE, glintMaterial )
		const spark = ball( [0.019, 0.019, 0.01], glintMaterial )
		spark.position.set( 0.05, -0.045, EYE_RADIUS * 0.5 )

		// Shut tight in a shake or a roll: a chevron pointing at the nose.
		const toNose = index === 0 ? 1 : -1
		const chevron = inkLine( linePoints( 13, t => [toNose * ( 0.1 - Math.abs( t - 0.5 ) * 0.36 ), ( 0.5 - t ) * 0.2, CHEVRON_OUT] ), 0.05 )
		socket.add( rim, eyeball, glint, spark, chevron )
		return { point, socket, iris, lidColor, glint, spark, chevron }
	} )

	const noses = createNoses( look )
	onFace( noses.group, FACE.nose, 0.022 )

	// Two small bowls side by side: ω.
	const mouth = onFace( new Group(), FACE.mouth, 0.055 )
	mouth.add( inkLine( linePoints( 21, t => {
		const x = ( t - 0.5 ) * 2
		return [x * 0.1, 0.03 - 0.062 * Math.sin( Math.abs( x ) * Math.PI ) ** 0.7, 0]
	} ), 0.04 ) )

	//---------------------------------------------------------- FLOOR
	const floor = new Group()
	const disc = ( radius, node, opacity ) => {
		const material = new MeshBasicNodeMaterial( { transparent: true, depthWrite: false } )
		material.colorNode = node
		material.opacityNode = opacity
		const mesh = new Mesh( new CircleGeometry( radius, 64 ), material )
		mesh.rotation.x = -Math.PI / 2
		return mesh
	}
	const fromCenter = length( uv().sub( 0.5 ) ).mul( 2 )
	// A glazed floor in the coat's colour that mirrors the mascot, softly.
	const glaze = createMirrorFloor( { color: look.floor, pool: 0.12, poolRadius: 5, fade: 1.4, blur: 4, strength: 0.75, layers: [0] } )
	const shadow = disc( 1.75, look.floor.mul( look.shade ).mul( 0.8 ), smoothstep( 1, 0.25, fromCenter ).pow( 1.4 ).mul( 0.7 ) )
	shadow.position.y = 0.004
	shadow.renderOrder = 1
	shadow.layers.set( 1 )
	floor.add( glaze, shadow )

	const hearts = createHearts( look )

	//---------------------------------------------------------- LIFE
	const motion = { spin: new Vector3(), drift: new Vector3(), turn: new Quaternion() }
	const place = new Vector3()
	const goal = new Vector3()
	const from = new Vector3()
	const drive = new Vector2()
	const lastPointer = new Vector2()
	const _target = new Vector3()
	const _local = new Vector3()
	const _ray = new Vector3()
	const _forward = new Vector3()
	const _pane = new Vector3()
	const _center = new Vector3()
	const _lastCenter = new Vector3()
	const _before = new Quaternion()
	const _change = new Quaternion()
	let coat = null
	let settled = false
	let clock = 0
	let blinkAt = 2
	let blink = 0
	let joy = 0
	let mess = 0
	let calm = 0
	let shake = Infinity
	let hop = Infinity
	let heartAt = 0
	// Getting about: `gait` is idle, walk or roll. `sent` while it trots to a spot it was sent to.
	let gait = 'idle'
	let sent = false
	let heading = 0
	let speed = 0
	let lean = 0
	let bank = 0
	// When it turns back to face you.
	let faceAt = Infinity
	let stride = 0
	let walking = 0
	let trip = 0
	let tripTime = 1
	let turns = 1
	let launch = 0
	// Looking about: a turn of the body, a tilt, and how long the pointer has been resting.
	let lookTurn = 0
	let lookUp = 0
	let pointerRest = Infinity

	// The end of a roll: a little hop, and it turns back to whoever sent it.
	const arrive = () => {
		hop = 0
		gait = 'idle'
		faceAt = clock
	}

	// Where the pointer is, on a pane that faces the camera two steps in front of the mascot.
	const pointerTarget = ( x, y, target ) => {
		camera.getWorldDirection( _forward )
		_ray.set( x, y, 0.5 ).unproject( camera ).sub( camera.position ).normalize()
		_pane.set( place.x, BODY_CENTER[1], place.z ).addScaledVector( _forward, -2 ).sub( camera.position )
		return target.copy( camera.position ).addScaledVector( _ray, _pane.dot( _forward ) / _ray.dot( _forward ) )
	}

	const mascot = {
		root,
		body,
		floor,
		hearts: hearts.group,
		motion,
		place,
		get joy() { return joy },
		get shaking() { return shake < SHAKE_TIME },
		get gait() { return gait },

		shake() {
			if ( shake < SHAKE_TIME || gait === 'roll' ) return
			shake = 0
			mess = 0
		},

		/** Sends it to a spot on the floor: on foot when near, rolling when far. */
		goTo( x, z, how = 'auto' ) {
			if ( shake < SHAKE_TIME || gait === 'roll' ) return
			const reach = Math.sqrt( x * x + z * z )
			const kept = reach > ROAM ? ROAM / reach : 1
			goal.set( x * kept, 0, z * kept )
			const far = goal.distanceTo( place )
			if ( far < 0.15 ) return
			faceAt = Infinity
			sent = reducedMotion.matches || ( how !== 'roll' && ( how !== 'auto' || far <= 2.2 ) )
			if ( sent ) return
			// One or two somersaults there, setting off at once when it was already running.
			from.copy( place )
			gait = 'roll'
			trip = 0
			turns = far > 3.6 ? 2 : 1
			tripTime = 0.75 + far * 0.28
			launch = clamp( speed / RUN_SPEED, 0, 1 )
			speed = 0
		},

		/** Runs it the way `x, z` points for as long as that is not zero: the arrow keys. */
		steer( x, z ) {
			// Let go, it stops, and a moment later turns back to you.
			if ( !x && !z && ( drive.x || drive.y ) ) faceAt = clock + 1
			drive.set( x, z )
		},

		/** Rolls it across the floor: the way it is steered or running, or to wherever is far enough. */
		roll() {
			if ( drive.x || drive.y ) return this.goTo( place.x + drive.x * 3.4, place.z + drive.y * 3.4, 'roll' )
			if ( speed > 0.5 ) return this.goTo( place.x + Math.sin( heading ) * 3.4, place.z + Math.cos( heading ) * 3.4, 'roll' )
			const angle = random( 0, TAU )
			const x = Math.cos( angle ) * ROLL_REACH
			const z = Math.sin( angle ) * ROLL_REACH
			const dx = x - place.x
			const dz = z - place.z
			const near = Math.sqrt( dx * dx + dz * dz ) < 2.2
			this.goTo( near ? -x : x, near ? -z : z, 'roll' )
		},

		/** Another pair of ears: the fur has to be planted again after this. */
		setEars( kind ) {
			setEars( kind )
			for ( const geo of earParts ) geo.dispose()
			earParts = [skinOf( PARTS[1] ), skinOf( PARTS[2] )]
			earSkin.geometry.dispose()
			earSkin.geometry = mergeGeometries( earParts )
			innerEars.geometry.dispose()
			innerEars.geometry = mergeInnerEars()
			if ( coat ) {
				paintSkin( earParts[0], PARTS[1], coat, earSkin.geometry.attributes.tint, 0 )
				paintSkin( earParts[1], PARTS[2], coat, earSkin.geometry.attributes.tint, earParts[0].attributes.position.count )
			}
			measureRoll()
		},

		/** Paints the skin, the eyelids and the lines of the face for a coat. */
		setCoat( next ) {
			coat = next
			paintSkin( bodyParts[0], PARTS[0], coat, bodySkin.geometry.attributes.tint, 0 )
			paintSkin( bodyParts[1], PARTS[3], coat, bodySkin.geometry.attributes.tint, bodyParts[0].attributes.position.count )
			paintSkin( earParts[0], PARTS[1], coat, earSkin.geometry.attributes.tint, 0 )
			paintSkin( earParts[1], PARTS[2], coat, earSkin.geometry.attributes.tint, earParts[0].attributes.position.count )
			const color = [0, 0, 0]
			for ( const eye of eyes ) {
				const normal = normalAt( PARTS[0], ...eye.point )
				coatColor( coat, PARTS[0], ...eye.point, normal[1], 0, color )
				eye.lidColor.value.setRGB( color[0], color[1], color[2] )
				// Ink shows on a pale lid, and pale ink on a dark one.
				const ink = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2] < 0.12 ? PALE_INK : INK
				eye.chevron.color( ink )
			}
		},

		setNose( kind ) {
			noses.show( kind )
		},

		/**
		 * `mood`: where the pointer is on the page (`x`, `y` from -1 to 1, and `onPage`), where it
		 * strokes the fur (`touch`, in the body's space, or null), and how hard (`stroke`, 0 to 1).
		 */
		update( dt, mood ) {
			clock += dt
			const still = reducedMotion.matches

			// Being stroked is a joy that builds up, and wears off.
			joy = clamp( joy + ( mood.stroke > 0.05 ? mood.stroke * 0.9 : -0.3 ) * dt, 0, 1 )
			const happy = ramp( 0.45, 0.7, joy )
			if ( happy > 0.5 && clock > heartAt ) {
				hearts.spawn()
				heartAt = clock + random( 0.35, 0.7 )
				if ( hop >= HOP_TIME && gait === 'idle' && !still && random() < 0.35 ) hop = 0
			}

			// A lot of stroking leaves the fur in a mess: once the hand stops, it shakes it out.
			if ( mood.stroke > 0.05 ) {
				mess += mood.stroke * dt
				calm = 0
			} else {
				calm += dt
				if ( calm > 6 ) mess = 0
			}
			if ( mess > MESSY && calm > 0.9 && gait === 'idle' ) this.shake()

			// The shake: a fast twist left and right that dies down.
			shake += dt
			const shaking = shake < SHAKE_TIME
			const twist = shaking && !still ? Math.sin( shake * 30 ) * 0.42 * Math.sin( ( shake / SHAKE_TIME ) * Math.PI ) ** 0.7 : 0
			if ( shaking && shake - dt < SHAKE_TIME * 0.9 && shake >= SHAKE_TIME * 0.9 ) hop = 0

			// Where it wants to go, as a part of a run: the way the keys point, or the spot it was sent to.
			let wantX = 0
			let wantZ = 0
			if ( gait !== 'roll' && !shaking ) {
				if ( drive.x || drive.y ) {
					wantX = drive.x
					wantZ = drive.y
					sent = false
				} else if ( sent ) {
					const dx = goal.x - place.x
					const dz = goal.z - place.z
					const far = Math.sqrt( dx * dx + dz * dz )
					if ( far < 0.06 ) {
						sent = false
						faceAt = clock
					} else {
						// A trot, slowing down near the spot to stop right on it.
						const pace = Math.min( 0.7, Math.sqrt( 2 * BRAKING * far ) / RUN_SPEED ) / far
						wantX = dx * pace
						wantZ = dz * pace
					}
				}
			}
			const want = Math.min( 1, Math.sqrt( wantX * wantX + wantZ * wantZ ) )
			if ( want ) faceAt = Infinity

			let rolled = 0
			const wasHeading = heading
			const wasSpeed = speed
			if ( gait === 'roll' ) {
				trip = Math.min( 1, trip + dt / tripTime )
				// Smooth from a standstill. From a run it sets off at once, and eases to a stop.
				const t = lerp( trip * trip * ( 3 - 2 * trip ), 1 - ( 1 - trip ) ** 2, launch )
				place.lerpVectors( from, goal, t )
				heading = turn( heading, Math.atan2( goal.x - from.x, goal.z - from.z ), 10 * dt )
				rolled = turns * TAU * t
				if ( trip === 1 ) arrive()
			} else {
				// It runs the way it faces, and turns to face the way it is pushed.
				let aim = 0
				let skidding = false
				if ( want ) {
					const toward = Math.atan2( wantX, wantZ )
					const off = Math.abs( Math.atan2( Math.sin( toward - heading ), Math.cos( toward - heading ) ) )
					skidding = off > 2.4 && speed > 0.7
					if ( !skidding ) heading = turn( heading, toward, lerp( TURN_STILL, TURN_RUNNING, speed / RUN_SPEED ) * dt )
					// Full speed ahead, less on a sharp turn, and none on a sharper one.
					aim = skidding ? 0 : RUN_SPEED * want * clamp( Math.cos( off ) * 1.5 + 0.5, 0, 1 )
				}
				speed = speed < aim ? Math.min( aim, speed + ACCELERATION * dt ) : Math.max( aim, speed - ( skidding ? SKID : BRAKING ) * dt )
				place.x += Math.sin( heading ) * speed * dt
				place.z += Math.cos( heading ) * speed * dt
				// The edge of the floor holds it back like a wall: it runs along it, or against it.
				const reach = Math.sqrt( place.x * place.x + place.z * place.z )
				if ( reach > ROAM ) {
					place.x *= ROAM / reach
					place.z *= ROAM / reach
				}
				gait = speed > 0.02 || want ? 'walk' : 'idle'

				// Stopped, it turns back to whoever is looking, with small steps.
				if ( gait === 'idle' && clock > faceAt ) {
					const toCamera = Math.atan2( camera.position.x - place.x, camera.position.z - place.z )
					heading = turn( heading, toCamera, 4 * dt )
					if ( Math.abs( Math.sin( ( toCamera - heading ) / 2 ) ) < 0.015 ) faceAt = Infinity
				}
			}
			const rolling = gait === 'roll'
			const turned = Math.atan2( Math.sin( heading - wasHeading ), Math.cos( heading - wasHeading ) )
			const stepping = gait === 'walk' || Math.abs( turned ) > dt
			if ( !rolling ) stride += speed * dt * STEPS + Math.abs( turned ) * 2.5
			walking = ease( walking, stepping ? 1 : 0, stepping ? 12 : 7, dt )
			// It leans forward setting off, back braking or skidding, and into its turns.
			lean = ease( lean, rolling ? 0 : clamp( ( speed - wasSpeed ) / dt / ACCELERATION, -1.3, 1 ) * 0.1, 10, dt )
			bank = ease( bank, rolling ? 0 : clamp( ( -turned / dt ) * speed * 0.035, -0.2, 0.2 ), 10, dt )

			hop += dt
			const leap = hop < HOP_TIME ? hop / HOP_TIME : 1
			const height = still ? 0 : Math.sin( leap * Math.PI ) * 0.2
			const squash = Math.max( 0, Math.sin( leap * TAU * 1.5 ) ) * ( 1 - leap ) * 0.1
			const breath = still ? 0 : Math.sin( clock * 1.7 ) * 0.012
			const stand = walking * ( STAND + Math.abs( Math.sin( stride ) ) * 0.02 )

			// What it looks at: the hand stroking it, the way it runs, the pointer while it moves,
			// and otherwise you.
			const pointerMoved = Math.abs( mood.x - lastPointer.x ) + Math.abs( mood.y - lastPointer.y ) > 0.001
			lastPointer.set( mood.x, mood.y )
			pointerRest = mood.onPage && pointerMoved ? 0 : pointerRest + dt
			if ( mood.touch ) body.localToWorld( _target.copy( mood.touch ) )
			else if ( gait === 'walk' && speed > 0.3 ) _target.set( place.x + Math.sin( heading ) * 4, 1, place.z + Math.cos( heading ) * 4 )
			else if ( mood.onPage && pointerRest < POINTER_REST ) pointerTarget( mood.x, mood.y, _target )
			else _target.copy( camera.position )

			// First with a turn and a tilt of the body, then with its eyes. Behind its back there is
			// nothing to look at, and on the move its body keeps to the way it goes.
			const rx = _target.x - place.x
			const rz = _target.z - place.z
			const side = rx * Math.cos( heading ) - rz * Math.sin( heading )
			const front = rx * Math.sin( heading ) + rz * Math.cos( heading )
			const yaw = Math.atan2( side, front )
			const pitch = Math.atan2( _target.y - FACE.eyes[0][1] - height, Math.sqrt( side * side + front * front ) )
			const free = ( 1 - ramp( 1.9, 2.7, Math.abs( yaw ) ) ) * ( 1 - walking ) * ( rolling ? 0 : 1 )
			lookTurn = ease( lookTurn, clamp( yaw * 0.45, -0.75, 0.75 ) * free, 6, dt )
			lookUp = ease( lookUp, clamp( pitch / 0.6, -1, 1 ) * free, 6, dt )

			root.position.set( place.x, height + stand, place.z )
			root.rotation.y = heading + lookTurn + twist
			// Rolled over, it rises to stay on the floor.
			pivot.position.y = BODY_CENTER[1] + liftAt( rolled )
			pivot.rotation.x = rolled
			body.rotation.set( -lookUp * 0.06 + walking * 0.05 + lean, 0, Math.sin( stride ) * 0.035 * walking + bank )
			body.scale.set( 1 + squash * 0.6 - breath * 0.5, 1 - squash + breath, 1 + squash * 0.6 - breath * 0.5 )
			shadow.position.set( place.x, 0.004, place.z )
			shadow.scale.setScalar( 1 - ( height + stand ) * 0.9 )

			// A trot: each leg swings with the one across from it (hidden when tucked inside the fur at idle).
			const legsVisible = walking > 0.01
			for ( let i = 0; i < 4; i++ ) {
				legs[i].visible = legsVisible
				if ( !legsVisible ) continue
				const phase = stride + ( i === 0 || i === 3 ? 0 : Math.PI )
				const lift = Math.max( 0, -Math.sin( phase ) ) * 0.075
				legs[i].position.set( LEGS[i][0], 0.2 + ( LEG_HEIGHT - STAND + lift - 0.2 ) * walking, LEGS[i][1] + Math.cos( phase ) * 0.1 * walking )
			}

			// What the fur feels of all this: how the body turned and where it went, in its own space.
			body.getWorldQuaternion( motion.turn )
			body.localToWorld( _center.set( BODY_CENTER[0], BODY_CENTER[1], BODY_CENTER[2] ) )
			if ( settled ) {
				_change.copy( _before ).invert().multiply( motion.turn )
				motion.spin.set( _change.x, _change.y, _change.z ).multiplyScalar( ( _change.w < 0 ? -2 : 2 ) / dt )
				motion.drift.subVectors( _center, _lastCenter ).divideScalar( dt ).applyQuaternion( _change.copy( motion.turn ).invert() )
			}
			_before.copy( motion.turn )
			_lastCenter.copy( _center )
			settled = true

			// Eyes: open and following, blinking now and then, smiling arches when happy, shut tight in a spin.
			if ( clock > blinkAt ) {
				blink = 1
				blinkAt = clock + ( random() < 0.2 ? 0.28 : random( 2.2, 5.5 ) )
			}
			blink = Math.max( 0, blink - dt * 7 )
			const lid = Math.sin( Math.min( 1, blink ) * Math.PI )
			const tight = shaking || rolling
			// A smile does not blink.
			const closed = tight ? 1 : lid * ( 1 - happy )
			look.smile.value = happy
			look.closed.value = closed
			face.updateMatrixWorld( true )
			for ( const eye of eyes ) {
				// The iris goes to the point of the eye that faces what it looks at: seen from there,
				// it sits right in the middle of the eye. Each eye finds its own, so both meet on it.
				eye.socket.worldToLocal( _local.copy( _target ) )
				const x = _local.x
				const y = _local.y / 1.14
				const z = _local.z / 0.55
				const flatSq = x * x + y * y
				const r = Math.sqrt( flatSq + z * z ) || 1
				const across = Math.sqrt( flatSq ) / r
				// Past the side of the eye, it looks that way as far as it can.
				const reach = z > 0 ? Math.min( across, IRIS_REACH ) : IRIS_REACH
				const scale = across > 0.0001 ? reach / ( across * r ) : 0
				eye.iris.value.x = ease( eye.iris.value.x, x * scale, 22, dt )
				eye.iris.value.y = ease( eye.iris.value.y, y * scale, 22, dt )

				eye.glint.visible = closed < 0.3
				eye.glint.position.lerpVectors( GLINT_OPEN, GLINT_SMILE, happy )
				eye.glint.scale.set( GLINT_SIZE[0], GLINT_SIZE[1], GLINT_SIZE[2] ).multiplyScalar( 1 - happy * 0.4 )
				eye.spark.visible = happy < 0.5 && closed < 0.3
				eye.chevron.visible = tight
			}
			mouth.scale.setScalar( 1 + happy * 0.35 + ( tight ? 0.2 : 0 ) )
			look.blushing.value = ease( look.blushing.value, 0.75 + happy * 0.5, 4, dt )

			hearts.update( dt, camera )
			hearts.group.position.set( place.x, 1.75 + height + stand, place.z )
		},
	}
	return mascot
}
