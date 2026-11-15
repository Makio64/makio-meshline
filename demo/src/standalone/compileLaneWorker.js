/**
 * Background WebGPU worker lane used on WebKit/Safari (or via `?lanes=N`) to warm the shared
 * GPU-process pipeline cache from the opposite end (reverse recording order + LIFO live requests)
 * while the main thread compiles forward.
 */
const shaders = new Map()
const bindGroupLayouts = new Map()
const pipelineLayouts = new Map()
const recordedGroupLayouts = new Map()
const recordedPipelineLayouts = new Map()
const queue = []
const seen = new Set()

let device = null
let closed = false
let draining = false
let inFlight = 0

const MAX_IN_FLIGHT = 4

const initPromise = ( async () => {
	try {
		if ( !navigator?.gpu ) return null
		const adapter = await navigator.gpu.requestAdapter()
		if ( !adapter || closed ) return null
		const requiredFeatures = adapter.features ? Array.from( adapter.features ) : []
		let created
		try {
			created = await adapter.requestDevice( requiredFeatures.length ? { requiredFeatures } : undefined )
		} catch {
			created = await adapter.requestDevice()
		}
		if ( closed ) {
			created.destroy?.()
			return null
		}
		device = created
		return device
	} catch {
		return null
	}
} )()

function finishShutdown() {
	if ( !closed || inFlight > 0 ) return
	shaders.clear()
	bindGroupLayouts.clear()
	pipelineLayouts.clear()
	recordedGroupLayouts.clear()
	recordedPipelineLayouts.clear()
	// Destroy only once in-flight compiles have settled: Dawn's D3D12 DeviceBase::Destroy
	// blocks the GPU main thread inside AsyncTaskManager::WaitAllPendingTasks otherwise.
	device?.destroy?.()
	device = null
	self.close()
}

function resolveLayout( layout ) {
	if ( layout === 'auto' || !layout ) return 'auto'
	if ( typeof layout === 'object' && !Array.isArray( layout ) && layout.bindGroupLayouts ) {
		const key = JSON.stringify( layout )
		let cached = recordedPipelineLayouts.get( key )
		if ( !cached ) {
			const groups = layout.bindGroupLayouts.map( entry => {
				const groupKey = JSON.stringify( entry )
				let group = recordedGroupLayouts.get( groupKey )
				if ( !group ) {
					group = device.createBindGroupLayout( entry )
					recordedGroupLayouts.set( groupKey, group )
				}
				return group
			} )
			cached = device.createPipelineLayout( { bindGroupLayouts: groups } )
			recordedPipelineLayouts.set( key, cached )
		}
		return cached
	}
	return pipelineLayouts.get( layout ) ?? 'auto'
}

function hydrateStage( stage, recordedModules ) {
	if ( !stage ) return undefined
	let module = null
	if ( typeof stage.module === 'number' ) {
		module = shaders.get( stage.module )
	} else if ( typeof stage.module?.shader === 'number' && recordedModules ) {
		module = recordedModules.get( stage.module.shader )
	} else if ( typeof stage.shader === 'number' && recordedModules ) {
		module = recordedModules.get( stage.shader )
	} else if ( typeof stage.code === 'string' ) {
		module = device.createShaderModule( { code: stage.code } )
	}
	if ( !module ) return null
	const out = { module }
	if ( stage.entryPoint ) out.entryPoint = stage.entryPoint
	if ( stage.constants ) out.constants = stage.constants
	if ( stage.buffers ) out.buffers = stage.buffers
	if ( stage.targets ) out.targets = stage.targets
	return out
}

async function compileEntry( item ) {
	if ( !device || closed ) return
	device.pushErrorScope?.( 'validation' )
	try {
		const layout = resolveLayout( item.descriptor.layout )
		if ( item.kind === 'compute' ) {
			const compute = hydrateStage( item.descriptor.compute, item.modules )
			if ( !compute ) return
			await device.createComputePipelineAsync( { layout, compute } )
			return
		}
		const vertex = hydrateStage( item.descriptor.vertex, item.modules )
		if ( !vertex ) return
		const descriptor = { layout, vertex }
		if ( item.descriptor.fragment ) {
			const fragment = hydrateStage( item.descriptor.fragment, item.modules )
			if ( !fragment ) return
			descriptor.fragment = fragment
		}
		if ( item.descriptor.primitive ) descriptor.primitive = item.descriptor.primitive
		if ( item.descriptor.depthStencil ) descriptor.depthStencil = item.descriptor.depthStencil
		if ( item.descriptor.multisample ) descriptor.multisample = item.descriptor.multisample
		await device.createRenderPipelineAsync( descriptor )
	} catch {
		// Cache warm-up is best-effort; main-thread compilation owns error reporting.
	} finally {
		device.popErrorScope?.().catch?.( () => {} )
	}
}

function pump() {
	if ( draining || closed || !device ) return
	draining = true
	while ( !closed && inFlight < MAX_IN_FLIGHT && queue.length > 0 ) {
		// Pop LIFO so the worker warms the tail while the main thread compiles the head.
		const item = queue.pop()
		inFlight++
		compileEntry( item ).finally( () => {
			inFlight--
			if ( closed ) {
				finishShutdown()
				return
			}
			pump()
		} )
	}
	draining = false
}

function enqueueRecorded( recording ) {
	if ( !device || closed || !recording?.pipelines?.length ) return
	const recordedModules = new Map()
	const shaderSources = recording.shaders ?? []
	const getRecordedModule = index => {
		if ( !recordedModules.has( index ) && typeof shaderSources[index] === 'string' ) {
			device.pushErrorScope?.( 'validation' )
			try {
				recordedModules.set( index, device.createShaderModule( { code: shaderSources[index] } ) )
			} catch {
				recordedModules.set( index, null )
			} finally {
				device.popErrorScope?.().catch?.( () => {} )
			}
		}
		return recordedModules.get( index ) ?? null
	}
	const lazyModules = {
		get: getRecordedModule,
	}

	// Push 0..N-1 so LIFO pop() compiles N-1..0 (reverse of main thread's 0..N-1).
	for ( let i = 0; i < recording.pipelines.length; i++ ) {
		const raw = recording.pipelines[i]
		const descriptor = raw?.descriptor ?? raw
		if ( !descriptor ) continue
		const key = `rec:${i}`
		if ( seen.has( key ) ) continue
		seen.add( key )
		const kind = descriptor.compute || raw?.kind === 'compute' ? 'compute' : 'render'
		queue.push( { kind, descriptor, modules: lazyModules } )
	}
	pump()
}

self.onmessage = async ( { data } ) => {
	if ( !data || closed ) return
	if ( data.type === 'close' ) {
		closed = true
		queue.length = 0
		finishShutdown()
		return
	}

	const ready = device ?? await initPromise
	if ( !ready || closed ) return

	if ( data.type === 'shader' ) {
		ready.pushErrorScope?.( 'validation' )
		try {
			shaders.set( data.id, ready.createShaderModule( { code: data.code } ) )
		} catch {
			// Ignore unsupported shader features on worker device.
		} finally {
			ready.popErrorScope?.().catch?.( () => {} )
		}
		return
	}

	if ( data.type === 'bgl' ) {
		try {
			bindGroupLayouts.set( data.id, ready.createBindGroupLayout( data.descriptor ) )
		} catch {
			// Ignore non-cloneable or device-specific layout descriptors.
		}
		return
	}

	if ( data.type === 'pl' ) {
		try {
			const layouts = []
			for ( const id of data.bindGroupLayouts ) {
				const bgl = bindGroupLayouts.get( id )
				if ( !bgl ) return
				layouts.push( bgl )
			}
			pipelineLayouts.set( data.id, ready.createPipelineLayout( { bindGroupLayouts: layouts } ) )
		} catch {
			// Fall back to 'auto' if layout mirroring fails.
		}
		return
	}

	if ( data.type === 'preload' ) {
		enqueueRecorded( data.recording )
		return
	}

	if ( data.type === 'compile' ) {
		if ( data.key && seen.has( data.key ) ) return
		if ( data.key ) seen.add( data.key )
		queue.push( { kind: data.kind, descriptor: data.descriptor } )
		pump()
	}
}
