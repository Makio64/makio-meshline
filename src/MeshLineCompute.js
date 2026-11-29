import { clamp, cos, dot, float, floor, Fn, If, instanceIndex, inverseSqrt, length, Loop, max, min, mix, Return, sin, smoothstep, storage, uint, uniform, vec3 } from 'three/tsl'
import { StorageBufferAttribute, Vector3 } from 'three/webgpu'

import MeshLine from './MeshLine.js'
import { checkHook, hookReadsParam } from './MeshLineNodeMaterial.js'
import { storagePositions } from './positions/storagePositions.js'

const TAU = Math.PI * 2
// Share of each constrained point pulled toward its neighbours' midpoint before
// its spacing is restored. Neighbouring points sample slightly different flow,
// and without this an inextensible curve folds that difference into zigzags.
const BEND_SMOOTHING = 0.12
const FAR_MOUSE = new Vector3( 100000, 100000, 100000 )
const _mouseTarget = new Vector3()

const COMPUTE_MANAGED_KEYS = new Set( [
	'curveCount',
	'pointsPerCurve',
	'curveLength',
	'bounds',
	'damping',
	'curlStrength',
	'flowSpeed',
	'homeStrength',
	'mouseStrength',
	'mouseRadius',
	'audioLevel',
	'depthStrength',
	'textureStrength',
	'mode',
	'stiffness',
	'homes',
	'pinRoots',
	'forceFn',
	'collideFn',
	'mouse',
	'mouseTarget',
	'lines',
	'points',
	'segments',
	'closed',
	'surface',
	'gpuPositionNode',
	'instanceCount',
	'instances',
	'needsPrevious',
	'needsNext',
] )

const COMPUTE_OPTION_ALIASES = {
	count: 'curveCount',
	length: 'curveLength',
}

const _warnedComputeOptions = new Set()

const MODE_VALUES = {
	autonomous: 0,
	follow: 1,
	field: 2,
}

function clampInt( value, min, fallback ) {
	const number = Number( value )
	if ( !Number.isFinite( number ) ) return fallback
	return Math.max( min, Math.floor( number ) )
}

function hash01( value ) {
	const s = Math.sin( value * 127.1 + 311.7 ) * 43758.5453123
	return s - Math.floor( s )
}

// Material and compute-node disposal never free a storage buffer. Three r186
// frees one only through the renderer's attribute map, which also keeps
// renderer.info.memory in step; r187+ also on attribute.dispose().
function releaseStorageAttribute( renderer, attribute ) {
	try {
		renderer?._attributes?.delete?.( attribute )
	} catch {
		// Already released, or its device is gone.
	}
	attribute.dispose?.()
}

function readVector3Like( value, target ) {
	if ( !value ) return target
	if ( Array.isArray( value ) ) {
		target.set( value[0] ?? 0, value[1] ?? 0, value[2] ?? 0 )
		return target
	}
	target.set( value.x ?? 0, value.y ?? 0, value.z ?? 0 )
	return target
}

/**
 * WebGPU-only curve engine that keeps curve point state in storage buffers and
 * renders it through the regular MeshLine ribbon material.
 */
export default class MeshLineCompute extends MeshLine {

	constructor( options = {} ) {
		super()
		this._disposeMeshLine = this.dispose
		this.dispose = this._disposeCompute

		this.type = 'MeshLineCompute'
		this.isMeshLineCompute = true

		this._computeOptions = {
			curveCount: 128,
			pointsPerCurve: 32,
			curveLength: 4,
			bounds: 12,
			damping: 0.94,
			curlStrength: 4,
			flowSpeed: 1,
			homeStrength: 1.4,
			mouseStrength: 8,
			mouseRadius: 5,
			audioLevel: 0,
			depthStrength: 0,
			textureStrength: 0,
			mode: 0,
			stiffness: 1,
		}

		this._time = 0
		this._computeBuilt = false
		this._computeNode = null
		this._distanceComputeNode = null
		this._distanceSampleNode = null
		this._warnedNoCompute = false
		this._storageCount = 0
		this._bufferCurveCount = 0
		this._bufferPointsPerCurve = 0
		this._positionBuffer = null
		this._velocityBuffer = null
		this._baseBuffer = null
		this._seedBuffer = null
		this._distanceBuffer = null
		this._storageRenderer = null
		this._homes = null
		this._forceFn = null
		this._collideFn = null
		this._warnedHomes = false
		this._warnedReach = false

		this._uTime = uniform( 0 )
		this._uDelta = uniform( 1 / 60 )
		this._uMouse = uniform( FAR_MOUSE.clone() )
		this._uBounds = uniform( this._computeOptions.bounds )
		this._uDamping = uniform( this._computeOptions.damping )
		this._uCurlStrength = uniform( this._computeOptions.curlStrength )
		this._uFlowSpeed = uniform( this._computeOptions.flowSpeed )
		this._uHomeStrength = uniform( this._computeOptions.homeStrength )
		this._uMouseStrength = uniform( this._computeOptions.mouseStrength )
		this._uMouseRadius = uniform( this._computeOptions.mouseRadius )
		this._uAudioLevel = uniform( this._computeOptions.audioLevel )
		this._uDepthStrength = uniform( this._computeOptions.depthStrength )
		this._uTextureStrength = uniform( this._computeOptions.textureStrength )
		this._uMode = uniform( this._computeOptions.mode )
		this._uStiffness = uniform( this._computeOptions.stiffness )
		this._uPinRoots = uniform( 0 )

		this._options.frustumCulled = false
		this.configure( options )
	}

	configure( options = {} ) {
		if ( !this._computeOptions ) {
			return super.configure( options )
		}

		const meshOptions = { ...options }
		for ( const key of COMPUTE_MANAGED_KEYS ) delete meshOptions[key]
		for ( const [alias, replacement] of Object.entries( COMPUTE_OPTION_ALIASES ) ) {
			if ( meshOptions[alias] !== undefined ) {
				if ( !_warnedComputeOptions.has( alias ) ) {
					_warnedComputeOptions.add( alias )
					console.warn( `MeshLineCompute: unknown option "${alias}" was ignored. Use "${replacement}".` )
				}
				delete meshOptions[alias]
			}
		}

		if ( options.curveCount !== undefined ) this.curveCount( options.curveCount )
		if ( options.pointsPerCurve !== undefined ) this.pointsPerCurve( options.pointsPerCurve )
		else if ( options.segments !== undefined ) this.pointsPerCurve( options.segments + 1 )
		if ( options.curveLength !== undefined ) this.curveLength( options.curveLength )
		if ( options.bounds !== undefined ) this.bounds( options.bounds )
		if ( options.damping !== undefined ) this.damping( options.damping )
		if ( options.curlStrength !== undefined ) this.curlStrength( options.curlStrength )
		if ( options.flowSpeed !== undefined ) this.flowSpeed( options.flowSpeed )
		if ( options.homeStrength !== undefined ) this.homeStrength( options.homeStrength )
		if ( options.mouseStrength !== undefined ) this.mouseStrength( options.mouseStrength )
		if ( options.mouseRadius !== undefined ) this.mouseRadius( options.mouseRadius )
		if ( options.audioLevel !== undefined ) this.audioLevel( options.audioLevel )
		if ( options.depthStrength !== undefined ) this.depthStrength( options.depthStrength )
		if ( options.textureStrength !== undefined ) this.textureStrength( options.textureStrength )
		if ( options.mode !== undefined ) this.mode( options.mode )
		if ( options.stiffness !== undefined ) this.stiffness( options.stiffness )
		if ( options.pinRoots !== undefined ) this.pinRoots( options.pinRoots )
		if ( options.forceFn !== undefined ) this.forceFn( options.forceFn )
		if ( options.collideFn !== undefined ) this.collideFn( options.collideFn )
		if ( options.homes !== undefined ) this.homes( options.homes )
		if ( options.mouse !== undefined || options.mouseTarget !== undefined ) this.mouse( options.mouse ?? options.mouseTarget )

		super.configure( meshOptions )
		return this
	}

	curveCount( value ) {
		const next = clampInt( value, 1, this._computeOptions.curveCount )
		if ( next !== this._computeOptions.curveCount ) {
			this._computeOptions.curveCount = next
			this._built = false
			this._computeBuilt = false
		}
		return this
	}

	pointsPerCurve( value ) {
		const next = clampInt( value, 2, this._computeOptions.pointsPerCurve )
		if ( next !== this._computeOptions.pointsPerCurve ) {
			this._computeOptions.pointsPerCurve = next
			this._built = false
			this._computeBuilt = false
		}
		return this
	}

	curveLength( value ) {
		this._computeOptions.curveLength = Number.isFinite( value ) ? value : this._computeOptions.curveLength
		this._built = false
		this._computeBuilt = false
		return this
	}

	bounds( value ) {
		this._computeOptions.bounds = Number.isFinite( value ) ? Math.max( 0.001, value ) : this._computeOptions.bounds
		this._uBounds.value = this._computeOptions.bounds
		this._built = false
		this._computeBuilt = false
		return this
	}

	damping( value ) {
		this._computeOptions.damping = Number.isFinite( value ) ? Math.max( 0, Math.min( value, 1 ) ) : this._computeOptions.damping
		this._uDamping.value = this._computeOptions.damping
		return this
	}

	curlStrength( value ) {
		this._computeOptions.curlStrength = Number.isFinite( value ) ? value : this._computeOptions.curlStrength
		this._uCurlStrength.value = this._computeOptions.curlStrength
		return this
	}

	flowSpeed( value ) {
		this._computeOptions.flowSpeed = Number.isFinite( value ) ? value : this._computeOptions.flowSpeed
		this._uFlowSpeed.value = this._computeOptions.flowSpeed
		return this
	}

	homeStrength( value ) {
		this._computeOptions.homeStrength = Number.isFinite( value ) ? value : this._computeOptions.homeStrength
		this._uHomeStrength.value = this._computeOptions.homeStrength
		return this
	}

	mouseStrength( value ) {
		this._computeOptions.mouseStrength = Number.isFinite( value ) ? value : this._computeOptions.mouseStrength
		this._uMouseStrength.value = this._computeOptions.mouseStrength
		return this
	}

	mouseRadius( value ) {
		this._computeOptions.mouseRadius = Number.isFinite( value ) ? Math.max( 0.001, value ) : this._computeOptions.mouseRadius
		this._uMouseRadius.value = this._computeOptions.mouseRadius
		return this
	}

	audioLevel( value ) {
		this._computeOptions.audioLevel = Number.isFinite( value ) ? Math.max( 0, value ) : this._computeOptions.audioLevel
		this._uAudioLevel.value = this._computeOptions.audioLevel
		return this
	}

	depthStrength( value ) {
		this._computeOptions.depthStrength = Number.isFinite( value ) ? value : this._computeOptions.depthStrength
		this._uDepthStrength.value = this._computeOptions.depthStrength
		return this
	}

	textureStrength( value ) {
		this._computeOptions.textureStrength = Number.isFinite( value ) ? value : this._computeOptions.textureStrength
		this._uTextureStrength.value = this._computeOptions.textureStrength
		return this
	}

	mode( value ) {
		const next = typeof value === 'string' ? MODE_VALUES[value] ?? 0 : value
		this._computeOptions.mode = Number.isFinite( next ) ? next : 0
		this._uMode.value = this._computeOptions.mode
		return this
	}

	/**
	 * How strictly each point keeps its home-curve spacing from the point ahead
	 * of it: 1 makes every curve an inextensible streamer dragged by its head,
	 * 0 lets points drift independently.
	 * @param {number} value - Blend in [0, 1]
	 * @returns {this}
	 */
	stiffness( value ) {
		this._computeOptions.stiffness = Number.isFinite( value ) ? Math.max( 0, Math.min( value, 1 ) ) : this._computeOptions.stiffness
		this._uStiffness.value = this._computeOptions.stiffness
		return this
	}

	/**
	 * Rest curves to simulate in place of the generated crown: one flat array of
	 * x, y, z for the `pointsPerCurve` points of every curve, so set
	 * `pointsPerCurve` first. The curve count follows the array. Every curve
	 * springs back to its home and keeps the spacing of its home's points.
	 * Called again with as many values, it moves the homes and lets the curves
	 * spring to them; `reset()` snaps them there.
	 * @param {ArrayLike<number>|null} positions - `null` restores the crown
	 * @returns {this}
	 */
	homes( positions ) {
		if ( positions == null ) {
			if ( this._homes ) {
				this._homes = null
				this._built = false
				this._computeBuilt = false
			}
			return this
		}

		const pointsPerCurve = this._computeOptions.pointsPerCurve
		const curveCount = positions.length / ( pointsPerCurve * 3 )
		if ( !Number.isInteger( curveCount ) || curveCount < 1 ) {
			console.warn( `MeshLineCompute.homes: expected x, y, z for the ${pointsPerCurve} points of every curve, so a multiple of ${pointsPerCurve * 3} values, and got ${positions.length}. Set pointsPerCurve before homes.` )
			return this
		}

		this._homes = positions
		if ( curveCount !== this._computeOptions.curveCount ) {
			this._computeOptions.curveCount = curveCount
			this._built = false
			this._computeBuilt = false
		} else if ( this._computeBuilt && curveCount === this._bufferCurveCount && pointsPerCurve === this._bufferPointsPerCurve ) {
			this._seedStorageArrays( true )
		}
		return this
	}

	/**
	 * Keeps the first point of every curve on its home, for curves that grow
	 * from a surface: fur, grass, tentacles.
	 * @param {boolean} [value=true]
	 * @returns {this}
	 */
	pinRoots( value = true ) {
		this._uPinRoots.value = value ? 1 : 0
		return this
	}

	/**
	 * TSL hook over the force on a point, run for every point each step:
	 * `( force, position, velocity, home, progress, seed ) => vec3`, as a plain
	 * function or a `Fn` that destructures one array. `force` is the built-in
	 * sum (home spring, flow, mouse): return it changed, or a force of your own.
	 * `home` is the point's rest position, `progress` runs from 0 at the root
	 * to 1 at the tip, and `seed` holds four numbers in 0..1: two per curve, one
	 * per point, and the curve's rank. `instanceIndex` is the point's index, so
	 * the curve's is `instanceIndex / pointsPerCurve`. Setting it on a built
	 * line compiles the simulation again and puts the curves back on their homes.
	 * @param {Function|null} fn
	 * @returns {this}
	 */
	forceFn( fn ) {
		const next = fn ?? null
		if ( next !== this._forceFn ) {
			this._forceFn = next
			this._built = false
			this._computeBuilt = false
		}
		return this
	}

	/**
	 * TSL hook over where a point may be: `( position, home, progress ) => vec3`,
	 * as a plain function or a `Fn` that destructures one array. It runs after
	 * each point moves, and again as each curve is pulled back to its length:
	 * return the position moved out of whatever it went into (a floor, a body),
	 * or unchanged. The move is folded into the point's velocity, so the point
	 * stops going that way. A pinned root stays on its home. Setting it on a
	 * built line compiles the simulation again and puts the curves back on their homes.
	 * @param {Function|null} fn
	 * @returns {this}
	 */
	collideFn( fn ) {
		const next = fn ?? null
		if ( next !== this._collideFn ) {
			this._collideFn = next
			this._built = false
			this._computeBuilt = false
		}
		return this
	}

	mouse( value ) {
		readVector3Like( value, _mouseTarget )
		this._uMouse.value.copy( _mouseTarget )
		return this
	}

	clearMouse() {
		this._uMouse.value.copy( FAR_MOUSE )
		return this
	}

	build() {
		if ( this._forceFn ) checkHook( 'forceFn', this._forceFn )
		if ( this._collideFn ) checkHook( 'collideFn', this._collideFn )
		this._ensureComputeStorage()

		const pointsPerCurve = this._computeOptions.pointsPerCurve
		this._options.closed = false
		this._options.segments = pointsPerCurve - 1
		this._options.instanceCount = this._computeOptions.curveCount
		this._options.gpuPositionNode = this._createPositionNode()
		this._options.smoothSharpBends = false
		this._options.frustumCulled = false
		this._options.lines = null
		this._hasExplicitLines = false

		super.build()
		return this
	}

	step( renderer, delta = 1 / 60 ) {
		this.ensureBuilt()

		if ( !renderer || typeof renderer.compute !== 'function' ) {
			if ( !this._warnedNoCompute ) {
				console.warn( 'MeshLineCompute.step: WebGPURenderer.compute() is required. This class is WebGPU-only.' )
				this._warnedNoCompute = true
			}
			return false
		}

		this._storageRenderer = renderer
		const safeDelta = Math.max( 0.0001, Math.min( Number( delta ) || 1 / 60, 1 / 15 ) )
		this._time += safeDelta
		this._uTime.value = this._time
		this._uDelta.value = safeDelta

		renderer.compute( this._computeNode )
		renderer.compute( this._distanceComputeNode )
		return true
	}

	async stepAsync( renderer, delta = 1 / 60 ) {
		this.ensureBuilt()

		if ( renderer?._initialized === false && typeof renderer.init === 'function' ) {
			await renderer.init()
		}

		if ( !renderer || ( typeof renderer.computeAsync !== 'function' && typeof renderer.compute !== 'function' ) ) {
			if ( !this._warnedNoCompute ) {
				console.warn( 'MeshLineCompute.stepAsync: WebGPURenderer.computeAsync() or compute() is required. This class is WebGPU-only.' )
				this._warnedNoCompute = true
			}
			return false
		}

		if ( typeof renderer.computeAsync !== 'function' ) {
			return this.step( renderer, delta )
		}

		this._storageRenderer = renderer
		const safeDelta = Math.max( 0.0001, Math.min( Number( delta ) || 1 / 60, 1 / 15 ) )
		this._time += safeDelta
		this._uTime.value = this._time
		this._uDelta.value = safeDelta

		await renderer.computeAsync( [this._computeNode, this._distanceComputeNode] )
		return true
	}

	async warmupAsync( renderer, camera, scene = this.parent ?? null, { step = false, delta = 1 / 60 } = {} ) {
		await super.warmupAsync( renderer, camera, scene )
		if ( step ) {
			await this.stepAsync( renderer, delta )
		}
		return this
	}

	arcLengthNode( progress ) {
		this._ensureComputeStorage()
		return this._distanceSampleNode( progress )
	}

	reset() {
		if ( !this._positionBuffer ) return this
		this._seedStorageArrays()
		return this
	}

	get positionBuffer() {
		return this._positionBuffer
	}

	get velocityBuffer() {
		return this._velocityBuffer
	}

	get baseBuffer() {
		return this._baseBuffer
	}

	get seedBuffer() {
		return this._seedBuffer
	}

	get distanceBuffer() {
		return this._distanceBuffer
	}

	_ensureComputeStorage() {
		const curveCount = this._computeOptions.curveCount
		const pointsPerCurve = this._computeOptions.pointsPerCurve
		const totalPoints = curveCount * pointsPerCurve
		const changed = !this._positionBuffer || curveCount !== this._bufferCurveCount || pointsPerCurve !== this._bufferPointsPerCurve

		if ( changed ) {
			this._releaseStorage()
			this._positionBuffer = new StorageBufferAttribute( totalPoints, 3 )
			this._velocityBuffer = new StorageBufferAttribute( totalPoints, 3 )
			this._baseBuffer = new StorageBufferAttribute( totalPoints, 4 )
			this._seedBuffer = new StorageBufferAttribute( totalPoints, 4 )
			this._distanceBuffer = new StorageBufferAttribute( totalPoints, 1 )
			this._storageCount = totalPoints
			this._bufferCurveCount = curveCount
			this._bufferPointsPerCurve = pointsPerCurve
		}

		if ( changed || !this._computeBuilt ) {
			this._seedStorageArrays()
			this._disposeComputeNodes()
			this._computeNode = this._createComputeNode()
			this._distanceComputeNode = this._createDistanceComputeNode()
			this._distanceSampleNode = this._createDistanceSampleNode()
			this._computeBuilt = true
		}
	}

	// Homes only count while they fill the storage: pointsPerCurve() or
	// curveCount() called after homes() leaves the crown.
	_hasHomes() {
		if ( !this._homes ) return false
		const { curveCount, pointsPerCurve } = this._computeOptions
		if ( this._homes.length === curveCount * pointsPerCurve * 3 ) return true
		if ( !this._warnedHomes ) {
			console.warn( 'MeshLineCompute: homes no longer hold curveCount × pointsPerCurve points, so the generated crown is used. Call homes() after pointsPerCurve(), and leave the curve count to it.' )
			this._warnedHomes = true
		}
		return false
	}

	// With `keepState` only the homes move: positions and velocities stay as the GPU left them.
	_seedFromHomes( keepState ) {
		const { curveCount, pointsPerCurve, bounds } = this._computeOptions
		const homes = this._homes
		const position = this._positionBuffer.array
		const velocity = this._velocityBuffer.array
		const base = this._baseBuffer.array
		const seed = this._seedBuffer.array
		const distance = this._distanceBuffer.array
		let reach = 0

		for ( let curveIndex = 0; curveIndex < curveCount; curveIndex++ ) {
			const curveRatio = curveCount === 1 ? 0 : curveIndex / ( curveCount - 1 )
			const curveSeed = hash01( curveIndex + 17.3 )
			const phaseRatio = hash01( curveIndex + 91.7 )
			let accumulatedDistance = 0

			for ( let i = 0; i < pointsPerCurve; i++ ) {
				const pointIndex = curveIndex * pointsPerCurve + i
				const p3 = pointIndex * 3
				const p4 = pointIndex * 4
				const x = homes[p3]
				const y = homes[p3 + 1]
				const z = homes[p3 + 2]

				base[p4] = x
				base[p4 + 1] = y
				base[p4 + 2] = z
				base[p4 + 3] = i / ( pointsPerCurve - 1 )
				seed[p4] = curveSeed
				seed[p4 + 1] = phaseRatio
				seed[p4 + 2] = hash01( pointIndex + 73.2 )
				seed[p4 + 3] = curveRatio
				reach = Math.max( reach, Math.abs( x ), Math.abs( y ), Math.abs( z ) )
				if ( keepState ) continue

				position[p3] = x
				position[p3 + 1] = y
				position[p3 + 2] = z
				velocity[p3] = 0
				velocity[p3 + 1] = 0
				velocity[p3 + 2] = 0
				if ( i > 0 ) {
					const dx = x - homes[p3 - 3]
					const dy = y - homes[p3 - 2]
					const dz = z - homes[p3 - 1]
					accumulatedDistance += Math.sqrt( dx * dx + dy * dy + dz * dz )
				}
				distance[pointIndex] = accumulatedDistance
			}
		}

		this._baseBuffer.needsUpdate = true
		this._seedBuffer.needsUpdate = true
		if ( !keepState ) {
			this._positionBuffer.needsUpdate = true
			this._velocityBuffer.needsUpdate = true
			this._distanceBuffer.needsUpdate = true
		}

		if ( reach > bounds && !this._warnedReach ) {
			console.warn( `MeshLineCompute: homes reach ${reach.toFixed( 2 )} from the origin and bounds is ${bounds}, so their points are clamped there. Raise bounds.` )
			this._warnedReach = true
		}
	}

	_seedStorageArrays( keepState = false ) {
		if ( this._hasHomes() ) {
			this._seedFromHomes( keepState )
			return
		}

		const curveCount = this._computeOptions.curveCount
		const pointsPerCurve = this._computeOptions.pointsPerCurve
		const bounds = this._computeOptions.bounds
		const curveLength = this._computeOptions.curveLength
		const position = this._positionBuffer.array
		const velocity = this._velocityBuffer.array
		const base = this._baseBuffer.array
		const seed = this._seedBuffer.array
		const distance = this._distanceBuffer.array

		const pointRatios = new Float32Array( pointsPerCurve )
		const breathings = new Float32Array( pointsPerCurve )
		const pointSin = new Float32Array( pointsPerCurve )
		const pointCos = new Float32Array( pointsPerCurve )
		for ( let i = 0; i < pointsPerCurve; i++ ) {
			const pointRatio = pointsPerCurve === 1 ? 0 : i / ( pointsPerCurve - 1 )
			const pointAngle = pointRatio * TAU
			pointRatios[i] = pointRatio
			breathings[i] = Math.sin( pointRatio * Math.PI )
			pointSin[i] = Math.sin( pointAngle )
			pointCos[i] = Math.cos( pointAngle )
		}

		for ( let curveIndex = 0; curveIndex < curveCount; curveIndex++ ) {
			const curveRatio = curveCount === 1 ? 0 : curveIndex / ( curveCount - 1 )
			const goldenAngle = curveIndex * 2.399963229728653
			const dirX = Math.cos( goldenAngle )
			const dirZ = Math.sin( goldenAngle )
			const tangentX = -dirZ
			const tangentZ = dirX
			const crownRadius = ( 0.05 + Math.sqrt( curveRatio ) * 0.26 ) * bounds
			const crownY = ( ( 1 - curveRatio * 0.82 ) * 0.12 - 0.18 ) * bounds
				+ ( hash01( curveIndex + 8.4 ) - 0.5 ) * bounds * 0.025
			const curveSeed = hash01( curveIndex + 17.3 )
			const phaseRatio = hash01( curveIndex + 91.7 )
			const phase = phaseRatio * TAU
			const sinPhase = Math.sin( phase )
			const cosPhase = Math.cos( phase )
			// Inner tentacles reach mostly upward; outer tentacles splay outward in a dome.
			const radialSplay = ( 0.22 + Math.pow( curveRatio, 0.75 ) * 0.72 ) * curveLength * ( 0.88 + curveSeed * 0.24 )
			const verticalReach = ( 0.92 - curveRatio * 0.38 ) * curveLength * ( 0.88 + ( 1 - curveSeed ) * 0.24 )
			const waveScale = curveLength * ( 0.08 + curveSeed * 0.06 )
			let lastX = 0
			let lastY = 0
			let lastZ = 0
			let accumulatedDistance = 0

			for ( let i = 0; i < pointsPerCurve; i++ ) {
				const pointRatio = pointRatios[i]
				const radialCurve = Math.pow( pointRatio, 1.18 )
				const verticalCurve = Math.sin( pointRatio * Math.PI * 0.58 )
				const sinWave = pointSin[i] * cosPhase + pointCos[i] * sinPhase
				const cosWave = pointCos[i] * cosPhase - pointSin[i] * sinPhase
				const waveEnvelope = pointRatio * ( 0.35 + 0.65 * breathings[i] )
				const radialOffset = radialCurve * radialSplay + sinWave * waveScale * waveEnvelope
				const tangentOffset = cosWave * waveScale * waveEnvelope * 0.75
				const x = dirX * ( crownRadius + radialOffset ) + tangentX * tangentOffset
				const y = crownY + verticalCurve * verticalReach + sinWave * waveScale * 0.35 * pointRatio
				const z = dirZ * ( crownRadius + radialOffset ) + tangentZ * tangentOffset
				const pointIndex = curveIndex * pointsPerCurve + i
				const p3 = pointIndex * 3
				const p4 = pointIndex * 4

				position[p3] = x
				position[p3 + 1] = y
				position[p3 + 2] = z
				velocity[p3] = ( hash01( pointIndex + 11.5 ) - 0.5 ) * 0.08
				velocity[p3 + 1] = ( hash01( pointIndex + 21.5 ) - 0.5 ) * 0.08
				velocity[p3 + 2] = ( hash01( pointIndex + 31.5 ) - 0.5 ) * 0.08
				base[p4] = x
				base[p4 + 1] = y
				base[p4 + 2] = z
				base[p4 + 3] = pointRatio
				seed[p4] = curveSeed
				seed[p4 + 1] = phaseRatio
				seed[p4 + 2] = hash01( pointIndex + 73.2 )
				seed[p4 + 3] = curveRatio

				if ( i > 0 ) {
					const dx = x - lastX
					const dy = y - lastY
					const dz = z - lastZ
					accumulatedDistance += Math.sqrt( dx * dx + dy * dy + dz * dz )
				}
				distance[pointIndex] = accumulatedDistance
				lastX = x
				lastY = y
				lastZ = z
			}
		}

		this._positionBuffer.needsUpdate = true
		this._velocityBuffer.needsUpdate = true
		this._baseBuffer.needsUpdate = true
		this._seedBuffer.needsUpdate = true
		this._distanceBuffer.needsUpdate = true
	}

	_createPositionNode() {
		return storagePositions( this._positionBuffer, { pointsPerLine: this._computeOptions.pointsPerCurve, snap: true } )
	}

	_createDistanceSampleNode() {
		const pointsPerCurve = this._computeOptions.pointsPerCurve
		const storageCount = this._storageCount
		const distances = storage( this._distanceBuffer, 'float', storageCount ).toReadOnly()
		const lastPoint = float( pointsPerCurve - 1 )

		return Fn( ( [progress] ) => {
			const p = clamp( progress, 0, 1 ).mul( lastPoint ).toVar()
			const point0 = floor( p ).toVar()
			const point1 = clamp( point0.add( 1 ), 0, lastPoint ).toVar()
			const mixValue = p.sub( point0 ).toVar()
			const curveOffset = instanceIndex.toUint().mul( uint( pointsPerCurve ) ).toVar()
			const index0 = curveOffset.add( point0.toUint() ).toVar()
			const index1 = curveOffset.add( point1.toUint() ).toVar()

			return mix( distances.element( index0 ), distances.element( index1 ), mixValue )
		} )
	}

	/**
	 * Neighbour constraint and arc length in one pass. One thread walks each curve
	 * head to tail: every point is pulled back to its home-curve spacing from the
	 * already-corrected point ahead of it (follow-the-leader, Gauss-Seidel order),
	 * the correction is folded into its velocity as in position-based dynamics,
	 * and the corrected segment length is accumulated for `arcLengthNode()`.
	 */
	_createDistanceComputeNode() {
		const count = this._storageCount
		const curveCount = this._computeOptions.curveCount
		const pointsPerCurve = this._computeOptions.pointsPerCurve
		const positions = storage( this._positionBuffer, 'vec3', count )
		const velocities = storage( this._velocityBuffer, 'vec3', count )
		const bases = storage( this._baseBuffer, 'vec4', count ).toReadOnly()
		const distances = storage( this._distanceBuffer, 'float', count )
		const lastLocalIndex = uint( pointsPerCurve - 1 )

		return Fn( () => {
			const firstIndex = instanceIndex.toUint().mul( uint( pointsPerCurve ) ).toConst( 'firstDistanceIndex' )
			const accumulatedDistance = float( 0 ).toVar( 'accumulatedDistance' )
			const maxSpeed = max( 0.2, this._uBounds.mul( 0.5 ) ).toConst( 'constraintMaxSpeed' )
			const inverseDelta = float( 1 ).div( this._uDelta ).toConst( 'constraintInverseDelta' )
			const smoothFactor = this._uStiffness.mul( BEND_SMOOTHING ).toConst( 'constraintSmoothFactor' )
			distances.element( firstIndex ).assign( accumulatedDistance )
			const point0 = positions.element( firstIndex ).toVar( 'distancePoint0' )
			const point1 = positions.element( firstIndex.add( uint( 1 ) ) ).toVar( 'distancePoint1' )
			const base0 = bases.element( firstIndex ).xyz.toVar( 'distanceBase0' )

			Loop( pointsPerCurve - 1, ( { i } ) => {
				const stepIndex = i.toUint()
				const index1 = firstIndex.add( stepIndex ).add( uint( 1 ) ).toConst( 'distanceIndex1' )
				const index2 = firstIndex.add( min( stepIndex.add( uint( 2 ) ), lastLocalIndex ) )
				const point2 = positions.element( index2 ).toConst( 'distancePoint2' )
				const base1Entry = bases.element( index1 ).toConst( 'distanceBase1Entry' )
				const base1 = base1Entry.xyz
				const restLength = length( base1.sub( base0 ) )
				const midpoint = point0.add( point2 ).mul( 0.5 )
				const smoothed = mix( point1, midpoint, smoothFactor )
				const offset = smoothed.sub( point0 ).toConst( 'constraintOffset' )
				const offsetSq = dot( offset, offset )
				const invOffsetLen = inverseSqrt( max( offsetSq, 1e-12 ) ).toConst( 'constraintInvOffsetLength' )
				const rawOffsetLength = offsetSq.mul( invOffsetLen ).toConst( 'constraintOffsetLength' )
				const correctedLength = mix( rawOffsetLength, restLength, this._uStiffness ).toConst( 'constraintLength' )
				const corrected = point0.add(
					offset.mul( correctedLength.mul( invOffsetLen ) )
				).toVar( 'constraintPoint' )
				// A collision may move the point: the segment is then as long as it ends up.
				let segmentLength = correctedLength
				if ( this._collideFn ) {
					corrected.assign( this._collideFn( corrected, base1, base1Entry.w ) )
					segmentLength = length( corrected.sub( point0 ) ).toConst( 'constraintSegmentLength' )
				}
				const velocity = velocities.element( index1 )
				velocity.assign( clamp(
					velocity.add( corrected.sub( point1 ).mul( inverseDelta ) ),
					vec3( maxSpeed.negate() ),
					vec3( maxSpeed )
				) )
				positions.element( index1 ).assign( corrected )
				accumulatedDistance.addAssign( segmentLength )
				distances.element( index1 ).assign( accumulatedDistance )
				point0.assign( corrected )
				point1.assign( point2 )
				base0.assign( base1 )
			} )
		} )().compute( curveCount )
	}

	_createComputeNode() {
		const count = this._storageCount
		const positions = storage( this._positionBuffer, 'vec3', count )
		const velocities = storage( this._velocityBuffer, 'vec3', count )
		const bases = storage( this._baseBuffer, 'vec4', count ).toReadOnly()
		const seeds = storage( this._seedBuffer, 'vec4', count ).toReadOnly()

		const position = positions.element( instanceIndex )
		const velocity = velocities.element( instanceIndex )
		const base = bases.element( instanceIndex )
		const seed = seeds.element( instanceIndex )

		return Fn( () => {
			const pointProgress = base.w.toConst( 'pointProgress' )
			// A pinned root goes back on its home before computing forces, so a curve grown from a surface stays planted.
			If( this._uPinRoots.greaterThan( 0.5 ).and( pointProgress.lessThanEqual( 0 ) ), () => {
				position.assign( base.xyz )
				velocity.assign( vec3( 0 ) )
				Return()
			} )

			const defaultForce = Fn( () => {
				const mode = this._uMode.toConst( 'mode' )
				const autonomousWeight = float( 1 ).sub( clamp( mode.abs(), 0, 1 ) ).toConst( 'autonomousWeight' )
				const followWeight = float( 1 ).sub( clamp( mode.sub( 1 ).abs(), 0, 1 ) ).toConst( 'followWeight' )
				const fieldWeight = float( 1 ).sub( clamp( mode.sub( 2 ).abs(), 0, 1 ) ).toConst( 'fieldWeight' )

				// Wave phase propagates outward from root (pointProgress = 0) to tip (pointProgress = 1).
				const phase = seed.x.mul( TAU ).add( this._uTime.mul( this._uFlowSpeed ).mul( 1.65 ) ).sub( pointProgress.mul( 3.2 ) ).toConst( 'phase' )
				const curveOffset = vec3( seed.y, seed.x, seed.w ).mul( 4.1 ).toConst( 'curveOffset' )
				const local = position.mul( 0.11 ).add( curveOffset ).toConst( 'local' )
				const curl = vec3(
					sin( local.y.add( phase ) ).add( cos( local.z.mul( 1.5 ).sub( phase.mul( 0.75 ) ) ) ),
					sin( local.z.add( phase.mul( 1.13 ) ) ).sub( cos( local.x.mul( 1.35 ).add( phase.mul( 0.45 ) ) ) ).mul( 0.75 ),
					sin( local.x.sub( phase.mul( 0.85 ) ) ).add( cos( local.y.mul( 1.7 ).add( phase ) ) )
				).toConst( 'curl' )
				const swirlTangent = vec3( position.z.negate(), sin( phase ).mul( this._uBounds ).mul( 0.08 ), position.x ).toConst( 'swirlTangent' )
				const swirlDir = swirlTangent.mul( inverseSqrt( max( dot( swirlTangent, swirlTangent ), 1e-6 ) ) ).toConst( 'swirlDir' )
				const flow = curl.add( swirlDir.mul( fieldWeight.mul( 2.1 ).add( autonomousWeight.mul( 0.22 ) ) ) ).toConst( 'flow' )

				// Root-anchored breathing posture in autonomous/field modes; free-swimming in follow mode.
				const breathPhase = this._uTime.mul( this._uFlowSpeed ).mul( 1.25 ).sub( seed.w.mul( 2.4 ) ).add( seed.y.mul( TAU ) ).toConst( 'breathPhase' )
				const breath = sin( breathPhase ).mul( pointProgress ).mul( 0.08 ).toConst( 'breath' )
				const homeTarget = vec3(
					base.x.mul( float( 1 ).add( breath ) ),
					base.y.add( breath.mul( this._uBounds ).mul( 0.12 ) ),
					base.z.mul( float( 1 ).add( breath ) )
				).toConst( 'homeTarget' )
				const rootAnchor = float( 1 ).sub( smoothstep( 0, 0.22, pointProgress ) ).toConst( 'rootAnchor' )
				const postureProfile = rootAnchor.mul( 3.2 ).add( float( 1 ).sub( pointProgress.mul( 0.65 ) ).mul( 0.42 ) ).toConst( 'postureProfile' )
				const homeAmount = autonomousWeight.mul( postureProfile )
					.add( fieldWeight.mul( rootAnchor.mul( 2.4 ).add( 0.16 ) ) )
					.add( followWeight.mul( 0.08 ) )
					.toConst( 'homeAmount' )

				// Mobility ramps from the anchored root toward the whip-like tip in rooted modes.
				const tipMobility = smoothstep( 0, 0.18, pointProgress ).mul( pointProgress.mul( 0.65 ).add( 0.8 ) ).add( 0.06 ).toConst( 'tipMobility' )
				const flowMobility = mix( tipMobility, float( 1 ), followWeight ).toConst( 'flowMobility' )
				const headBias = float( 1 ).sub( pointProgress ).mul( 0.85 ).add( 0.15 ).toConst( 'headBias' )
				const audioBoost = this._uAudioLevel.mul( 1.5 ).add( 1 ).toConst( 'audioBoost' )
				const textureBoost = this._uTextureStrength.mul( seed.z.sub( 0.5 ) ).toConst( 'textureBoost' )
				const depthLift = vec3( 0, this._uDepthStrength.mul( pointProgress.sub( 0.5 ) ), 0 ).toConst( 'depthLift' )

				const mouseForce = vec3( 0 ).toVar( 'mouseForce' )
				const toMouse = this._uMouse.sub( position ).toConst( 'toMouse' )
				const mouseDistSq = dot( toMouse, toMouse ).toConst( 'mouseDistSq' )
				const mouseRadiusSq = this._uMouseRadius.mul( this._uMouseRadius )
				If( mouseDistSq.lessThan( mouseRadiusSq ).and( this._uMouseStrength.notEqual( 0 ) ), () => {
					const invMouseDist = inverseSqrt( max( mouseDistSq, 1e-12 ) ).toConst( 'invMouseDist' )
					const mouseDistance = mouseDistSq.mul( invMouseDist ).toConst( 'mouseDistance' )
					const mouseFalloff = float( 1 ).sub( smoothstep( 0, this._uMouseRadius, mouseDistance ) ).toConst( 'mouseFalloff' )
					const mouseDir = toMouse.mul( invMouseDist ).toConst( 'mouseDir' )
					const mouseSwirlRaw = vec3( toMouse.z.negate(), toMouse.y.mul( 0.25 ), toMouse.x ).toConst( 'mouseSwirlRaw' )
					const mouseSwirl = mouseSwirlRaw.mul( inverseSqrt( max( dot( mouseSwirlRaw, mouseSwirlRaw ), 1e-6 ) ) ).toConst( 'mouseSwirl' )
					// Rooted modes part and swirl around the cursor; follow mode attracts and orbits the head.
					const partVector = mouseDir.negate().mul( 0.85 ).add( mouseSwirl.mul( 0.65 ) ).mul( tipMobility ).toConst( 'partVector' )
					const orbitPull = smoothstep( this._uMouseRadius.mul( 0.12 ), this._uMouseRadius.mul( 0.42 ), mouseDistance ).mul( 1.25 ).sub( 0.25 )
					const followVector = mouseDir.mul( orbitPull ).add( mouseSwirl.mul( 0.78 ) ).mul( headBias ).toConst( 'followVector' )
					const mouseDirection = mix( partVector, followVector, followWeight ).toConst( 'mouseDirection' )
					const mouseAmount = followWeight.mul( 1.8 ).add( autonomousWeight.mul( 1.15 ) ).add( fieldWeight.mul( 0.9 ) )
					const mouseScale = mouseFalloff.mul( this._uMouseStrength ).mul( mouseAmount )
					mouseForce.assign( mouseDirection.mul( mouseScale ) )
				} )

				const flowAmount = autonomousWeight.add( fieldWeight.mul( 1.65 ) ).add( followWeight.mul( 0.55 ) ).toConst( 'flowAmount' )
				const homeForce = homeTarget.sub( position ).mul( this._uHomeStrength.mul( homeAmount ) ).toConst( 'homeForce' )
				const flowScale = this._uCurlStrength.mul( flowAmount ).mul( flowMobility ).mul( audioBoost ).add( textureBoost )
					.mul( inverseSqrt( max( dot( flow, flow ), 1e-12 ) ) )
				const flowForce = flow.mul( flowScale ).toConst( 'flowForce' )
				return homeForce.add( flowForce ).add( mouseForce ).add( depthLift )
			} )

			let force
			if ( !this._forceFn ) {
				force = defaultForce().toVar( 'force' )
			} else if ( this._forceFn.shaderNode ) {
				// TSL Fn: pass lazy defaultForce() directly so TSL dead-code eliminates it if unused.
				force = vec3( 0 ).toVar( 'force' )
				force.assign( this._forceFn( defaultForce(), position, velocity, base.xyz, pointProgress, seed ) )
			} else if ( hookReadsParam( this._forceFn, 0 ) ) {
				force = defaultForce().toVar( 'force' )
				force.assign( this._forceFn( force, position, velocity, base.xyz, pointProgress, seed ) )
			} else {
				force = vec3( 0 ).toVar( 'force' )
				force.assign( this._forceFn( vec3( 0 ), position, velocity, base.xyz, pointProgress, seed ) )
			}

			velocity.addAssign( force.mul( this._uDelta ) )
			velocity.mulAssign( this._uDamping )
			const maxSpeed = max( 0.2, this._uBounds.mul( 0.5 ) )
			velocity.assign( clamp( velocity, vec3( maxSpeed.negate() ), vec3( maxSpeed ) ) )
			position.addAssign( velocity.mul( this._uDelta ) )
			position.assign( clamp( position, vec3( this._uBounds.negate() ), vec3( this._uBounds ) ) )
			// A point moved out of what it went into keeps the move as velocity, as in position-based dynamics.
			if ( this._collideFn ) {
				const collided = this._collideFn( position, base.xyz, pointProgress ).toConst( 'collidedPosition' )
				velocity.assign( clamp( velocity.add( collided.sub( position ).div( this._uDelta ) ), vec3( maxSpeed.negate() ), vec3( maxSpeed ) ) )
				position.assign( collided )
			}
		} )().compute( count )
	}

	_onBeforeRender( renderer ) {
		// Render-only use uploads the storage too, so remember who owns it.
		if ( renderer ) this._storageRenderer = renderer
		super._onBeforeRender( renderer )
	}

	_disposeComputeNodes() {
		this._computeNode?.dispose()
		this._distanceComputeNode?.dispose()
		this._computeNode = null
		this._distanceComputeNode = null
	}

	_releaseStorage() {
		for ( const attribute of [this._positionBuffer, this._velocityBuffer, this._baseBuffer, this._seedBuffer, this._distanceBuffer] ) {
			if ( attribute ) releaseStorageAttribute( this._storageRenderer, attribute )
		}
		this._positionBuffer = null
		this._velocityBuffer = null
		this._baseBuffer = null
		this._seedBuffer = null
		this._distanceBuffer = null
	}

	_disposeCompute = () => {
		this._disposeComputeNodes()
		this._distanceSampleNode = null
		this._computeBuilt = false
		this._disposeMeshLine?.()
		this._releaseStorage()
		this._storageRenderer = null
	}
}

export { MeshLineCompute }
