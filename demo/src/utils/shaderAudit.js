/**
 * `?shaderaudit`: the pipelines a page builds once it plays. A pipeline built during a frame holds that
 * frame while the GPU process compiles it, so a demo should build them all while it loads: in `init()`,
 * and in the frames after it until one builds none. Each pipeline built later warns with its material,
 * object and pass, and `window.__shaders.report()` lists them by frame, with the frame's script time,
 * the longest time between frames around it and, on WebGPU, the wait for the GPU to finish it. One
 * built outside the renderer's loop (a demo's `update` runs on a rAF of its own, an event handler, a
 * timer) counts against the frame after it, marked `outside`. A pipeline compiled by `compileAsync()`
 * is a warm-up: it compiles away from the frames and never warns. Debug only: it wraps private methods
 * of three's `renderer._pipelines`.
 */

// Frames after `init()` before a page counts as playing, even while it keeps building pipelines.
const SETTLE_FRAMES = 120

/** `?shaderaudit`, unless `=off`, `=0` or `=false`. */
export function isShaderAuditEnabled( search = globalThis.location?.search ?? '' ) {
	const params = new URLSearchParams( search )
	return params.has( 'shaderaudit' ) && !['off', '0', 'false'].includes( params.get( 'shaderaudit' ).toLowerCase() )
}

const nameOf = value => value?.name || value?.type || '?'
const round = ms => Math.round( ms * 10 ) / 10

// Where a render object draws: the canvas, or a render target with its MRT outputs and samples.
function passOf( context ) {
	const target = context?.renderTarget
	if ( !target ) return 'canvas'
	const outputs = context.mrt ? `[${Object.keys( context.mrt.outputNodes ).join( '+' )}]` : ''
	return `${target.texture?.name || 'target'}${outputs}${target.samples > 1 ? ` x${target.samples}` : ''}`
}

/**
 * Audits `renderer` from now on and returns the audit, also `window.__shaders`, or null when
 * `?shaderaudit` is off. With `stage`, the page loads while `stage.initializing` is true (a demo's
 * `init()`); without, it loads until its first frame that builds no pipeline.
 */
export function installShaderAudit( renderer, {
	stage = null,
	search = globalThis.location?.search ?? '',
	scope = globalThis,
	warn = true,
	now = () => performance.now(),
} = {} ) {
	const pipelines = renderer?._pipelines
	if ( !isShaderAuditEnabled( search ) || typeof pipelines?._getRenderPipeline !== 'function' ) return null
	if ( scope.__shaders?.renderer === renderer ) return scope.__shaders

	const { _getRenderPipeline, _getComputePipeline, _releasePipeline } = pipelines
	const setAnimationLoop = renderer.setAnimationLoop
	// What dispose() puts back: an own method, or the class's by removing the wrapper.
	const wrapped = [[pipelines, '_getRenderPipeline'], [pipelines, '_getComputePipeline'], [pipelines, '_releasePipeline'], [renderer, 'setAnimationLoop']]
		.map( ( [target, name] ) => ( { target, name, method: target[name], own: Object.hasOwn( target, name ) } ) )
	const entries = []
	const entryOf = new WeakMap()
	// The frames that built pipelines mid-play, in order.
	const hitches = []
	let phase = 'loading'
	// The frame after which the page settles into playing, -1 while it loads.
	let settleFrame = -1
	let lastBuildFrame = -1
	// Whether the loop is running a frame, and whether pipelines were built since the last one.
	let inFrame = false
	let builtBetween = false
	// The hitch of the frame running, the one waiting for the next frame (built between frames), and
	// the last frame's until the next starts; when the last frame started.
	let current = null
	let next = null
	let previous = null
	let lastStart = null

	// Resolves `hitch.gpuMs` once the GPU has run what was submitted so far, compiles included.
	const waitForGPU = hitch => {
		const queue = renderer.backend?.isWebGPUBackend ? renderer.backend.device?.queue : null
		const submitted = now()
		queue?.onSubmittedWorkDone().then( () => {
			hitch.gpuMs = round( now() - submitted )
		} )
	}

	const record = ( pipeline, kind, label, object, pass, warmup, newShaders ) => {
		const frame = renderer.info.frame
		const entry = { kind, label, object, pass, phase: warmup ? 'warmup' : phase, frame, route: scope.location?.pathname ?? '', at: Math.round( now() ), newShaders, released: false }
		entries.push( entry )
		entryOf.set( pipeline, entry )
		if ( warmup ) return
		if ( inFrame ) lastBuildFrame = frame
		else builtBetween = true
		if ( phase !== 'playing' ) return
		let hitch = inFrame ? current : next
		if ( !hitch ) {
			hitch = { frame: inFrame ? frame : null, route: entry.route, outside: !inFrame, ms: null, gapMs: null, gpuMs: null, pipelines: [] }
			hitches.push( hitch )
			if ( inFrame ) current = hitch
			else next = hitch
		}
		hitch.pipelines.push( object ? `${label} (${object}, ${pass})` : `${label} (${pass})` )
		if ( warn ) console.warn( `[shaderaudit] pipeline built mid-play ${inFrame ? `in frame ${frame}` : 'between frames'}: ${label}`, { kind, object, pass, newShaders } )
	}

	// Called by three only for a pipeline it has not cached; `promises` is set within compileAsync().
	pipelines._getRenderPipeline = function ( renderObject, stageVertex, stageFragment, cacheKey, promises ) {
		const newShaders = Number( stageVertex.usedTimes === 0 ) + Number( stageFragment.usedTimes === 0 )
		const pipeline = _getRenderPipeline.call( this, renderObject, stageVertex, stageFragment, cacheKey, promises )
		if ( !entryOf.has( pipeline ) ) record( pipeline, 'render', nameOf( renderObject.material ), nameOf( renderObject.object ), passOf( renderObject.context ), Boolean( promises ), newShaders )
		return pipeline
	}
	pipelines._getComputePipeline = function ( computeNode, stageCompute, cacheKey, bindings, promises ) {
		const newShaders = Number( stageCompute.usedTimes === 0 )
		const pipeline = _getComputePipeline.call( this, computeNode, stageCompute, cacheKey, bindings, promises )
		if ( !entryOf.has( pipeline ) ) record( pipeline, 'compute', computeNode.name || `compute #${computeNode.id}`, '', 'compute', Boolean( promises ), newShaders )
		return pipeline
	}
	pipelines._releasePipeline = function ( pipeline ) {
		const entry = entryOf.get( pipeline )
		if ( entry ) entry.released = true
		entryOf.delete( pipeline )
		return _releasePipeline.call( this, pipeline )
	}

	// Each frame of the loop: its script time, and whether the page has settled.
	const endFrame = ( frame, start, ms ) => {
		if ( current ) {
			current.ms = round( ms )
			previous = { hitch: current, start }
			waitForGPU( current )
			current = null
		}
		if ( phase === 'loading' && settleFrame >= 0 && frame > settleFrame && ( lastBuildFrame < frame || frame - settleFrame >= SETTLE_FRAMES ) ) {
			phase = 'playing'
		}
	}
	const timed = callback => function ( time, xrFrame ) {
		const frame = renderer.info.frame
		const start = now()
		if ( previous ) {
			previous.hitch.gapMs = Math.max( previous.hitch.gapMs ?? 0, round( start - previous.start ) )
			previous = null
		}
		// What was built since the last frame shows in this one, after the time it held the page.
		if ( builtBetween ) {
			lastBuildFrame = frame
			builtBetween = false
		}
		if ( next ) {
			current = next
			next = null
			current.frame = frame
			if ( lastStart !== null ) current.gapMs = round( start - lastStart )
		}
		lastStart = start
		inFrame = true
		try {
			return callback.call( this, time, xrFrame )
		} finally {
			inFrame = false
			endFrame( frame, start, now() - start )
		}
	}
	renderer.setAnimationLoop = function ( callback ) {
		return setAnimationLoop.call( this, callback ? timed( callback ) : callback )
	}

	const markLoading = () => {
		phase = 'loading'
		settleFrame = -1
	}
	const settle = () => {
		if ( phase === 'loading' && settleFrame < 0 ) settleFrame = renderer.info.frame
	}
	let initializing = Boolean( stage?.initializing )
	if ( stage ) {
		Object.defineProperty( stage, 'initializing', {
			configurable: true,
			enumerable: true,
			get: () => initializing,
			set: value => {
				if ( value && !initializing ) markLoading()
				if ( !value && initializing ) settle()
				initializing = value
			},
		} )
	}
	if ( !initializing ) settle()

	const audit = {
		renderer,
		get phase() {
			return phase
		},
		/** What was built, by phase; the frames that built pipelines mid-play; every pipeline built. */
		report() {
			const count = which => entries.filter( entry => entry.phase === which ).length
			return {
				phase,
				built: { loading: count( 'loading' ), warmup: count( 'warmup' ), playing: count( 'playing' ) },
				hitches: hitches.map( hitch => ( { ...hitch, pipelines: [...hitch.pipelines] } ) ),
				entries: entries.map( entry => ( { ...entry } ) ),
			}
		},
		/** Forgets what was built so far. */
		reset() {
			entries.length = 0
			hitches.length = 0
			current = next = previous = null
		},
		markLoading,
		settle,
		dispose() {
			for ( const { target, name, method, own } of wrapped ) {
				if ( own ) target[name] = method
				else delete target[name]
			}
			if ( stage ) Object.defineProperty( stage, 'initializing', { configurable: true, enumerable: true, writable: true, value: initializing } )
			if ( scope.__shaders === audit ) delete scope.__shaders
		},
	}
	scope.__shaders = audit
	return audit
}
