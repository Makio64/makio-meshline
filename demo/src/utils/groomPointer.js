/** Turns the pointer into a comb on the mascot's fur: where it touches, and how it moves. */
import { Matrix4, Raycaster, Vector2, Vector3 } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { onDown, onLeave, onMove, onUp } from '@/makio/utils/input/mouse'

import { BODY_CENTER, BODY_RADII } from './groomBody'

// The comb runs through the fur about half way up the hairs.
const FUR_DEPTH = 0.16
const MAX_SPEED = 7

const _raycaster = new Raycaster()
const _inverse = new Matrix4()
const _hit = new Vector3()
const _moved = new Vector3()
const _radii = new Vector3( BODY_RADII[0] * 1.06 + FUR_DEPTH, BODY_RADII[1] + FUR_DEPTH, BODY_RADII[2] * 1.06 + FUR_DEPTH )
const _center = new Vector3( ...BODY_CENTER )

export const coarsePointer = matchMedia( '(pointer: coarse)' )

export class CombPointer {
	/** Pointer on the page, from -1 to 1, y up. */
	screen = new Vector2()
	isOnPage = false
	/** Over the fur right now. */
	isTouching = false
	wasTouching = false
	/** In the mascot's own space, so the comb follows it as it turns, hops, walks and rolls. */
	position = new Vector3( 0, -99, 0 )
	velocity = new Vector3()

	constructor( mascot, control ) {
		this.mascot = mascot
		this.control = control
		stage3d.listen( onMove, this.onMove )
		stage3d.listen( onDown, this.onDown )
		stage3d.listen( onUp, this.onUp )
		stage3d.listen( onLeave, this.onLeave )
	}

	onMove = mouse => {
		this.screen.set( mouse.normalizedX, -mouse.normalizedY )
		this.isOnPage = true
	}

	// A drag that starts on the fur combs it: the camera only turns from a drag beside the mascot.
	onDown = mouse => {
		this.onMove( mouse )
		this.touch()
		this.control.blockThetaMouse = this.control.blockPhiMouse = this.isTouching
	}

	onUp = () => {
		this.control.blockThetaMouse = this.control.blockPhiMouse = false
		if ( coarsePointer.matches ) this.onLeave()
	}

	onLeave = () => {
		this.isOnPage = false
	}

	/** Where the pointer's ray enters the fur, an ellipsoid around the body. */
	touch() {
		this.isTouching = false
		if ( !this.isOnPage ) return

		_raycaster.setFromCamera( this.screen, stage3d.camera )
		const ray = _raycaster.ray.applyMatrix4( _inverse.copy( this.mascot.matrixWorld ).invert() )
		const origin = ray.origin.sub( _center ).divide( _radii )
		const direction = ray.direction.divide( _radii )
		const a = direction.dot( direction )
		const b = origin.dot( direction )
		const inside = b * b - a * ( origin.dot( origin ) - 1 )
		if ( inside < 0 ) return

		const along = ( -b - Math.sqrt( inside ) ) / a
		if ( along < 0 ) return
		_hit.copy( origin ).addScaledVector( direction, along ).multiply( _radii ).add( _center )
		this.isTouching = true
	}

	/** Where the pointer's ray meets the floor, written to `target`. False when it points at the sky. */
	floorPoint( target ) {
		_raycaster.setFromCamera( this.screen, stage3d.camera )
		const { origin, direction } = _raycaster.ray
		if ( direction.y > -0.02 ) return false
		target.copy( origin ).addScaledVector( direction, -origin.y / direction.y )
		return true
	}

	/** How hard the fur is being stroked, from 0 to 1. */
	get stroke() {
		return this.isTouching ? Math.min( 1, this.velocity.length() / 2.2 ) : 0
	}

	update( dt ) {
		this.touch()
		if ( this.isTouching && this.wasTouching ) {
			_moved.subVectors( _hit, this.position ).divideScalar( dt ).clampLength( 0, MAX_SPEED )
		} else {
			_moved.set( 0, 0, 0 )
		}
		this.velocity.lerp( _moved, 1 - Math.exp( -22 * dt ) )
		if ( this.isTouching ) this.position.copy( _hit )
		this.wasTouching = this.isTouching
	}
}
