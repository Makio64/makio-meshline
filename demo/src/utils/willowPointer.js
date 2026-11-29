/** Turns the mouse into what the rope solvers read: a swept world-space ray, a fading stir of the air, and taps. */
import { Plane, Raycaster, Vector2, Vector3 } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { onDown, onLeave, onMove, onUp } from '@/makio/utils/input/mouse'
import { createTapRipples } from '@/utils/willowRipple'

const POINTER_VELOCITY_DECAY = 6
const POINTER_ENGAGE_DECAY = 3
const MAX_POINTER_SPEED = 18

const _pointerNDC = new Vector2()
const _pointerWorld = new Vector3()
const _pointerVelocityTarget = new Vector3()
const _planeNormal = new Vector3()
const _interactionPlane = new Plane()
const _raycaster = new Raycaster()

export const coarsePointer = matchMedia( '(pointer: coarse)' )

export class WindPointer {
	rayOriginFrom = new Vector3( 0, 0, 20 )
	rayOriginTarget = new Vector3( 0, 0, 20 )
	rayDirFrom = new Vector3( 0, 0, -1 )
	rayDirTarget = new Vector3( 0, 0, -1 )
	lastPointerWorld = new Vector3()
	lastPointerTime = 0
	hasPointerPosition = false
	downScreenPos = new Vector2()
	pointerDragged = false
	tapRipple = createTapRipples()

	/** `onTap( rayOrigin, rayDirection )` runs on a click or tap that was not an orbit drag. */
	constructor( sim, control, onTap ) {
		this.sim = sim
		this.control = control
		this.onTap = onTap
		stage3d.listen( onMove, this.onPointerMove )
		stage3d.listen( onDown, this.onPointerDown )
		stage3d.listen( onUp, this.onPointerUp )
		stage3d.listen( onLeave, this.onPointerLeave )
	}

	refreshPointerRay( trackVelocity ) {
		stage3d.camera.getWorldDirection( _planeNormal )
		_interactionPlane.setFromNormalAndCoplanarPoint( _planeNormal, this.control.target )

		_raycaster.setFromCamera( _pointerNDC, stage3d.camera )
		const { ray } = _raycaster
		ray.intersectPlane( _interactionPlane, _pointerWorld )

		const now = performance.now()
		const elapsed = ( now - this.lastPointerTime ) * 0.001
		const isOrbiting = this.control.isDown && this.pointerDragged

		if ( trackVelocity && !isOrbiting && this.hasPointerPosition && elapsed > 0 && elapsed < 0.12 ) {
			const pointerVelocity = this.sim.pointerVelocity.value
			_pointerVelocityTarget.subVectors( _pointerWorld, this.lastPointerWorld ).divideScalar( elapsed ).clampLength( 0, MAX_POINTER_SPEED )
			pointerVelocity.lerp( _pointerVelocityTarget, 0.45 )
			const speedFactor = Math.min( 1, pointerVelocity.length() / 1.6 )
			this.sim.pointerEngage.value = Math.max( this.sim.pointerEngage.value, speedFactor )
		}

		this.lastPointerWorld.copy( _pointerWorld )
		this.lastPointerTime = now
		if ( !this.hasPointerPosition ) {
			this.rayOriginFrom.copy( ray.origin )
			this.rayDirFrom.copy( ray.direction )
		}
		this.hasPointerPosition = true
		this.rayOriginTarget.copy( ray.origin )
		this.rayDirTarget.copy( ray.direction )
	}

	tap( mouseData ) {
		_pointerNDC.set( mouseData.normalizedX, -mouseData.normalizedY )
		this.refreshPointerRay( false )

		const { ray } = _raycaster
		this.sim.shockOrigin.value.copy( ray.origin )
		this.sim.shockDir.value.copy( ray.direction )
		this.sim.shock.value = 1
		this.tapRipple( mouseData.x, mouseData.y )
		this.onTap( ray.origin, ray.direction )
	}

	onPointerMove = mouseData => {
		if ( this.control.isDown && this.downScreenPos.distanceTo( mouseData ) > 6 ) this.pointerDragged = true
		_pointerNDC.set( mouseData.normalizedX, -mouseData.normalizedY )
		this.refreshPointerRay( true )
	}

	onPointerDown = mouseData => {
		this.downScreenPos.copy( mouseData )
		this.pointerDragged = false
		_pointerNDC.set( mouseData.normalizedX, -mouseData.normalizedY )
		this.refreshPointerRay( false )
	}

	onPointerUp = mouseData => {
		if ( !this.pointerDragged ) this.tap( mouseData )
		this.pointerDragged = false
		if ( coarsePointer.matches ) this.onPointerLeave()
	}

	onPointerLeave = () => {
		this.sim.pointerEngage.value = 0
		this.sim.pointerVelocity.value.set( 0, 0, 0 )
		this.hasPointerPosition = false
	}

	update( frameDt ) {
		const { sim } = this
		if ( this.hasPointerPosition ) this.refreshPointerRay( false )
		sim.pointerVelocity.value.multiplyScalar( Math.exp( -POINTER_VELOCITY_DECAY * frameDt ) )
		if ( this.control.isDown && this.pointerDragged ) {
			sim.pointerEngage.value = 0
			sim.pointerVelocity.value.set( 0, 0, 0 )
		} else {
			sim.pointerEngage.value *= Math.exp( -POINTER_ENGAGE_DECAY * frameDt )
			if ( sim.pointerEngage.value < 0.001 ) sim.pointerEngage.value = 0
		}
	}

	/** Moves the solvers' ray `alpha` of the way from last frame's pose to this frame's. */
	sweepRay( alpha ) {
		this.sim.rayOrigin.value.lerpVectors( this.rayOriginFrom, this.rayOriginTarget, alpha )
		this.sim.rayDir.value.lerpVectors( this.rayDirFrom, this.rayDirTarget, alpha ).normalize()
	}

	endSweep() {
		this.rayOriginFrom.copy( this.rayOriginTarget )
		this.rayDirFrom.copy( this.rayDirTarget )
	}
}
