/**
 * A camera that films a dancer like a music video: shots that cut on the bar, or when the
 * music hits, each a slow move from one place to another around the dancer, held by hand. A
 * hit also punches the lens in.
 *
 * Places are `[angle, distance, height]`: the angle around the dancer from the front of the
 * stage, in radians, the distance from it, and the camera's height above the floor.
 */
import { MathUtils, Vector3 } from 'three/webgpu'

import { random } from '@/makio/utils/random'

const SHOTS = [
	// Wide, drifting across the front.
	{ from: [-0.45, 10.5, 2.1], to: [0.35, 9.4, 2.5], look: 1.6, fov: 30, roll: 0, shake: 0.25 },
	// Low and close, looking up at it.
	{ from: [0.35, 6.4, 0.32], to: [0.12, 5.1, 0.45], look: 2.2, fov: 40, roll: 0, shake: 0.45 },
	// Close on the head and the shoulders, by hand.
	{ from: [0.2, 3.7, 2.9], to: [-0.2, 3.3, 2.8], look: 2.55, fov: 34, roll: 0.03, shake: 0.5 },
	// Down at the feet and their reflection, tracking sideways.
	{ from: [1.15, 4.6, 0.28], to: [0.55, 4.2, 0.34], look: 0.55, fov: 36, roll: 0, shake: 0.5 },
	// From above, craning down.
	{ from: [-0.8, 4.8, 8.2], to: [0.25, 5.6, 6.6], look: 1.2, fov: 36, roll: 0, shake: 0.2 },
	// Tilted, from the side.
	{ from: [-1.3, 7.2, 1.5], to: [-0.95, 6.4, 1.9], look: 1.8, fov: 32, roll: -0.06, shake: 0.4 },
	// Round the back, the studio behind.
	{ from: [2.5, 8.4, 1.2], to: [3.25, 8.2, 1.5], look: 1.9, fov: 30, roll: 0, shake: 0.3 },
	// A fast push in from wide.
	{ from: [0, 11, 1.7], to: [0.05, 6.2, 2], look: 1.9, fov: 30, roll: 0, shake: 0.35, ease: 'out' },
]

const LONGEST = 9 // seconds a shot held for the music lasts, when no hit cuts it

const _from = new Vector3()
const _to = new Vector3()
const _at = new Vector3()

export function createClipCamera( camera ) {
	let shot = null
	let index = -1
	let start = 0
	let length = 4
	let time = 0
	let began = 0
	const place = ( out, [angle, distance, height], center ) => out.set( center.x + Math.sin( angle ) * distance, height, center.z + Math.cos( angle ) * distance )
	return {
		/** Cuts to another shot, for 4 or 8 beats. */
		cut( beat ) {
			let next
			do next = Math.floor( random( 0, SHOTS.length ) )
			while ( next === index )
			index = next
			shot = SHOTS[index]
			start = beat
			began = time
			length = random() < 0.65 ? 4 : 8
		},
		/** Seconds since the last cut. */
		get age() {
			return shot ? time - began : Infinity
		},
		/** True once the shot has run `beats`. */
		ran( beat, beats ) {
			return !shot || beat - start >= beats
		},
		/**
		 * Films `center` at `beat` of the dance; `punch` (0 to 1) pushes the lens in. A shot cuts
		 * by itself at its length, unless it is `held` for the music to cut: then only once it
		 * has lasted LONGEST seconds.
		 */
		update( beat, center, punch, delta, held = false ) {
			time += delta
			if ( !shot || ( held ? time - began >= LONGEST : beat - start >= length ) ) this.cut( beat )
			const progress = MathUtils.clamp( ( beat - start ) / length, 0, 1 )
			const t = shot.ease === 'out' ? 1 - ( 1 - progress ) ** 3 : progress * progress * ( 3 - 2 * progress )
			place( _from, shot.from, center )
			place( _to, shot.to, center )
			camera.position.lerpVectors( _from, _to, t )
			// A hand holding it: gentle low-frequency sways in three directions.
			const hand = shot.shake * 0.035
			camera.position.x += ( Math.sin( time * 1.3 ) + Math.sin( time * 2.9 + 1 ) * 0.5 ) * hand
			camera.position.y += ( Math.sin( time * 1.7 + 2 ) + Math.sin( time * 3.7 ) * 0.4 ) * hand * 0.7
			camera.position.z += Math.sin( time * 1.1 + 4 ) * hand
			camera.up.set( 0, 1, 0 )
			camera.lookAt( _at.set( center.x, shot.look, center.z ) )
			camera.rotateZ( shot.roll + Math.sin( time * 0.9 ) * hand * 0.2 )
			camera.fov = shot.fov * ( 1 - Math.min( 0.035, punch * 0.03 ) )
			camera.updateProjectionMatrix()
		},
	}
}
