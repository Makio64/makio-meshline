/**
 * WebKit/Safari WebGPU cold-start helpers and cross-browser startup utilities,
 * adapted from ultra-msdf-threejs / ultra-text.
 */

const BUFFER_USAGE_MAP_READ = 0x0001
const BUFFER_USAGE_MAP_WRITE = 0x0002
const BUFFER_USAGE_COPY_DST = 0x0008
const MAX_UNMAPPED_STAGING_BYTES = 16 * 1024 * 1024

/**
 * True on Apple WebKit browsers (desktop & iOS Safari, WKWebView), excluding Chromium
 * and Firefox builds that include "AppleWebKit" in their user-agent string.
 * `?platform=webkit` forces true; `?platform=windows|mac|linux` forces false.
 */
export function isWebKitBrowser(
	nav = globalThis.navigator,
	search = globalThis.location?.search ?? ''
) {
	if ( search ) {
		const override = new URLSearchParams( search ).get( 'platform' )?.toLowerCase()
		if ( override === 'webkit' || override === 'safari' ) return true
		if ( override === 'windows' || override === 'win' || override === 'mac' || override === 'macos' || override === 'linux' ) return false
	}
	const ua = nav?.userAgent ?? ''
	if ( !ua.includes( 'AppleWebKit' ) ) return false
	return !/(Chrome|Chromium|CriOS|Edg|OPR|FxiOS)\//.test( ua )
}

/**
 * Safari 27 can omit `core-features-and-limits`, making Three.js mark the WebGPU backend
 * as compatibility-mode (disabling MSAA and changing generated WGSL away from recorded
 * pipelines). Restore core mode and MSAA sample count on WebKit when WebGPU is active.
 */
export function keepCoreModeOnWebKit(
	renderer,
	samples = 4,
	nav = globalThis.navigator,
	search = globalThis.location?.search ?? ''
) {
	if ( !isWebKitBrowser( nav, search ) ) return false
	const backend = renderer?.backend
	if ( !backend?.isWebGPUBackend || backend._compatibilityMode !== true ) return false
	backend._compatibilityMode = false
	if ( renderer.samples === 0 && samples > 0 ) renderer.samples = samples
	return true
}

/**
 * Resize a Three.js renderer only when pixelRatio, width, or height actually changed.
 * Calling `setSize` with unchanged dimensions drops WebGPU's configured swapchain and
 * stalls behind queued pipeline compilations on WebKit.
 */
export function resizeIfChanged( renderer, state, pixelRatio, width, height ) {
	if ( !renderer || width <= 0 || height <= 0 ) return false
	let changed = false
	if ( state.pixelRatio !== pixelRatio ) {
		state.pixelRatio = pixelRatio
		renderer.setPixelRatio( pixelRatio )
		changed = true
	}
	if ( state.width !== width || state.height !== height ) {
		state.width = width
		state.height = height
		renderer.setSize( width, height )
		changed = true
	}
	return changed
}

/**
 * Install a `MessageChannel`-backed `scheduler.yield()` polyfill on WebKit (or when `?taskyield=on`),
 * where native `scheduler.yield` is absent and `rAF` yields stall in background tabs.
 */
export function yieldByTasks(
	scope = globalThis,
	search = globalThis.location?.search ?? '',
	nav = globalThis.navigator
) {
	const params = new URLSearchParams( search )
	const flag = params.get( 'taskyield' )
	if ( flag === 'off' ) return false
	if ( flag !== 'on' && !isWebKitBrowser( nav, search ) ) return false
	if ( typeof scope.scheduler?.yield === 'function' || typeof scope.MessageChannel !== 'function' ) return false

	const channel = new scope.MessageChannel()
	const pending = []
	channel.port1.onmessage = () => {
		const next = pending.shift()
		if ( pending.length === 0 ) channel.port1.unref?.()
		if ( next ) next()
	}
	channel.port1.unref?.()
	scope.scheduler = {
		...( scope.scheduler ?? {} ),
		yield: () => new Promise( resolve => {
			channel.port1.ref?.()
			pending.push( resolve )
			channel.port2.postMessage( null )
		} ),
	}
	return true
}

/**
 * Yield one macrotask so recorded async pipeline compilations flush to the GPU process
 * and start compiling on background threads before synchronous CPU scene construction runs.
 */
export function yieldStartup( scope = globalThis ) {
	if ( typeof scope.scheduler?.yield === 'function' ) {
		return scope.scheduler.yield()
	}
	if ( typeof scope.MessageChannel === 'function' ) {
		return new Promise( resolve => {
			const channel = new scope.MessageChannel()
			channel.port1.onmessage = () => {
				channel.port1.close?.()
				resolve()
			}
			channel.port2.postMessage( null )
		} )
	}
	return new Promise( resolve => setTimeout( resolve, 0 ) )
}

export function shouldUploadWithoutMapping(
	search = globalThis.location?.search ?? '',
	nav = globalThis.navigator
) {
	const flag = new URLSearchParams( search ).get( 'mapupload' )
	if ( flag === 'on' ) return false
	if ( flag === 'off' ) return true
	return isWebKitBrowser( nav, search )
}

/**
 * Route startup `mappedAtCreation: true` static buffer uploads through unmapped `COPY_DST`
 * buffers + `device.queue.writeBuffer()` on WebKit so `getMappedRange()` never blocks main-thread
 * scene building behind in-flight shader compilations. Call `unwrap()` once startup finishes.
 */
export function uploadWithoutMapping( device, enabled = true ) {
	if ( !enabled || typeof device?.createBuffer !== 'function' || typeof device?.queue?.writeBuffer !== 'function' ) {
		return { unwrap() {} }
	}
	const nativeCreateBuffer = device.createBuffer
	let active = true

	device.createBuffer = function ( descriptor ) {
		if (
			!active ||
			!descriptor?.mappedAtCreation ||
			descriptor.size <= 0 ||
			descriptor.size > MAX_UNMAPPED_STAGING_BYTES ||
			( descriptor.size & 3 ) !== 0 ||
			( descriptor.usage & ( BUFFER_USAGE_MAP_READ | BUFFER_USAGE_MAP_WRITE ) ) !== 0
		) {
			return nativeCreateBuffer.call( this, descriptor )
		}

		const gpuBuffer = nativeCreateBuffer.call( this, {
			...descriptor,
			mappedAtCreation: false,
			usage: descriptor.usage | BUFFER_USAGE_COPY_DST,
		} )
		let staging = new ArrayBuffer( descriptor.size )
		const nativeUnmap = gpuBuffer.unmap.bind( gpuBuffer )
		const nativeDestroy = gpuBuffer.destroy.bind( gpuBuffer )

		gpuBuffer.getMappedRange = ( offset = 0, size = descriptor.size - offset ) => {
			if ( !staging ) throw new Error( 'Buffer is already unmapped.' )
			if ( offset === 0 && size === descriptor.size ) return staging
			throw new RangeError( 'Sub-range getMappedRange is not supported on unmapped startup buffers.' )
		}

		gpuBuffer.unmap = () => {
			if ( staging ) {
				const data = staging
				staging = null
				device.queue.writeBuffer( gpuBuffer, 0, data, 0, data.byteLength )
				return
			}
			nativeUnmap()
		}

		gpuBuffer.destroy = () => {
			staging = null
			nativeDestroy()
		}

		return gpuBuffer
	}

	return {
		unwrap() {
			if ( !active ) return
			active = false
			if ( device.createBuffer !== nativeCreateBuffer ) {
				device.createBuffer = nativeCreateBuffer
			}
		},
	}
}

export function resolveCompileLaneCount(
	search = globalThis.location?.search ?? '',
	nav = globalThis.navigator
) {
	const raw = new URLSearchParams( search ).get( 'lanes' )
	if ( raw !== null ) {
		const parsed = Number.parseInt( raw, 10 )
		return Number.isFinite( parsed ) && parsed > 0 ? Math.min( 4, parsed ) : 0
	}
	if ( !isWebKitBrowser( nav, search ) ) return 0
	// On iOS / low-core WebKit (<= 4 cores), background compile workers contend with Metal and slow startup.
	const ua = nav?.userAgent ?? ''
	const isIOS = /iPad|iPhone|iPod/.test( ua ) || ( ua.includes( 'Macintosh' ) && ( nav?.maxTouchPoints ?? 0 ) > 1 )
	const cores = Number( nav?.hardwareConcurrency ) || 0
	if ( isIOS || ( cores > 0 && cores <= 4 ) ) return 0
	return 1
}

/**
 * Mirror shader modules, layouts, and pipeline descriptors to background WebGPU worker
 * lane(s) on WebKit so Metal's shared GPU-process cache compiles from both ends in parallel.
 */
export function startCompileLanes( device, {
	search = globalThis.location?.search ?? '',
	nav = globalThis.navigator,
	createWorker = () => new Worker( new URL( './compileLaneWorker.js', import.meta.url ), { type: 'module' } ),
} = {} ) {
	const count = resolveCompileLaneCount( search, nav )
	if ( count <= 0 || !device || typeof Worker === 'undefined' && !createWorker ) {
		return { count: 0, preload() {}, dispose() {} }
	}

	const workers = []
	for ( let i = 0; i < count; i++ ) {
		try {
			workers.push( createWorker() )
		} catch {
			// Worker creation can fail in restricted embeds; degrade silently.
		}
	}
	if ( workers.length === 0 ) {
		return { count: 0, preload() {}, dispose() {} }
	}

	const moduleIds = new WeakMap()
	const bglIds = new WeakMap()
	const plIds = new WeakMap()
	let nextId = 1
	let cursor = 0
	let disposed = false

	const broadcast = msg => {
		for ( const worker of workers ) {
			try {
				worker.postMessage( msg )
			} catch {
				// Ignore structured-clone failures on exotic descriptors.
			}
		}
	}

	const sendRoundRobin = msg => {
		const worker = workers[cursor % workers.length]
		cursor++
		try {
			worker.postMessage( msg )
		} catch {
			// Ignore structured-clone failures.
		}
	}

	const origCreateShaderModule = device.createShaderModule
	const origCreateBindGroupLayout = device.createBindGroupLayout
	const origCreatePipelineLayout = device.createPipelineLayout
	const origCreateRenderPipeline = device.createRenderPipeline
	const origCreateRenderPipelineAsync = device.createRenderPipelineAsync
	const origCreateComputePipeline = device.createComputePipeline
	const origCreateComputePipelineAsync = device.createComputePipelineAsync

	device.createShaderModule = function ( descriptor ) {
		const mod = origCreateShaderModule.call( this, descriptor )
		if ( !disposed && typeof descriptor?.code === 'string' ) {
			const id = nextId++
			moduleIds.set( mod, id )
			broadcast( { type: 'shader', id, code: descriptor.code } )
		}
		return mod
	}

	if ( typeof origCreateBindGroupLayout === 'function' ) {
		device.createBindGroupLayout = function ( descriptor ) {
			const bgl = origCreateBindGroupLayout.call( this, descriptor )
			if ( !disposed && descriptor?.entries ) {
				const id = nextId++
				bglIds.set( bgl, id )
				broadcast( { type: 'bgl', id, descriptor: { entries: Array.from( descriptor.entries ) } } )
			}
			return bgl
		}
	}

	if ( typeof origCreatePipelineLayout === 'function' ) {
		device.createPipelineLayout = function ( descriptor ) {
			const pl = origCreatePipelineLayout.call( this, descriptor )
			if ( !disposed && descriptor?.bindGroupLayouts ) {
				const ids = []
				let allKnown = true
				for ( const bgl of descriptor.bindGroupLayouts ) {
					const bglId = bglIds.get( bgl )
					if ( !bglId ) { allKnown = false; break }
					ids.push( bglId )
				}
				if ( allKnown ) {
					const id = nextId++
					plIds.set( pl, id )
					broadcast( { type: 'pl', id, bindGroupLayouts: ids } )
				}
			}
			return pl
		}
	}

	const serializeStage = stage => {
		if ( !stage?.module ) return null
		const moduleId = moduleIds.get( stage.module )
		if ( !moduleId ) return null
		const out = { module: moduleId }
		if ( stage.entryPoint ) out.entryPoint = stage.entryPoint
		if ( stage.constants ) out.constants = { ...stage.constants }
		if ( stage.buffers ) out.buffers = Array.from( stage.buffers )
		return out
	}

	const serializeLayout = layout => {
		if ( !layout || layout === 'auto' ) return 'auto'
		return plIds.get( layout ) ?? null
	}

	const mirrorRender = descriptor => {
		if ( disposed || !descriptor ) return
		const layout = serializeLayout( descriptor.layout )
		const vertex = serializeStage( descriptor.vertex )
		if ( layout === null || !vertex ) return
		let fragment
		if ( descriptor.fragment ) {
			const stage = serializeStage( descriptor.fragment )
			if ( !stage ) return
			fragment = {
				...stage,
				targets: descriptor.fragment.targets ? Array.from( descriptor.fragment.targets ) : undefined,
			}
		}
		sendRoundRobin( {
			type: 'compile',
			kind: 'render',
			descriptor: {
				layout,
				vertex,
				fragment,
				primitive: descriptor.primitive,
				depthStencil: descriptor.depthStencil,
				multisample: descriptor.multisample,
			},
		} )
	}

	const mirrorCompute = descriptor => {
		if ( disposed || !descriptor ) return
		const layout = serializeLayout( descriptor.layout )
		const compute = serializeStage( descriptor.compute )
		if ( layout === null || !compute ) return
		sendRoundRobin( {
			type: 'compile',
			kind: 'compute',
			descriptor: { layout, compute },
		} )
	}

	if ( typeof origCreateRenderPipeline === 'function' ) {
		device.createRenderPipeline = function ( descriptor ) {
			mirrorRender( descriptor )
			return origCreateRenderPipeline.call( this, descriptor )
		}
	}

	if ( typeof origCreateRenderPipelineAsync === 'function' ) {
		device.createRenderPipelineAsync = function ( descriptor ) {
			mirrorRender( descriptor )
			return origCreateRenderPipelineAsync.call( this, descriptor )
		}
	}

	if ( typeof origCreateComputePipeline === 'function' ) {
		device.createComputePipeline = function ( descriptor ) {
			mirrorCompute( descriptor )
			return origCreateComputePipeline.call( this, descriptor )
		}
	}

	if ( typeof origCreateComputePipelineAsync === 'function' ) {
		device.createComputePipelineAsync = function ( descriptor ) {
			mirrorCompute( descriptor )
			return origCreateComputePipelineAsync.call( this, descriptor )
		}
	}

	return {
		count: workers.length,
		preload( recording ) {
			if ( disposed || !recording?.pipelines?.length ) return
			broadcast( { type: 'preload', recording } )
		},
		dispose() {
			if ( disposed ) return
			disposed = true
			device.createShaderModule = origCreateShaderModule
			if ( origCreateBindGroupLayout ) device.createBindGroupLayout = origCreateBindGroupLayout
			if ( origCreatePipelineLayout ) device.createPipelineLayout = origCreatePipelineLayout
			if ( origCreateRenderPipeline ) device.createRenderPipeline = origCreateRenderPipeline
			if ( origCreateRenderPipelineAsync ) device.createRenderPipelineAsync = origCreateRenderPipelineAsync
			if ( origCreateComputePipeline ) device.createComputePipeline = origCreateComputePipeline
			if ( origCreateComputePipelineAsync ) device.createComputePipelineAsync = origCreateComputePipelineAsync
			for ( const worker of workers ) {
				try {
					worker.postMessage( { type: 'close' } )
				} catch {
					worker.terminate?.()
				}
			}
			workers.length = 0
		},
	}
}

/**
 * Whether `installFreshShaderModules` runs: `?freshmodules=on`. Shopify's BFCM and ultra-msdf run it
 * by default on WebKit; here it waits for a measurement on Safari.
 */
export function useFreshShaderModules( search = globalThis.location?.search ?? '' ) {
	return new URLSearchParams( search ).get( 'freshmodules' )?.toLowerCase() === 'on'
}

// What `installFreshShaderModules` hands out for a module: the descriptor, copied. Its tag is a
// module's, so the startup helpers that copy pipeline descriptors keep it as they keep modules.
class FreshShaderModule {
	constructor( descriptor, make ) {
		this.label = descriptor.label ?? ''
		this._make = make
	}

	get [Symbol.toStringTag]() {
		return 'GPUShaderModule'
	}

	getCompilationInfo() {
		return this._make().getCompilationInfo()
	}
}

const FRESH_MODULES = new WeakMap()

/**
 * Shader modules that live only as long as the call that compiles a pipeline from them: a WebKit GPU
 * process keeps the intermediate IR of every live module, and three keeps every module it makes.
 * `device.createShaderModule()` returns a stand-in holding a copy of the descriptor (three refills
 * one for every module), and each `create*Pipeline[Async]()` call gets a native module in its place,
 * which nothing keeps afterwards. Install it under every other wrapper of the device (compile lanes,
 * the module cache, shared compiles), so that they see the stand-ins, and keep it: pipelines made
 * later still get stand-ins three made before. Returns `{ count }`, the native modules made.
 */
export function installFreshShaderModules( device, enabled = useFreshShaderModules() ) {
	if ( !enabled || typeof device?.createShaderModule !== 'function' ) return { count: 0 }
	const existing = FRESH_MODULES.get( device )
	if ( existing ) return existing

	const originals = {}
	for ( const name of ['createShaderModule', 'createRenderPipeline', 'createRenderPipelineAsync', 'createComputePipeline', 'createComputePipelineAsync'] ) {
		if ( typeof device[name] === 'function' ) originals[name] = device[name]
	}
	const descriptors = new WeakMap()
	const handle = { count: 0 }
	const make = descriptor => {
		handle.count++
		return originals.createShaderModule.call( device, descriptor )
	}
	// A stage's stand-in swapped for a native module, one per stand-in in a call.
	const swap = ( stage, made ) => {
		const descriptor = stage?.module && descriptors.get( stage.module )
		if ( !descriptor ) return stage
		if ( !made.has( descriptor ) ) made.set( descriptor, make( descriptor ) )
		return { ...stage, module: made.get( descriptor ) }
	}

	device.createShaderModule = function ( descriptor ) {
		if ( typeof descriptor?.code !== 'string' ) return originals.createShaderModule.call( device, descriptor )
		const copy = { ...descriptor }
		const module = new FreshShaderModule( copy, () => make( copy ) )
		descriptors.set( module, copy )
		return module
	}
	for ( const name of ['createRenderPipeline', 'createRenderPipelineAsync'] ) {
		if ( !originals[name] ) continue
		device[name] = function ( descriptor ) {
			const made = new Map()
			const vertex = swap( descriptor?.vertex, made )
			const fragment = swap( descriptor?.fragment, made )
			return originals[name].call( device, made.size ? { ...descriptor, vertex, fragment } : descriptor )
		}
	}
	for ( const name of ['createComputePipeline', 'createComputePipelineAsync'] ) {
		if ( !originals[name] ) continue
		device[name] = function ( descriptor ) {
			const made = new Map()
			const compute = swap( descriptor?.compute, made )
			return originals[name].call( device, made.size ? { ...descriptor, compute } : descriptor )
		}
	}
	FRESH_MODULES.set( device, handle )
	return handle
}
