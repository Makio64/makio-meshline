/**
 * The dancer under the fur: a slender, athletic figure built after a mannequin (long in the
 * leg, broad in the chest, with a fine waist and a long head on a thin neck), danced by real
 * dancers: motion-captured street dance (see furDanceMoves.js). Each of its bones turns the way
 * the dancer's matching joint turned, but keeps its own length, and the feet are put back on
 * the floor wherever the dancer's stood on it. Soft volumes ride its bones, and the fur is
 * planted on them.
 *
 * Everything here is measured in the bind pose, the arms a little away from the body so no
 * volume touches another: the fur is planted there. Each frame `update()` writes how far
 * every bone has moved from it, which the fur reads on the GPU.
 */
import { Matrix4, Quaternion, Vector3 } from 'three/webgpu'

import { random } from '@/makio/utils/random'
import { createPerformer, JOINT } from '@/utils/furDanceMoves'

const SCALE = 0.95 // from the mannequin's units to the scene's
const LIMBS = /^(arm|forearm|wrist|hand|thigh|knee|calf|shin|foot)/
const LIMB_FUR = 0.95
const LIMB_LIFT = 0.11

/**
 * The mannequin, in its own units: about 3.5 tall, the sole at −1.655, x toward the
 * dancer's left. Heights of the joints, lengths of the limbs.
 */
const FIGURE = {
	sole: -1.655,
	spine: { pelvis: 0.03, waist: 0.45, chest: 0.82, neck: 1.28, head: 1.42 },
	clavicle: [0.18, 1.16],
	shoulder: [0.4, 1.1],
	hip: [0.2, -0.08],
	upperArm: 0.56,
	forearm: 0.48,
	hand: 0.2,
	thigh: 0.72,
	shin: 0.67,
	head: [1.636, 0.194, 0.249, 0.213], // centre height, radii
	armsOut: 0.35, // how far the arms stand out from the body in the bind pose
}

// Each side: its suffix, and its sign along x (the dancer's left is +x).
const SIDES = [{ side: 'L', sign: 1 }, { side: 'R', sign: -1 }]

const _a = new Vector3()
const _b = new Vector3()
const _m = new Matrix4()
const _q = new Quaternion()

/**
 * Where each joint stands in the bind pose. A bone is named after the joint it turns at:
 * `shoulderL` is the left upper arm, `kneeL` the left shin, `ankleL` the left foot.
 */
function bindPose() {
	const at = ( x, y ) => new Vector3( x * SCALE, ( y - FIGURE.sole ) * SCALE, 0 )
	const bind = {}
	for ( const [name, y] of Object.entries( FIGURE.spine ) ) bind[name] = at( 0, y )
	for ( const { side, sign } of SIDES ) {
		const down = new Vector3( Math.sin( FIGURE.armsOut ) * sign, -Math.cos( FIGURE.armsOut ), 0 ).multiplyScalar( SCALE )
		bind[`clavicle${side}`] = at( FIGURE.clavicle[0] * sign, FIGURE.clavicle[1] )
		bind[`shoulder${side}`] = at( FIGURE.shoulder[0] * sign, FIGURE.shoulder[1] )
		bind[`elbow${side}`] = bind[`shoulder${side}`].clone().addScaledVector( down, FIGURE.upperArm )
		bind[`wrist${side}`] = bind[`elbow${side}`].clone().addScaledVector( down, FIGURE.forearm )
		bind[`fingers${side}`] = bind[`wrist${side}`].clone().addScaledVector( down, FIGURE.hand )
		bind[`hip${side}`] = at( FIGURE.hip[0] * sign, FIGURE.hip[1] )
		bind[`knee${side}`] = at( FIGURE.hip[0] * sign, FIGURE.hip[1] - FIGURE.thigh )
		bind[`ankle${side}`] = at( FIGURE.hip[0] * sign, FIGURE.hip[1] - FIGURE.thigh - FIGURE.shin )
	}
	return bind
}

/**
 * The body: ellipsoids on the figure's bones, after the mannequin's sections. A blob sits
 * `at` a place, a limb lies `from` one point `to` another. `fur` scales the hair grown on
 * it, `flow` is the way that hair falls.
 */
function bodyVolumes( bind ) {
	const at = ( x, y, z = 0 ) => new Vector3( x * SCALE, ( y - FIGURE.sole ) * SCALE, z * SCALE )
	const r = value => value * SCALE
	const [headY, ...headRadii] = FIGURE.head
	const skull = at( 0, headY )
	const [hx, hy, hz] = headRadii.map( r )
	const volumes = [
		// The torso, from the pelvis up through a fine waist to a broad chest.
		blob( 'hips', 'pelvis', at( 0, 0.02 ), [r( 0.335 ), r( 0.32 ), r( 0.225 )], { fur: 1 } ),
		blob( 'belly', 'waist', at( 0, 0.42 ), [r( 0.278 ), r( 0.32 ), r( 0.2 )], { fur: 1 } ),
		blob( 'ribs', 'chest', at( 0, 0.76 ), [r( 0.34 ), r( 0.3 ), r( 0.212 )], { fur: 1 } ),
		blob( 'chest', 'chest', at( 0, 0.98 ), [r( 0.4 ), r( 0.25 ), r( 0.222 )], { fur: 1 } ),
		blob( 'yoke', 'chest', at( 0, 1.15 ), [r( 0.3 ), r( 0.12 ), r( 0.16 )], { fur: 1.05 } ),
		limb( 'neck', 'neck', at( 0, 1.22 ), at( 0, 1.47 ), r( 0.092 ), { fur: 0.9, flow: [0, -1, 0] } ),
		// No face: the head is a mop of long hair that falls all round it.
		blob( 'skull', 'head', skull, [hx, hy, hz], { fur: 2.7, flow: [0, -1, -0.1] } ),
	]
	for ( const { side, sign } of SIDES ) {
		const joint = name => bind[`${name}${side}`]
		const part = ( a, b, t ) => joint( a ).clone().lerp( joint( b ), t )
		volumes.push(
			blob( `deltoid${side}`, `shoulder${side}`, joint( 'shoulder' ).clone().add( _a.set( -r( 0.025 ) * sign, -r( 0.03 ), 0 ) ), [r( 0.12 ), r( 0.13 ), r( 0.12 )], { fur: 1.05 } ),
			limb( `arm${side}`, `shoulder${side}`, joint( 'shoulder' ), joint( 'elbow' ), r( 0.108 ), { fur: 1.05 } ),
			limb( `forearm${side}`, `elbow${side}`, joint( 'elbow' ), part( 'elbow', 'wrist', 0.55 ), r( 0.1 ), { fur: 0.95 } ),
			limb( `wrist${side}`, `elbow${side}`, part( 'elbow', 'wrist', 0.45 ), joint( 'wrist' ), r( 0.066 ), { fur: 0.75 } ),
			limb( `hand${side}`, `wrist${side}`, joint( 'wrist' ), joint( 'fingers' ), r( 0.062 ), { fur: 0.4, dark: 0.3 } ),
			limb( `thigh${side}`, `hip${side}`, joint( 'hip' ), part( 'hip', 'knee', 0.55 ), r( 0.155 ), { fur: 0.9 } ),
			limb( `knee${side}`, `hip${side}`, part( 'hip', 'knee', 0.45 ), joint( 'knee' ), r( 0.128 ), { fur: 0.85 } ),
			limb( `calf${side}`, `knee${side}`, joint( 'knee' ), part( 'knee', 'ankle', 0.5 ), r( 0.122 ), { fur: 0.8, dark: 0.1 } ),
			limb( `shin${side}`, `knee${side}`, part( 'knee', 'ankle', 0.45 ), joint( 'ankle' ), r( 0.078 ), { fur: 0.75, dark: 0.2 } ),
			blob( `foot${side}`, `ankle${side}`, joint( 'ankle' ).clone().add( _a.set( 0, -r( 0.09 ), r( 0.15 ) ) ), [r( 0.095 ), r( 0.085 ), r( 0.25 )], { fur: 0.45, dark: 0.3 } ),
		)
	}
	return volumes
}

function blob( name, bone, center, radii, options ) {
	return { name, bone, center, axes: new Matrix4(), radii: new Vector3( ...radii ), ...options }
}

// A limb along a segment: long along it, round across.
function limb( name, bone, from, to, radius, options ) {
	const along = _b.subVectors( to, from )
	const length = along.length()
	const y = along.normalize().clone()
	// Its hair falls, and grows toward the end of the limb.
	const flow = y.clone().add( _a.set( 0, -1.2, 0 ) ).normalize().toArray()
	const x = new Vector3().crossVectors( y, Math.abs( y.z ) < 0.9 ? _a.set( 0, 0, 1 ) : _a.set( 1, 0, 0 ) ).normalize()
	const z = new Vector3().crossVectors( x, y )
	return {
		name,
		bone,
		center: from.clone().add( to ).multiplyScalar( 0.5 ),
		axes: new Matrix4().makeBasis( x, y, z ),
		radii: new Vector3( radius, length * 0.5 + radius * 0.35, radius * 0.94 ),
		flow,
		...options,
	}
}

// Knud Thomsen's estimate of an ellipsoid's area.
const areaOf = ( { x, y, z } ) => 4 * Math.PI * ( ( ( x * y ) ** 1.6075 + ( x * z ) ** 1.6075 + ( y * z ) ** 1.6075 ) / 3 ) ** ( 1 / 1.6075 )

/** Writes the exact inverse of a rigid transform (rotation + translation) without 4x4 elimination. */
function invertRigid( src, dst ) {
	const s = src.elements
	const d = dst.elements
	const tx = s[12]
	const ty = s[13]
	const tz = s[14]
	d[0] = s[0]
	d[1] = s[4]
	d[2] = s[8]
	d[3] = 0
	d[4] = s[1]
	d[5] = s[5]
	d[6] = s[9]
	d[7] = 0
	d[8] = s[2]
	d[9] = s[6]
	d[10] = s[10]
	d[11] = 0
	d[12] = -( s[0] * tx + s[1] * ty + s[2] * tz )
	d[13] = -( s[4] * tx + s[5] * ty + s[6] * tz )
	d[14] = -( s[8] * tx + s[9] * ty + s[10] * tz )
	d[15] = 1
	return dst
}

/**
 * Builds the dancer. `play( move )` blends into one of the dances of furDanceMoves.js,
 * `onEnd( move )` asks for the next one as a dance ends, and `update( delta )` moves the
 * figure and writes its bones and colliders for the GPU.
 */
export function createDancer( { onEnd = () => {} } = {} ) {
	const bind = bindPose()
	const volumes = bodyVolumes( bind )

	// The bones the body rides, in the order the GPU reads them.
	const riders = [...new Set( volumes.map( volume => volume.bone ) )]
	for ( const volume of volumes ) {
		volume.slot = riders.indexOf( volume.bone )
		volume.area = areaOf( volume.radii )
		// The ellipsoid's own space, where it is the unit sphere: `toSurface` takes it back out.
		volume.toSurface = new Matrix4().copy( volume.axes ).scale( volume.radii ).setPosition( volume.center )
		volume.toUnit = volume.toSurface.clone().invert()
	}

	// Each frame: where each joint is, and how its bone has turned since the bind pose.
	const place = Object.fromEntries( Object.keys( bind ).map( name => [name, bind[name].clone()] ) )
	const turn = Object.fromEntries( Object.keys( bind ).map( name => [name, new Quaternion()] ) )
	const deltas = riders.map( () => new Matrix4() )
	const invDeltas = riders.map( () => new Matrix4() )
	// Three rows per bone: how it moved from the bind pose.
	const boneRows = new Float32Array( riders.length * 12 )
	// Six rows per volume: from the world to its unit sphere, and back.
	const colliderRows = new Float32Array( volumes.length * 24 )
	const performer = createPerformer( onEnd )
	const rig = createRig( bind, volumes )

	return {
		volumes,
		boneRows,
		colliderRows,
		/** Where the hips are now, and how high they are when the dancer stands. */
		hips: place.pelvis,
		standing: bind.pelvis.y,
		/** The dance it dances now, where it is in beats of its music, and how fast it goes. */
		get move() {
			return performer.move
		},
		get beat() {
			return performer.beat
		},
		get bpm() {
			return performer.bpm
		},
		/** How far the dance has gone, 0 to 1, as it blends into the next one. */
		get progress() {
			return performer.progress
		},
		/** How fast it dances, 1 being the dance's own pace. */
		get pace() {
			return performer.pace
		},
		set pace( value ) {
			performer.pace = value
		},
		/** Blends into `move`, from where the dancer stands and on the same beat of the bar. */
		play( move ) {
			performer.play( move )
		},
		/** Leans the dance toward a hit of the music, so its nearest beat lands nearer to it. */
		land() {
			performer.land()
		},
		/** Moves the dance by a fraction of a beat, at once. */
		nudge( beats ) {
			performer.nudge( beats )
		},
		update( delta ) {
			performer.step( delta )
			rig.pose( performer, place, turn )
			for ( let slot = 0; slot < riders.length; slot++ ) {
				const name = riders[slot]
				// Turned about its bind place, then carried to where it is now.
				const deltaMatrix = deltas[slot].makeRotationFromQuaternion( turn[name] ).setPosition( _a.copy( bind[name] ).negate().applyQuaternion( turn[name] ).add( place[name] ) )
				writeRows( deltaMatrix, boneRows, slot * 12 )
				invertRigid( deltaMatrix, invDeltas[slot] )
			}
			for ( let index = 0; index < volumes.length; index++ ) {
				const volume = volumes[index]
				writeRows( _m.multiplyMatrices( deltas[volume.slot], volume.toSurface ), colliderRows, index * 24 + 12 )
				writeRows( _m.multiplyMatrices( volume.toUnit, invDeltas[volume.slot] ), colliderRows, index * 24 )
			}
		},
	}
}

// Hip to ankle in the clips' skeleton, in metres: the clips' hips travel at the dancer's scale.
const CLIP_LEG = 0.818

// Each bone of the dancer, the joint of the clips it turns with, and the joint the bone runs
// to in the bind pose (`blend`: halfway to a second joint; `toe`: along the foot).
const BONES = [
	{ bone: 'pelvis', joint: 'pelvis' },
	{ bone: 'waist', joint: 'spine1', blend: 'spine2', to: 'chest' },
	{ bone: 'chest', joint: 'spine3', to: 'neck' },
	{ bone: 'neck', joint: 'neck', to: 'head' },
	{ bone: 'head', joint: 'head' },
	...SIDES.flatMap( ( { side } ) => [
		{ bone: `clavicle${side}`, joint: `collar${side}`, to: `shoulder${side}` },
		{ bone: `shoulder${side}`, joint: `shoulder${side}`, to: `elbow${side}` },
		{ bone: `elbow${side}`, joint: `elbow${side}`, to: `wrist${side}` },
		{ bone: `wrist${side}`, joint: `wrist${side}`, to: `fingers${side}` },
		{ bone: `hip${side}`, joint: `hip${side}`, to: `knee${side}` },
		{ bone: `knee${side}`, joint: `knee${side}`, to: `ankle${side}` },
		{ bone: `ankle${side}`, joint: `ankle${side}`, toe: true },
	] ),
]
// Each joint and the one it hangs from, from the hips out.
const CHAIN = [
	['waist', 'pelvis'], ['chest', 'waist'], ['neck', 'chest'], ['head', 'neck'], ...SIDES.flatMap( ( { side } ) => [
		[`clavicle${side}`, 'chest'],
		[`shoulder${side}`, `clavicle${side}`],
		[`elbow${side}`, `shoulder${side}`],
		[`wrist${side}`, `elbow${side}`],
		[`fingers${side}`, `wrist${side}`],
		[`hip${side}`, 'pelvis'],
		[`knee${side}`, `hip${side}`],
		[`ankle${side}`, `knee${side}`],
	] )
]

/**
 * Poses the dancer from a clip. The clips' rest pose stands in a T, the arms out; the dancer's
 * bind pose lets them hang. So each bone first turns from its bind direction to its joint's
 * rest direction, then the way the joint turned in the world. The joints then follow one
 * another with the dancer's own bone lengths, from the hips, and the whole figure rises or
 * sinks so its lowest foot is as high above the floor as the dancer's was.
 */
function createRig( bind, volumes ) {
	const scale = ( bind.hipL.distanceTo( bind.kneeL ) + bind.kneeL.distanceTo( bind.ankleL ) ) / CLIP_LEG
	const feet = volumes.filter( volume => volume.name.startsWith( 'foot' ) )
	const rests = BONES.map( () => new Quaternion() )
	let restsOf = null
	const restOf = ( rest, joint ) => _b.fromArray( rest, JOINT[joint] * 3 )
	return {
		pose( performer, place, turn ) {
			const move = performer.move
			if ( !move ) return
			if ( restsOf !== move.rest ) {
				restsOf = move.rest
				BONES.forEach( ( { bone, joint, blend, to, toe }, index ) => {
					if ( !to && !toe ) return rests[index].identity()
					const from = toe ? _a.subVectors( feet.find( foot => foot.bone === bone ).center, bind[bone] ) : _a.subVectors( bind[to], bind[bone] )
					const rest = restOf( move.rest, joint ).clone()
					if ( blend ) rest.add( restOf( move.rest, blend ) )
					rests[index].setFromUnitVectors( from.normalize(), rest.normalize() )
				} )
			}
			const lift = performer.pose()
			const { turns, hips } = performer
			BONES.forEach( ( { bone, joint, blend }, index ) => {
				const world = blend ? _q.slerpQuaternions( turns[JOINT[joint]], turns[JOINT[blend]], 0.5 ) : turns[JOINT[joint]]
				turn[bone].multiplyQuaternions( world, rests[index] )
			} )
			place.pelvis.set( hips.x * scale, 0, hips.y * scale )
			for ( const [name, parent] of CHAIN ) follow( name, parent, bind, place, turn )
			// The lowest point of each foot: its ellipsoid's reach downward, turned with the foot.
			let lowest = Infinity
			for ( const foot of feet ) {
				const e = _m.makeRotationFromQuaternion( turn[foot.bone] ).multiply( foot.axes ).elements
				const ex = e[1] * foot.radii.x
				const ey = e[5] * foot.radii.y
				const ez = e[9] * foot.radii.z
				const reach = Math.sqrt( ex * ex + ey * ey + ez * ez ) * 0.93
				const center = _a.subVectors( foot.center, bind[foot.bone] ).applyQuaternion( turn[foot.bone] ).add( place[foot.bone] )
				lowest = Math.min( lowest, center.y - reach )
			}
			const rise = lift * scale - lowest
			for ( const name in place ) place[name].y += rise
		},
	}
}

// A joint carried by its parent bone: where the bind pose put it, turned with the parent.
function follow( name, parent, bind, place, turn ) {
	place[name].subVectors( bind[name], bind[parent] ).applyQuaternion( turn[parent] ).add( place[parent] )
}

// The three top rows of an affine matrix, each as a vec4.
function writeRows( matrix, target, offset ) {
	const e = matrix.elements
	for ( let row = 0; row < 3; row++ ) {
		target[offset + row * 4] = e[row]
		target[offset + row * 4 + 1] = e[row + 4]
		target[offset + row * 4 + 2] = e[row + 8]
		target[offset + row * 4 + 3] = e[row + 12]
	}
}

/**
 * Plants `count` strands of `points` points on the body, in the rest pose. Hair leaves the
 * skin at a slant and falls the way of its volume's `flow`; nearby strands gather into
 * wavy locks that share a tone. Returns the rest curves (`homes`, and `rests` with the bone
 * of each point in w), the skin's normal at each root with its bone, each strand's volume
 * and length, and where it sits in the coat (see paintStrand).
 */
export function plantFur( dancer, count, points, length ) {
	const { volumes } = dancer
	const total = volumes.reduce( ( sum, volume ) => sum + volume.area, 0 )
	const homes = new Float32Array( count * points * 3 )
	const rests = new Float32Array( count * points * 4 )
	const roots = new Float32Array( count * 4 )
	const ties = new Float32Array( count * 4 )
	const marks = new Float32Array( count * 4 )
	const locks = new Map()
	const root = new Vector3()
	const normal = new Vector3()
	const unit = new Vector3()
	const curve = Array.from( { length: points }, () => new Vector3() )

	let planted = 0
	for ( let attempt = 0; planted < count && attempt < count * 40; attempt++ ) {
		// A volume by its area, then a spot on it by the area there.
		let pick = random() * total
		let index = 0
		while ( pick > volumes[index].area && index < volumes.length - 1 ) pick -= volumes[index++].area
		const volume = volumes[index]
		do unit.set( random( -1, 1 ), random( -1, 1 ), random( -1, 1 ) )
		while ( unit.lengthSq() > 1 || unit.lengthSq() < 0.01 )
		unit.normalize()
		const { x: a, y: b, z: c } = volume.radii
		const sx = b * c * unit.x
		const sy = a * c * unit.y
		const sz = a * b * unit.z
		const stretch = Math.sqrt( sx * sx + sy * sy + sz * sz ) / Math.max( b * c, a * c, a * b )
		if ( random() > stretch ) continue
		root.set( unit.x, unit.y, unit.z ).applyMatrix4( volume.toSurface )
		normal.set( unit.x / a, unit.y / b, unit.z / c ).transformDirection( volume.axes )

		// Not inside another volume, not under the floor.
		if ( root.y < 0.012 ) continue
		if ( volumes.some( other => other !== volume && _a.copy( root ).applyMatrix4( other.toUnit ).lengthSq() < 0.97 ) ) continue

		// Nearby strands on one volume make a lock: the first one planted leads it.
		const cell = `${index}:${Math.round( root.x / 0.08 )}:${Math.round( root.y / 0.08 )}:${Math.round( root.z / 0.08 )}`
		let lock = locks.get( cell )
		const leads = !lock
		if ( leads ) {
			lock = { tone: random(), accent: random(), length: random( 0.75, 1.2 ), phase: random( 0, Math.PI * 2 ), waves: random( 1, 2.2 ), root: root.clone(), curve: null }
			locks.set( cell, lock )
		}

		const isLimb = LIMBS.test( volume.name )
		const furScale = isLimb ? Math.max( volume.fur, LIMB_FUR ) : volume.fur
		const strandLength = length * furScale * lock.length * random( 0.55, 1.2 )
		growStrand( curve, root, normal, volume.flow, strandLength, lock )
		if ( leads ) lock.curve = curve.map( point => point.clone() )
		else {
			// Toward its tip a strand gathers on its lock's lead.
			for ( let i = 1; i < points; i++ ) {
				const t = i / ( points - 1 )
				curve[i].lerp( _a.copy( lock.curve[i] ).add( _b.subVectors( root, lock.curve[0] ).multiplyScalar( 1 - t ) ), 0.55 * t * t )
			}
		}
		if ( isLimb ) {
			for ( let i = 1; i < points; i++ ) curve[i].addScaledVector( normal, LIMB_LIFT * ( i / ( points - 1 ) ) )
		}

		// Radial exposure inside the lock (0.72..1).
		const dist = leads ? 0.05 : root.distanceTo( lock.root )
		const exposure = Math.max( 0.72, clamp01( 0.74 + 0.26 * clamp01( dist / 0.085 ) * random( 0.9, 1.1 ) ) )

		for ( let i = 0; i < points; i++ ) {
			const p = planted * points + i
			homes.set( [curve[i].x, curve[i].y, curve[i].z], p * 3 )
			rests.set( [curve[i].x, curve[i].y, curve[i].z, volume.slot], p * 4 )
		}
		roots.set( [normal.x, normal.y, normal.z, volume.slot], planted * 4 )
		ties.set( [index, strandLength, 0, 0], planted * 4 )
		paintStrand( marks, planted, lock, volume, root, exposure )
		planted++
	}
	return { count: planted, homes, rests, roots, ties, marks }
}

// The rest curve of one strand: out of the skin at a slant, then falling.
function growStrand( curve, root, normal, flow, length, lock ) {
	const fall = _a.set( ...( flow ?? [0, -1, 0] ) ).normalize()
	const along = fall.clone().addScaledVector( normal, -fall.dot( normal ) )
	if ( along.lengthSq() < 0.02 ) along.copy( fall )
	along.normalize()
	// On top of a shoulder or the head, hair lies down over the skin before it falls.
	const lift = 0.6 - 0.35 * Math.max( 0, normal.y )
	const start = normal.clone().multiplyScalar( lift ).addScaledVector( along, 0.8 ).normalize()
	const end = fall.clone().addScaledVector( normal, 0.16 ).normalize()
	const side = new Vector3().crossVectors( normal, start ).normalize()
	const step = length / ( curve.length - 1 )
	const direction = new Vector3()
	curve[0].copy( root )
	for ( let i = 1; i < curve.length; i++ ) {
		const t = i / ( curve.length - 1 )
		direction.copy( start ).lerp( end, smooth( Math.min( 1, t * 1.3 ) ) ).normalize()
		curve[i].copy( curve[i - 1] ).addScaledVector( direction, step )
	}
	// A slow wave across the strand, the same for the whole lock.
	for ( let i = 1; i < curve.length; i++ ) {
		const t = i / ( curve.length - 1 )
		curve[i].addScaledVector( side, Math.sin( t * Math.PI * lock.waves + lock.phase ) * length * 0.1 * t )
	}
}

const clamp01 = value => Math.min( 1, Math.max( 0, value ) )
const smooth = t => t * t * ( 3 - 2 * t )

/**
 * Where a strand sits in the coat, which the shader turns into colours that can change while
 * it dances: how far along the coat's ramp of tones (broad zones of the body lean one way or
 * the other, each lock a little more, each hair a little more again), how dark (the hands and
 * the feet), its lock's chance of the accent colour, and its lock-core exposure / flyaway flag.
 */
function paintStrand( marks, strand, lock, volume, root, exposure ) {
	const zone = Math.sin( root.x * 2.1 + root.y * 1.3 ) * Math.sin( root.z * 2.7 - root.y * 1.7 + 0.8 ) + Math.sin( root.y * 4.3 + root.x * 0.7 ) * 0.4
	const at = clamp01( 0.44 + zone * 0.26 + ( lock.tone - 0.5 ) * 0.38 + random( -0.1, 0.1 ) )
	marks.set( [at, volume.dark ?? 0, lock.accent, exposure], strand * 4 )
}
