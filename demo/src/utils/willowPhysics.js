/**
 * Withe physics of the Willow demo: time-corrected Verlet integration in moving air, then a
 * position-based constraint pass, written twice. The WebGPU solver is a compute shader;
 * stepRopesCpu() mirrors it line for line for the WebGL2 fallback, which hands its points to
 * the vertex shader in a float texture. createRopeStepper() runs either one at a fixed
 * ceiling on the step size. windAt() is the one wind every part of the scene bends to.
 */
import { cos, dot, float, Fn, fract, If, instanceIndex, inverseSqrt, ivec2, length, Loop, max, min, sin, smoothstep, storage, textureLoad, uniform, vec3, vec4 } from 'three/tsl'
import { DataTexture, FloatType, MathUtils, RGBAFormat, StorageBufferAttribute, Vector3 } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile } from '@/makio/utils/detect'
import { MOUND } from '@/utils/willowTree'

export const POINTS_PER_ROPE = 14

// Two steps per frame at 60 Hz, one at 120 Hz; mobile runs one substep at 60 Hz.
const MAX_STEP_DT = isMobile ? 1 / 58 : 1 / 110
const MAX_SUBSTEPS = isMobile ? 2 : 4
const FRAME_DT_SMOOTHING = 0.15

// A leafy withe weighs little: the air carries it along at this rate, and gravity pulls it back.
const AIR_DRAG = 1.5
const GRAVITY = -11
const MAX_POINT_SPEED = 16
const GROUND = MOUND + 0.06

// The wind blows this way: a steady breeze, with gusts rolling downwind as long wavy fronts.
export const WIND = new Vector3( 0.93, 0, 0.37 ).normalize()
const ACROSS = new Vector3( -WIND.z, 0, WIND.x )
const BREEZE = 0.5
const GUST = 3.3
const EDDIES = 0.85
// Turns a rope's link length, the one number that differs from rope to rope, into a phase.
const FLUTTER_SEED = 913

const CONSTRAINT_ITERATIONS = 5
const MIN_BEND_RATIO = 1.9
const BEND_STIFFNESS = 0.25

// The pointer drags the air around its ray along with it; a click blows it away from the ray.
export const WAKE_RADIUS = 2.2
const WAKE_PULL = 0.9
const SHOCK_RADIUS = 6
const SHOCK_SPEED = 16
const SHOCK_DECAY = 3.5

const _point = new Vector3()

/** What both solvers read each substep. WindPointer and the stepper write these, `wind` is the slider. */
export const createRopeUniforms = () => ( {
	time: uniform( 0 ),
	wind: uniform( 1 ),
	velocityScale: uniform( 1 ),
	flowScale: uniform( 0 ),
	accelerationScale: uniform( 0 ),
	maxStepDisplacement: uniform( 0.1 ),
	rayOrigin: uniform( new Vector3( 0, 0, 20 ) ),
	rayDir: uniform( new Vector3( 0, 0, -1 ) ),
	pointerVelocity: uniform( new Vector3() ),
	pointerEngage: uniform( 0 ),
	shockOrigin: uniform( new Vector3( 0, 0, 20 ) ),
	shockDir: uniform( new Vector3( 0, 0, -1 ) ),
	shock: uniform( 0 ),
} )

/** How hard it gusts at a point, 0 to 1: fronts that roll downwind, between lulls. */
export const gustAt = ( point, time ) => {
	const along = dot( point, WIND )
	const across = dot( point, ACROSS )
	const front = sin( along.mul( 0.27 ).sub( time.mul( 0.9 ) ).add( sin( across.mul( 0.21 ).add( time.mul( 0.13 ) ) ).mul( 1.3 ) ) )
	const lull = sin( time.mul( 0.23 ).add( across.mul( 0.05 ) ) ).mul( 0.5 ).add( 0.5 )
	return smoothstep( -0.2, 1, front ).mul( lull.mul( 0.55 ).add( 0.45 ) )
}

/** The speed of the air along WIND at a point: grass, leaves and withes all read this. */
export const windAt = ( point, sim ) => gustAt( point, sim.time ).mul( GUST ).add( BREEZE ).mul( sim.wind )

const gustCpu = ( x, z, time ) => {
	const along = x * WIND.x + z * WIND.z
	const across = x * ACROSS.x + z * ACROSS.z
	const front = Math.sin( along * 0.27 - time * 0.9 + Math.sin( across * 0.21 + time * 0.13 ) * 1.3 )
	const lull = Math.sin( time * 0.23 + across * 0.05 ) * 0.5 + 0.5
	return MathUtils.smoothstep( front, -0.2, 1 ) * ( lull * 0.55 + 0.45 )
}

/** Every withe hanging straight down from its anchor. Points are `x, y, z, 1`, rope after rope. */
export function seedRopes( anchors ) {
	const positions = new Float32Array( anchors.length * POINTS_PER_ROPE ).fill( 1 )

	for ( let rope = 0; rope < anchors.length / 4; rope++ ) {
		for ( let point = 0; point < POINTS_PER_ROPE; point++ ) {
			_point.fromArray( anchors, rope * 4 )
			_point.y -= point * anchors[rope * 4 + 3]
			_point.toArray( positions, ( rope * POINTS_PER_ROPE + point ) * 4 )
		}
	}
	return { positions, previous: positions.slice(), anchors }
}

// From the nearest point of a ray to `point`.
const fromRay = ( point, origin, direction ) => {
	const toPoint = point.sub( origin ).toVar()
	return toPoint.sub( direction.mul( max( dot( toPoint, direction ), 0 ) ) )
}

function projectGpuLink( positions, baseOffset, aPoint, span, targetLength, stiffness, aWeight, bWeight, compressOnly = false ) {
	const aIndex = baseOffset.add( aPoint ).toUint().toVar()
	const bIndex = aIndex.add( span ).toUint().toVar()
	const a = positions.element( aIndex ).xyz.toVar()
	const b = positions.element( bIndex ).xyz.toVar()
	const delta = b.sub( a ).toVar()
	const distSq = max( dot( delta, delta ), 1e-8 ).toVar()
	const invDist = inverseSqrt( distSq ).toVar()
	const distance = distSq.mul( invDist )
	const error = distance.sub( targetLength )
	const correction = delta.mul( ( compressOnly ? min( error, 0 ) : error ).mul( invDist ).mul( stiffness ) ).toVar()

	positions.element( aIndex ).assign( vec4( a.add( correction.mul( aWeight ) ), 1 ) )
	positions.element( bIndex ).assign( vec4( b.sub( correction.mul( bWeight ) ), 1 ) )
}

function projectCpuLink( positions, basePoint, aPoint, span, targetLength, stiffness, aWeight, bWeight, compressOnly = false ) {
	const aOffset = ( basePoint + aPoint ) * 4
	const bOffset = aOffset + span * 4
	const deltaX = positions[bOffset] - positions[aOffset]
	const deltaY = positions[bOffset + 1] - positions[aOffset + 1]
	const deltaZ = positions[bOffset + 2] - positions[aOffset + 2]
	// Not Math.hypot(): it is about twice as slow, and this runs 320,000 times a frame.
	const distance = Math.max( Math.sqrt( deltaX * deltaX + deltaY * deltaY + deltaZ * deltaZ ), 0.0001 )
	const error = compressOnly ? Math.min( distance - targetLength, 0 ) : distance - targetLength
	const correction = error / distance * stiffness

	positions[aOffset] += deltaX * correction * aWeight
	positions[aOffset + 1] += deltaY * correction * aWeight
	positions[aOffset + 2] += deltaZ * correction * aWeight
	positions[bOffset] -= deltaX * correction * bWeight
	positions[bOffset + 1] -= deltaY * correction * bWeight
	positions[bOffset + 2] -= deltaZ * correction * bWeight
}

/**
 * Returns `solve()`, which advances every rope one substep, and `pointAt( rope, point )`,
 * the TSL node of one point's position for MeshLine's hooks.
 */
export function createRopeSolver( ropes, sim ) {
	const ropeCount = ropes.anchors.length / 4

	// WebGL2: the CPU moves the points, and a float texture carries them to the vertex shader.
	if ( !stage3d.isWebGPU ) {
		const texture = stage3d.own( new DataTexture( ropes.positions, POINTS_PER_ROPE, ropeCount, RGBAFormat, FloatType ) )
		return {
			passes: null,
			solve() {
				stepRopesCpu( ropes, sim )
				texture.needsUpdate = true
			},
			pointAt: ( rope, point ) => textureLoad( texture, ivec2( point, rope ) ).xyz,
		}
	}

	// WebGPU: a compute shader moves the points, and the vertex shader reads the same storage buffer.
	const pointCount = ropeCount * POINTS_PER_ROPE
	const positions = storage( stage3d.own( new StorageBufferAttribute( ropes.positions, 4 ) ), 'vec4', pointCount )
	const prevPositions = storage( stage3d.own( new StorageBufferAttribute( ropes.previous, 4 ) ), 'vec4', pointCount )
	const anchors = storage( stage3d.own( new StorageBufferAttribute( ropes.anchors, 4 ) ), 'vec4', ropeCount ).toReadOnly()

	const computeNode = stage3d.own( Fn( () => {
		const baseOffset = float( instanceIndex ).mul( POINTS_PER_ROPE ).toVar()
		const anchor = anchors.element( instanceIndex ).toVar()
		const linkLength = anchor.w.toVar()
		const flutter = fract( linkLength.mul( FLUTTER_SEED ) ).mul( Math.PI * 2 ).toVar()

		// 1. Time-corrected Verlet integration, dragged toward the speed of the air. The root stays on its limb.
		Loop( { start: 1, end: POINTS_PER_ROPE, name: 'point' }, ( { point } ) => {
			const idx = baseOffset.add( float( point ) ).toUint().toVar()
			const cur = positions.element( idx ).xyz.toVar()
			const prev = prevPositions.element( idx ).xyz.toVar()
			const rawVel = cur.sub( prev ).mul( sim.velocityScale ).toVar()
			const speed = max( length( rawVel ), 0.0001 ).toVar()
			const velocity = rawVel.mul( min( sim.maxStepDisplacement.div( speed ), 1 ) ).toVar()

			// Each rope meets the eddies at its own phase, so neighbours never wave in step.
			const eddy = cur.mul( 1.3 ).add( flutter ).toVar()
			const churn = sim.time.mul( 1.1 )
			const eddies = vec3(
				sin( eddy.z.sub( churn ) ).add( cos( eddy.y.add( churn ) ) ),
				sin( eddy.x.add( churn ) ).add( cos( eddy.z.sub( churn ) ) ).mul( 0.4 ),
				sin( eddy.y.sub( churn ) ).add( cos( eddy.x.add( churn ) ) ),
			).mul( gustAt( cur, sim.time ).mul( 0.7 ).add( 0.3 ) ).mul( sim.wind ).mul( EDDIES )

			const flow = vec3( WIND ).mul( windAt( cur, sim ) ).add( eddies ).toVar()
			If( sim.pointerEngage.greaterThan( 0 ), () => {
				const offPointer = fromRay( cur, sim.rayOrigin, sim.rayDir ).toVar()
				const wake = smoothstep( 0, WAKE_RADIUS, length( offPointer ) ).oneMinus().mul( sim.pointerEngage )
				flow.addAssign( sim.pointerVelocity.mul( wake.mul( WAKE_PULL ) ) )
			} )
			If( sim.shock.greaterThan( 0 ), () => {
				const offShock = fromRay( cur, sim.shockOrigin, sim.shockDir ).toVar()
				const shockDistSq = max( dot( offShock, offShock ), 1e-8 ).toVar()
				const invShockDist = inverseSqrt( shockDistSq ).toVar()
				const shockDist = shockDistSq.mul( invShockDist )
				const blast = smoothstep( 0, SHOCK_RADIUS, shockDist ).oneMinus().mul( sim.shock ).mul( SHOCK_SPEED )
				flow.addAssign( offShock.mul( invShockDist.mul( blast ) ) )
			} )

			const next = cur.add( velocity ).add( flow.mul( sim.flowScale ) ).add( vec3( 0, GRAVITY, 0 ).mul( sim.accelerationScale ) ).toVar()
			prevPositions.element( idx ).assign( vec4( cur, 1 ) )
			positions.element( idx ).assign( vec4( next.x, max( next.y, GROUND ), next.z, 1 ) )
		} )

		// 2. Gauss-Seidel passes from the root down: links keep their length, and no joint folds shut.
		Loop( { start: 0, end: CONSTRAINT_ITERATIONS, name: 'iteration' }, () => {
			Loop( { start: 0, end: POINTS_PER_ROPE - 1, name: 'link' }, ( { link } ) => {
				const aPoint = float( link ).toVar()
				const isAnchor = aPoint.equal( 0 )
				projectGpuLink( positions, baseOffset, aPoint, 1, linkLength, 1, isAnchor.select( 0, 0.5 ), isAnchor.select( 1, 0.5 ) )
			} )

			Loop( { start: 0, end: POINTS_PER_ROPE - 2, name: 'bend' }, ( { bend } ) => {
				const aPoint = float( bend ).toVar()
				const isAnchor = aPoint.equal( 0 )
				projectGpuLink( positions, baseOffset, aPoint, 2, linkLength.mul( MIN_BEND_RATIO ), BEND_STIFFNESS, isAnchor.select( 0, 0.5 ), isAnchor.select( 1, 0.5 ), true )
			} )
		} )
	} )().compute( ropeCount ) )

	return {
		passes: [computeNode],
		solve: () => stage3d.renderer.compute( computeNode ),
		pointAt: ( rope, point ) => positions.element( rope.mul( POINTS_PER_ROPE ).add( point ).toUint() ).xyz,
	}
}

/** One substep of the WebGL2 fallback, mirroring the compute shader above. */
export function stepRopesCpu( { positions, previous, anchors }, sim ) {
	const rayOrigin = sim.rayOrigin.value
	const rayDir = sim.rayDir.value
	const pointerVelocity = sim.pointerVelocity.value
	const wakePull = sim.pointerEngage.value * WAKE_PULL
	const shockOrigin = sim.shockOrigin.value
	const shockDir = sim.shockDir.value
	const shock = sim.shock.value * SHOCK_SPEED
	const wind = sim.wind.value
	const velocityScale = sim.velocityScale.value
	const flowScale = sim.flowScale.value
	const fall = GRAVITY * sim.accelerationScale.value
	const maxStepDisp = sim.maxStepDisplacement.value
	const time = sim.time.value
	const churn = time * 1.1

	for ( let rope = 0; rope < anchors.length / 4; rope++ ) {
		const basePoint = rope * POINTS_PER_ROPE
		const linkLength = anchors[rope * 4 + 3]
		const flutter = ( linkLength * FLUTTER_SEED % 1 ) * Math.PI * 2

		// 1. Time-corrected Verlet integration, dragged toward the speed of the air.
		for ( let pointIndex = 1; pointIndex < POINTS_PER_ROPE; pointIndex++ ) {
			const offset = ( basePoint + pointIndex ) * 4
			const x = positions[offset]
			const y = positions[offset + 1]
			const z = positions[offset + 2]

			let velocityX = ( x - previous[offset] ) * velocityScale
			let velocityY = ( y - previous[offset + 1] ) * velocityScale
			let velocityZ = ( z - previous[offset + 2] ) * velocityScale
			const speed = Math.max( Math.sqrt( velocityX * velocityX + velocityY * velocityY + velocityZ * velocityZ ), 0.0001 )
			const clampFactor = Math.min( maxStepDisp / speed, 1 )
			velocityX *= clampFactor
			velocityY *= clampFactor
			velocityZ *= clampFactor

			const gust = gustCpu( x, z, time )
			const blown = ( gust * GUST + BREEZE ) * wind
			const swirl = ( gust * 0.7 + 0.3 ) * wind * EDDIES
			const eddyX = x * 1.3 + flutter
			const eddyY = y * 1.3 + flutter
			const eddyZ = z * 1.3 + flutter
			let flowX = WIND.x * blown + ( Math.sin( eddyZ - churn ) + Math.cos( eddyY + churn ) ) * swirl
			let flowY = ( Math.sin( eddyX + churn ) + Math.cos( eddyZ - churn ) ) * 0.4 * swirl
			let flowZ = WIND.z * blown + ( Math.sin( eddyY - churn ) + Math.cos( eddyX + churn ) ) * swirl

			if ( wakePull > 0 ) {
				_point.set( x, y, z ).sub( rayOrigin )
				_point.addScaledVector( rayDir, -Math.max( _point.dot( rayDir ), 0 ) )
				const wake = ( 1 - MathUtils.smoothstep( _point.length(), 0, WAKE_RADIUS ) ) * wakePull
				flowX += pointerVelocity.x * wake
				flowY += pointerVelocity.y * wake
				flowZ += pointerVelocity.z * wake
			}
			if ( shock > 0 ) {
				_point.set( x, y, z ).sub( shockOrigin )
				_point.addScaledVector( shockDir, -Math.max( _point.dot( shockDir ), 0 ) )
				const shockDist = Math.max( _point.length(), 0.0001 )
				const blast = ( 1 - MathUtils.smoothstep( shockDist, 0, SHOCK_RADIUS ) ) * shock / shockDist
				flowX += _point.x * blast
				flowY += _point.y * blast
				flowZ += _point.z * blast
			}

			previous[offset] = x
			previous[offset + 1] = y
			previous[offset + 2] = z
			positions[offset] = x + velocityX + flowX * flowScale
			positions[offset + 1] = Math.max( y + velocityY + flowY * flowScale + fall, GROUND )
			positions[offset + 2] = z + velocityZ + flowZ * flowScale
		}

		// 2. Gauss-Seidel passes from the root down.
		for ( let iteration = 0; iteration < CONSTRAINT_ITERATIONS; iteration++ ) {
			for ( let link = 0; link < POINTS_PER_ROPE - 1; link++ ) {
				projectCpuLink( positions, basePoint, link, 1, linkLength, 1, link === 0 ? 0 : 0.5, link === 0 ? 1 : 0.5 )
			}
			for ( let bend = 0; bend < POINTS_PER_ROPE - 2; bend++ ) {
				projectCpuLink( positions, basePoint, bend, 2, linkLength * MIN_BEND_RATIO, BEND_STIFFNESS, bend === 0 ? 0 : 0.5, bend === 0 ? 1 : 0.5, true )
			}
		}
	}
}

/** Returns `advance( frameDt )`, which runs `step()` once per substep with time-corrected scales. */
export function createRopeStepper( sim, pointer, step ) {
	let smoothFrameDt = 1 / 60
	let lastStepDt = MAX_STEP_DT

	return frameDt => {
		smoothFrameDt += ( frameDt - smoothFrameDt ) * FRAME_DT_SMOOTHING
		const steps = MathUtils.clamp( Math.ceil( smoothFrameDt / MAX_STEP_DT ), 1, MAX_SUBSTEPS )
		const stepDt = smoothFrameDt / steps
		for ( let substep = 0; substep < steps; substep++ ) {
			const kept = Math.exp( -AIR_DRAG * stepDt )
			sim.velocityScale.value = stepDt / lastStepDt * kept
			sim.flowScale.value = ( 1 - kept ) * stepDt
			sim.accelerationScale.value = stepDt * ( stepDt + lastStepDt ) * 0.5
			sim.maxStepDisplacement.value = MAX_POINT_SPEED * stepDt
			lastStepDt = stepDt
			pointer.sweepRay( ( substep + 1 ) / steps )
			sim.time.value += stepDt
			step( substep === steps - 1 )
			sim.shock.value *= Math.exp( -SHOCK_DECAY * stepDt )
			if ( sim.shock.value < 0.0001 ) sim.shock.value = 0
		}
		pointer.endSweep()
	}
}
