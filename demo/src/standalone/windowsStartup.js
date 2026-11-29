/**
 * Windows WebGPU (Dawn + D3D12 / Firefox wgpu) cold-start & compile helpers,
 * complementing webkitStartup.js.
 *
 * On Windows, Chromium/Edge run Dawn over D3D12:
 *   WGSL -> Tint (WGSL -> HLSL) -> DXC (dxcompiler.dll -> DXIL) -> ID3D12Device::Create*PipelineState.
 * Unlike macOS Metal's ~2-slot XPC compiler service, Dawn dispatches `create*PipelineAsync` across
 * Chromium's multi-threaded GPU-process `WorkerTaskPool`, while `createShaderModule` parses WGSL
 * synchronously on the GPU main thread and Three.js's internal mipmap generator compiles a transfer
 * pipeline synchronously on first texture upload unless pre-warmed.
 */
import { isWebKitBrowser, yieldStartup } from './webkitStartup.js'

const SHADER_MODULE_CACHE = new WeakMap()

/**
 * Standard WebGPU features requested by Three.js `WebGPUBackend.init()`, including
 * `'core-features-and-limits'` so Three.js keeps core mode when an early `<head>` device is passed.
 */
export const THREE_WEBGPU_FEATURES = Object.freeze( [
	'depth-clip-control',
	'depth32float-stencil8',
	'texture-compression-bc',
	'texture-compression-bc-sliced-3d',
	'texture-compression-etc2',
	'texture-compression-astc',
	'texture-compression-astc-sliced-3d',
	'timestamp-query',
	'indirect-first-instance',
	'shader-f16',
	'rg11b10ufloat-renderable',
	'bgra8unorm-storage',
	'float32-filterable',
	'float32-blendable',
	'clip-distances',
	'dual-source-blending',
	'subgroups',
	'texture-formats-tier1',
	'texture-formats-tier2',
	'primitive-index',
	'texture-component-swizzle',
	'core-features-and-limits',
] )

/**
 * Observe a `<head>` early WebGPU device (`window.__earlyWebGPU`) without consuming it, so pipeline
 * precompilation (`fastStart.js`) can start the instant the device resolves.
 */
export async function peekEarlyWebGPUDevice( host = globalThis ) {
	const pending = host?.__earlyWebGPU
	if ( !pending ) return undefined
	try {
		const entry = await pending
		if ( entry?.device && !entry.lost ) return entry.device
	} catch {
		// Fall back to Three.js's normal adapter/device init.
	}
	return undefined
}

/**
 * Single-use consumer for `window.__earlyWebGPU` started in `<head>` before `three.webgpu.js` loads.
 * Clears `host.__earlyWebGPU` so subsequent renderer recreations (e.g. after device loss) request a fresh device.
 */
export async function consumeEarlyWebGPUDevice( host = globalThis ) {
	const pending = host?.__earlyWebGPU
	if ( !pending ) return undefined
	host.__earlyWebGPU = null
	try {
		const entry = await pending
		if ( entry?.device && !entry.lost ) return entry.device
	} catch {
		// Fall back to Three.js's normal adapter/device init.
	}
	return undefined
}

/**
 * True on Windows (Chromium User-Agent Client Hints, Win32/Win64 navigator.platform, or Windows UA).
 * `?platform=windows` forces Windows behavior on any OS for testing and benchmarking;
 * `?platform=mac|webkit|linux` forces non-Windows.
 */
export function isWindowsPlatform(
	nav = globalThis.navigator,
	search = globalThis.location?.search ?? ''
) {
	if ( search ) {
		const override = new URLSearchParams( search ).get( 'platform' )?.toLowerCase()
		if ( override === 'windows' || override === 'win' ) return true
		if ( override === 'mac' || override === 'macos' || override === 'webkit' || override === 'linux' ) return false
	}
	const chPlatform = nav?.userAgentData?.platform
	if ( typeof chPlatform === 'string' && chPlatform.length > 0 ) {
		return chPlatform.toLowerCase() === 'windows'
	}
	const combined = `${nav?.platform ?? ''} ${nav?.userAgent ?? ''}`
	return /\bWin(?:dows|32|64|NT)\b/i.test( combined )
}

/** True on Firefox (which uses wgpu over D3D12 on Windows). */
export function isFirefoxBrowser( nav = globalThis.navigator ) {
	return /\bFirefox\//.test( nav?.userAgent ?? '' )
}

/**
 * Adapter `powerPreference` passed to `WebGPURenderer`.
 * - `?power=high-performance` or `?power=low-power` overrides explicitly (`?power=default` clears).
 * - On Windows Firefox (`wgpu`), `'high-performance'` selects discrete NVIDIA/AMD D3D12 adapters on
 *   dual-GPU laptops.
 * - On Windows Chromium/Edge, `powerPreference` is intentionally omitted because Chromium ignores it
 *   on Windows and logs a crbug.com/369219127 console warning when set.
 */
export function resolvePowerPreference(
	search = globalThis.location?.search ?? '',
	nav = globalThis.navigator
) {
	if ( search ) {
		const power = new URLSearchParams( search ).get( 'power' )
		if ( power === 'high-performance' || power === 'low-power' ) return power
		if ( power === 'default' || power === 'none' ) return undefined
	}
	if ( isWindowsPlatform( nav, search ) && isFirefoxBrowser( nav ) ) {
		return 'high-performance'
	}
	return undefined
}

/**
 * Pipeline compilation concurrency limits for `precompileRecording` (while CPU builds the scene)
 * and `sharePipelineCompiles` (overall in-flight async PSO compiles).
 *
 * On Windows, Dawn runs Tint HLSL generation + DXC (`dxcompiler.dll`) + D3D12 PSO creation across
 * CPU threads in the GPU process's `WorkerTaskPool`, so scaling concurrency with `hardwareConcurrency`
 * utilizes multi-core CPUs instead of bottlenecking on macOS Metal's 2-slot default.
 */
export function resolvePipelineConcurrency(
	search = globalThis.location?.search ?? '',
	nav = globalThis.navigator
) {
	const params = search ? new URLSearchParams( search ) : null
	const windows = isWindowsPlatform( nav, search )
	const cores = Math.max( 2, Number( nav?.hardwareConcurrency ) || ( windows ? 8 : 4 ) )

	let precompile = windows
		? Math.min( 8, Math.max( 4, Math.floor( cores * 0.5 ) ) )
		: 2
	let share = windows
		? Math.min( 12, Math.max( 6, cores - 2 ) )
		: 6

	const precompileParam = params?.get( 'precompileConcurrency' )
	if ( precompileParam !== null && precompileParam !== undefined ) {
		const parsed = Number.parseInt( precompileParam, 10 )
		if ( Number.isFinite( parsed ) && parsed > 0 ) precompile = Math.min( 16, parsed )
	}

	const shareParam = params?.get( 'compileConcurrency' )
	if ( shareParam !== null && shareParam !== undefined ) {
		const parsed = Number.parseInt( shareParam, 10 )
		if ( Number.isFinite( parsed ) && parsed > 0 ) share = Math.min( 24, parsed )
	}

	if ( share < precompile ) share = precompile
	return { precompile, share }
}

/**
 * Whether `cacheShaderModules` keeps modules for reuse: everywhere but WebKit, whose GPU process
 * keeps the intermediate shader IR of every live `GPUShaderModule`, so a module kept for later only
 * adds memory there. `?shadercache=on|off` decides.
 */
export function shouldCacheShaderModules(
	search = globalThis.location?.search ?? '',
	nav = globalThis.navigator
) {
	const flag = search ? new URLSearchParams( search ).get( 'shadercache' )?.toLowerCase() : undefined
	if ( flag === 'on' ) return true
	if ( flag === 'off' ) return false
	return !isWebKitBrowser( nav, search )
}

/**
 * Deduplicate `device.createShaderModule({ code })` per `GPUDevice` with a bounded LRU-like FIFO map.
 * On Windows Dawn/D3D12, `createShaderModule` runs synchronous Tint WGSL parsing & validation on the
 * GPU main thread; caching modules by `code` avoids repeated IPC + WGSL parsing across render passes,
 * shadow casters, post-processing fullscreen quads, and gallery demo switches. Off on WebKit
 * (`shouldCacheShaderModules`).
 */
export function cacheShaderModules( device, {
	maxEntries = 256,
	search = globalThis.location?.search ?? '',
	nav = globalThis.navigator,
} = {} ) {
	if ( !device || typeof device.createShaderModule !== 'function' || maxEntries <= 0 || !shouldCacheShaderModules( search, nav ) ) {
		return { size: () => 0, clear() {}, unwrap() {} }
	}
	const existing = SHADER_MODULE_CACHE.get( device )
	if ( existing ) return existing

	const nativeCreateShaderModule = device.createShaderModule
	const modules = new Map()
	let active = true

	const wrapped = function ( descriptor ) {
		if ( !active || typeof descriptor?.code !== 'string' || descriptor.compilationHints?.length ) {
			return nativeCreateShaderModule.call( this, descriptor )
		}
		const cached = modules.get( descriptor.code )
		if ( cached !== undefined ) return cached

		const created = nativeCreateShaderModule.call( this, descriptor )
		if ( modules.size >= maxEntries ) {
			const oldest = modules.keys().next().value
			if ( oldest !== undefined ) modules.delete( oldest )
		}
		modules.set( descriptor.code, created )
		return created
	}

	device.createShaderModule = wrapped

	const handle = {
		size: () => modules.size,
		clear: () => modules.clear(),
		unwrap() {
			if ( !active ) return
			active = false
			modules.clear()
			SHADER_MODULE_CACHE.delete( device )
			if ( device.createShaderModule === wrapped ) {
				device.createShaderModule = nativeCreateShaderModule
			}
		},
	}
	SHADER_MODULE_CACHE.set( device, handle )
	return handle
}

/**
 * Pre-warm recorded WGSL shader modules in small macrotask-paced chunks on Windows so Tint's
 * synchronous WGSL parser on Chromium's GPU main thread never stalls behind a single 60+ shader burst
 * while `WorkerTaskPool` threads are already compiling the initial recorded pipelines.
 */
export function warmShaderModulesInChunks( device, shaders, {
	chunkSize = 8,
	enabled = true,
	yieldTask = () => yieldStartup(),
} = {} ) {
	if ( !enabled || !device || typeof device.createShaderModule !== 'function' || !Array.isArray( shaders ) || shaders.length === 0 ) {
		return { settled: Promise.resolve( 0 ), cancel() {} }
	}
	let cancelled = false
	const step = Math.max( 1, chunkSize )

	const settled = ( async () => {
		// Yield once first so precompileRecording's initial high-priority pipelines reach WorkerTaskPool immediately.
		await yieldTask()
		let warmed = 0
		for ( let i = 0; i < shaders.length && !cancelled; i += step ) {
			const end = Math.min( shaders.length, i + step )
			for ( let j = i; j < end && !cancelled; j++ ) {
				const code = shaders[j]
				if ( typeof code !== 'string' ) continue
				device.pushErrorScope?.( 'validation' )
				try {
					device.createShaderModule( { code } )
					warmed++
				} catch {
					// Optional-feature shaders are handled by main compilation error scopes.
				} finally {
					device.popErrorScope?.().catch?.( () => {} )
				}
			}
			if ( end < shaders.length && !cancelled ) {
				await yieldTask()
			}
		}
		return warmed
	} )()

	return {
		settled,
		cancel() {
			cancelled = true
		},
	}
}

/**
 * Three.js's `WebGPUTextureUtils.getTransferPipeline()` calls synchronous `device.createRenderPipeline()`
 * the first time a mipmapped texture uploads, stalling the D3D12 GPU main thread on DXC + PSO creation.
 * Pre-compile the transfer pipeline asynchronously right after `renderer.init()` and populate
 * `textureUtils.transferPipelines` ahead of texture uploads.
 */
export function warmTransferPipelines( renderer, {
	formats = ['rgba8unorm'],
	viewDimension = '2d-array',
} = {} ) {
	const backend = renderer?.backend
	const device = backend?.device
	const textureUtils = backend?.textureUtils
	const passUtils = textureUtils?._getPassUtils?.() ?? textureUtils
	const module = passUtils?.mipmapShaderModule
	const transferPipelines = passUtils?.transferPipelines
	if (
		!backend?.isWebGPUBackend ||
		typeof device?.createRenderPipelineAsync !== 'function' ||
		!module ||
		!transferPipelines
	) {
		return Promise.resolve( 0 )
	}

	const entryPoint = `main_${viewDimension.replace( '-', '_' )}`
	const tasks = []
	for ( const format of formats ) {
		const key = `${format}-${viewDimension}`
		if ( transferPipelines[key] !== undefined ) continue
		device.pushErrorScope?.( 'validation' )
		let pending
		try {
			pending = device.createRenderPipelineAsync( {
				label: `mipmap-${key}`,
				layout: 'auto',
				vertex: { module },
				fragment: {
					module,
					entryPoint,
					targets: [{ format }],
				},
				primitive: {},
				multisample: {
					count: 1,
					mask: 0xFFFFFFFF,
					alphaToCoverageEnabled: false,
				},
			} )
		} catch {
			pending = null
		} finally {
			device.popErrorScope?.().catch?.( () => {} )
		}
		if ( pending ) {
			tasks.push( pending.then( pipeline => {
				transferPipelines[key] ??= pipeline
				return 1
			}, () => 0 ) )
		}
	}

	if ( tasks.length === 0 ) return Promise.resolve( 0 )
	const promise = Promise.all( tasks ).then( counts => counts.reduce( ( sum, n ) => sum + n, 0 ) )
	renderer._transferWarmPromise = promise
	return promise
}
