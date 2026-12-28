/**
 * The dances of Fur Dance: street dance performed by real dancers and motion captured, from
 * the AIST++ dataset (Li, Yang, Ross and Kanazawa, built on the AIST Dance Video Database).
 * AIST++ annotations are licensed by Google LLC under CC BY 4.0. Each clip, converted by
 * scripts/fur-dance/convert_aist.py, holds the world rotation of twenty joints at 30 fps, the
 * path of the hips on the floor and how high the feet leave it, and the tempo of its music.
 */
import { FileLoader, Quaternion, Vector2 } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'

/** The dances, in the order they follow one another. */
export const MOVES = [
	{ id: 'house', label: 'House' },
	{ id: 'waack', label: 'Waack' },
	{ id: 'lock', label: 'Lock' },
	{ id: 'krump', label: 'Krump' },
	{ id: 'la-hiphop', label: 'LA Hip-hop' },
	{ id: 'pop', label: 'Pop' },
	{ id: 'hiphop', label: 'Hip-hop' },
	{ id: 'jazz', label: 'Jazz' },
	{ id: 'ballet-jazz', label: 'Ballet Jazz' },
]

/** The joints of a clip, in order: the SMPL skeleton's, without the hands and the toes. */
export const JOINTS = [
	'pelvis',
	'spine1',
	'spine2',
	'spine3',
	'neck',
	'head',
	'collarL',
	'collarR',
	'shoulderL',
	'shoulderR',
	'elbowL',
	'elbowR',
	'wristL',
	'wristR',
	'hipL',
	'hipR',
	'kneeL',
	'kneeR',
	'ankleL',
	'ankleR'
]
export const JOINT = Object.fromEntries( JOINTS.map( ( name, index ) => [name, index] ) )

/** Downloads a dance; leaving the demo stops the download. */
export async function loadMove( id ) {
	const buffer = await new FileLoader( stage3d.loadingManager() ).setResponseType( 'arraybuffer' ).loadAsync( `/fur-dance/${id}.bin` )
	return decodeMove( id, buffer )
}

function decodeMove( id, buffer ) {
	const view = new DataView( buffer )
	if ( String.fromCharCode( ...new Uint8Array( buffer, 0, 4 ) ) !== 'FDM1' ) throw new Error( `Fur Dance: ${id} is not a dance clip` )
	const joints = view.getUint16( 6, true )
	const frames = view.getUint32( 8, true )
	const fps = view.getFloat32( 12, true )
	const bpm = view.getFloat32( 16, true )
	const firstBeat = view.getFloat32( 20, true )
	const rest = new Float32Array( buffer.slice( 24, 24 + joints * 12 ) )
	const stride = joints * 4 + 3
	const packed = new Int16Array( buffer, 24 + joints * 12, frames * stride )
	const rotations = new Float32Array( frames * joints * 4 )
	const hips = new Float32Array( frames * 2 )
	const rawLift = new Float32Array( frames )
	const lift = new Float32Array( frames )
	for ( let frame = 0; frame < frames; frame++ ) {
		const from = frame * stride
		for ( let i = 0; i < joints * 4; i += 4 ) {
			const x = packed[from + i], y = packed[from + i + 1], z = packed[from + i + 2], w = packed[from + i + 3]
			const scale = 1 / Math.sqrt( x * x + y * y + z * z + w * w )
			const out = frame * joints * 4 + i
			rotations[out] = x * scale
			rotations[out + 1] = y * scale
			rotations[out + 2] = z * scale
			rotations[out + 3] = w * scale
		}
		hips[frame * 2] = packed[from + joints * 4] / 1000
		hips[frame * 2 + 1] = packed[from + joints * 4 + 1] / 1000
		rawLift[frame] = packed[from + joints * 4 + 2] / 1000
	}
	// Subtract local mocap floor drift and small ankle/toe-roll margin so planted feet touch the floor.
	const floorAt = new Float32Array( frames )
	const scratch = []
	for ( let frame = 0; frame < frames; frame++ ) {
		scratch.length = 0
		for ( let j = Math.max( 0, frame - 18 ); j <= Math.min( frames - 1, frame + 18 ); j++ ) scratch.push( rawLift[j] )
		scratch.sort( ( a, b ) => a - b )
		floorAt[frame] = scratch[Math.floor( scratch.length * 0.2 )]
	}
	for ( let frame = 0; frame < frames; frame++ ) {
		let sum = 0
		let count = 0
		for ( let j = Math.max( 0, frame - 10 ); j <= Math.min( frames - 1, frame + 10 ); j++ ) {
			sum += floorAt[j]
			count++
		}
		const over = Math.max( 0, rawLift[frame] - sum / count - 0.035 )
		lift[frame] = over > 0 ? ( over * over ) / ( over + 0.015 ) : 0
	}
	return { id, joints, frames, fps, bpm, firstBeat, duration: ( frames - 1 ) / fps, rest, rotations, hips, lift }
}

const FADE = 0.8 // seconds a dance takes to blend into the next
const RECENTER = 15 // seconds for a dance that started elsewhere to drift back to its own place
// How much slower or faster than its own pace a dance may be played via the speed slider.
const SLOWEST = 0.2
const FASTEST = 2.5
const _a = new Quaternion()
const _b = new Quaternion()
const _hips = new Vector2()

/**
 * Plays the dances one into another. `play( move )` blends into `move` over FADE seconds,
 * from where the dancer stands and on the same beat of the bar; `onEnd()` asks for the next
 * one as a dance comes to its end. `step( delta )` moves time on, `pose()` blends the two
 * dances of a crossfade into `turns` (a world rotation per joint), `hips` (on the floor, in
 * metres) and returns how high the feet leave the floor.
 */
export function createPerformer( onEnd ) {
	const slot = () => ( { move: null, time: 0, offset: new Vector2(), turns: JOINTS.map( () => new Quaternion() ), hips: new Vector2(), lift: 0 } )
	let current = slot()
	let previous = slot()
	let fade = 1
	let rate = 1
	let goal = 1
	let lean = 0 // beats the dance still has to move by, to land on a hit
	let ending = false
	const turns = JOINTS.map( () => new Quaternion() )
	const hips = new Vector2()
	return {
		turns,
		hips,
		get move() {
			return current.move
		},
		/** Where the dance is, in beats of its music: negative before its first beat. */
		get beat() {
			const { move, time } = current
			return move ? ( time - move.firstBeat ) * move.bpm / 60 : 0
		},
		get bpm() {
			return ( current.move?.bpm ?? 120 ) * rate
		},
		/** How far the dance has gone, 0 to 1, as it blends into the next one. */
		get progress() {
			const { move, time } = current
			return move ? Math.min( 1, time / Math.max( move.duration - FADE, 1 ) ) : 0
		},
		/**
		 * How fast the dance is played, 1 being its own pace; gets there smoothly.
		 */
		get pace() {
			return rate
		},
		set pace( value ) {
			goal = Math.min( Math.max( value, SLOWEST ), FASTEST )
		},
		play( move ) {
			const beat = this.beat
			;[previous, current] = [current, previous]
			current.move = move
			// On the same beat of the bar as the dance it leaves, from its first beat on.
			current.time = previous.move ? move.firstBeat + ( beat - Math.floor( beat ) ) * 60 / move.bpm : 0
			// From where the dancer stands: the new dance's path starts at its hips.
			samplePose( move, current.time, current.turns, _hips )
			current.offset.copy( previous.move ? hips : _hips ).sub( _hips )
			fade = previous.move ? 0 : 1
			ending = false
		},
		/** Moves the dance by a fraction of a beat, at once. */
		nudge( beats ) {
			if ( current.move ) current.time = Math.max( 0, current.time + beats * 60 / current.move.bpm )
		},
		/** Leans the dance toward a hit of the music: its nearest beat moves part of the way there, over a moment. */
		land() {
			const off = this.beat - Math.round( this.beat )
			lean = -off * 0.5
		},
		step( delta ) {
			rate += ( goal - rate ) * ( 1 - Math.exp( -12 * delta ) )
			const part = lean * ( 1 - Math.exp( -8 * delta ) )
			lean -= part
			this.nudge( part )
			if ( current.move ) {
				current.time += delta * rate
				current.offset.multiplyScalar( Math.exp( -delta / RECENTER ) )
			}
			if ( previous.move ) {
				previous.time += delta * rate
				previous.offset.multiplyScalar( Math.exp( -delta / RECENTER ) )
			}
			fade = Math.min( 1, fade + delta / FADE )
			if ( fade >= 1 ) previous.move = null
			if ( current.move && !ending && current.time > current.move.duration - FADE ) {
				ending = true
				onEnd( current.move )
			}
		},
		pose() {
			if ( current.move ) current.lift = samplePose( current.move, current.time, current.turns, current.hips.set( 0, 0 ) )
			current.hips.add( current.offset )
			if ( previous.move ) previous.lift = samplePose( previous.move, previous.time, previous.turns, previous.hips.set( 0, 0 ) )
			previous.hips.add( previous.offset )
			// Eased, so the old dance lets go softly and the new one takes over softly.
			const t = fade * fade * ( 3 - 2 * fade )
			if ( t >= 1 || !previous.move ) {
				for ( let joint = 0; joint < turns.length; joint++ ) turns[joint].copy( current.turns[joint] )
				hips.copy( current.hips )
				return current.lift
			}
			for ( let joint = 0; joint < turns.length; joint++ ) turns[joint].slerpQuaternions( previous.turns[joint], current.turns[joint], t )
			hips.lerpVectors( previous.hips, current.hips, t )
			return previous.lift + ( current.lift - previous.lift ) * t
		},
	}
}

/**
 * The pose of `move` at `time` seconds, between its two nearest frames: each joint's world
 * rotation into `turns`, the hips on the floor into `hips` (x, z in metres), and how high the
 * lowest foot is, returned.
 */
export function samplePose( move, time, turns, hips ) {
	const at = Math.min( Math.max( time * move.fps, 0 ), move.frames - 1 )
	const frame = Math.min( Math.floor( at ), move.frames - 2 )
	const t = at - frame
	const { joints, rotations } = move
	for ( let joint = 0; joint < joints; joint++ ) {
		_a.fromArray( rotations, ( frame * joints + joint ) * 4 )
		_b.fromArray( rotations, ( ( frame + 1 ) * joints + joint ) * 4 )
		turns[joint].slerpQuaternions( _a, _b, t )
	}
	hips.set( lerp( move.hips[frame * 2], move.hips[frame * 2 + 2], t ), lerp( move.hips[frame * 2 + 1], move.hips[frame * 2 + 3], t ) )
	return lerp( move.lift[frame], move.lift[frame + 1], t )
}

const lerp = ( a, b, t ) => a + ( b - a ) * t
