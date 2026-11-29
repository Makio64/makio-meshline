/**
 * A standalone or gallery app's first frame, sooner, with the startup tricks of ultra-text / ultra-msdf-threejs.
 *
 * - Shader compaction: the WGSL keeps every instruction and compiles faster (wgslCompact.js).
 * - Recorded pipelines: compiled from the moment the device exists, while the app is still
 *   building its scene, and shared with the app's own identical requests (pipelineRecording.js).
 * - WebKit cold-start lanes & unmapped uploads: background worker lane warms Metal's shared
 *   GPU-process cache from the tail while unmapped `writeBuffer` uploads avoid blocking on
 *   `getMappedRange` behind queued shader compiles (webkitStartup.js).
 * - Windows Dawn/D3D12 concurrency, shader-module deduplication & transfer warm-up: multi-core
 *   `WorkerTaskPool` DXC concurrency, persistent `GPUShaderModule` caching, chunked Tint WGSL
 *   pre-warming, and async mipmap transfer pipeline warm-up (windowsStartup.js).
 * - Parallel compiles: until the first complete frame, three creates render pipelines with the
 *   asynchronous API, which compiles them side by side instead of one after another on the GPU
 *   process. A draw waits for its pipeline, so the canvas stays hidden until a frame has every one.
 *
 * Call `installFastStart()` before the renderer exists, then `await firstCompleteFrame( renderer )`
 * once the app has built its scene: it resolves when a complete frame is on the GPU, and the app
 * reveals the canvas then. `onProgress` follows the way there, for the page's loader.
 */
import { WebGPUBackend } from 'three/webgpu'

import { pipelineFingerprint, precompileRecording, recordingForDevice, sharePipelineCompiles } from './pipelineRecording.js'
import { installFreshShaderModules, shouldUploadWithoutMapping, startCompileLanes, uploadWithoutMapping, yieldByTasks, yieldStartup } from './webkitStartup.js'
import { compactShaders } from './wgslCompact.js'
import {
	cacheShaderModules,
	isWindowsPlatform,
	peekEarlyWebGPUDevice,
	resolvePipelineConcurrency,
	warmShaderModulesInChunks,
} from './windowsStartup.js'

export { yieldStartup }

const state = {
	installed: false,
	finished: false,
	capturing: false,
	recording: null,
	scope: null,
	shaderCache: null,
	shaderWarm: null,
	lanes: null,
	unmappedUpload: null,
	precompile: null,
	pending: [],
	requested: 0,
	created: new Set(),
	// Puts three's synchronous render pipelines back.
	restore: null,
	// Progress: the device, the scene, and the pipelines compiled, recorded and the app's own.
	onProgress: null,
	device: false,
	scene: false,
	recorded: 0,
	recordedDone: 0,
	appDone: 0,
	progress: 0,
}

// Where the loader stands once the device exists, and once the scene is built: the rest is compiling.
const DEVICE_PROGRESS = 0.08
const SCENE_PROGRESS = 0.16

function report() {
	if ( !state.onProgress ) return
	let compiled = state.recorded ? state.recordedDone / state.recorded : 0
	// Before the scene is built, the app has asked for only part of its pipelines.
	if ( state.scene && state.requested ) compiled = Math.max( compiled, state.appDone / state.requested )
	const floor = state.scene ? SCENE_PROGRESS : state.device ? DEVICE_PROGRESS : 0
	// Never back, and never done before the first complete frame is.
	state.progress = Math.max( state.progress, Math.min( 0.99, Math.max( floor, DEVICE_PROGRESS + compiled * ( 1 - DEVICE_PROGRESS ) ) ) )
	state.onProgress( state.progress )
}

/**
 * `recording` is the URL of the app's pipeline recording (scripts/capture-pipelines.mjs), if it
 * has one. A capture run (`globalThis.__pipelineCapture`) skips it, so that it records only the app.
 */
export function installFastStart( { recording, onProgress } = {} ) {
	if ( state.installed || typeof navigator === 'undefined' ) return
	state.installed = true
	state.onProgress = onProgress ?? null
	state.capturing = globalThis.__pipelineCapture !== undefined
	state.recording = recording && !state.capturing && navigator.gpu
		? fetch( recording ).then( response => response.ok ? response.json() : null ).catch( () => null )
		: Promise.resolve( null )

	yieldByTasks()

	// Kept for good: the WGSL must not change between startup and later pipelines.
	compactShaders()

	// Pick up `<head>` early WebGPU (`window.__earlyWebGPU`) if already in flight or resolved.
	peekEarlyWebGPUDevice().then( device => {
		if ( device ) onDevice( device )
	} )

	// Fallback when `<head>` early WebGPU was skipped: hook Three's `requestDevice` inside renderer.init().
	if ( globalThis.GPUAdapter ) {
		const prototype = GPUAdapter.prototype
		const requestDevice = prototype.requestDevice
		prototype.requestDevice = async function ( ...args ) {
			prototype.requestDevice = requestDevice
			const device = await requestDevice.apply( this, args )
			onDevice( device )
			return device
		}
	}

	// Until the first complete frame, render pipelines compile side by side.
	const prototype = WebGPUBackend.prototype
	const createRenderPipeline = prototype.createRenderPipeline
	prototype.createRenderPipeline = function ( renderObject, promises ) {
		if ( promises ) return createRenderPipeline.call( this, renderObject, promises )
		const started = []
		createRenderPipeline.call( this, renderObject, started )
		state.pending.push( ...started )
		state.requested++
		for ( const compiled of started ) {
			compiled.then( () => {
				state.appDone++
				report()
			} )
		}
		state.created.add( renderObject.pipeline )
	}
	state.restore = () => { prototype.createRenderPipeline = createRenderPipeline }
}

function onDevice( device ) {
	if ( !device || state.device ) return
	// What a recording made now will be played on.
	if ( globalThis.__pipelineCapture ) globalThis.__pipelineCapture.fingerprint = pipelineFingerprint( device )
	if ( state.finished ) return
	const concurrency = resolvePipelineConcurrency()
	if ( !state.capturing ) {
		// `?freshmodules=on`: under every other wrapper of the device, so that they see its stand-ins.
		installFreshShaderModules( device )
		state.shaderCache = cacheShaderModules( device )
		// Install compile lanes inside sharePipelineCompiles so deduplicated unique requests mirror once.
		state.lanes = startCompileLanes( device )
		state.unmappedUpload = uploadWithoutMapping( device, shouldUploadWithoutMapping() )
	}
	state.scope = sharePipelineCompiles( device, { limit: concurrency.share } )
	state.device = true
	report()
	state.recording.then( recording => {
		if ( state.finished ) return
		const usable = recordingForDevice( recording, device )
		if ( !usable || !state.scope ) return
		const { scope } = state
		state.lanes?.preload( usable )
		state.recorded = usable.pipelines.length
		state.precompile = precompileRecording( device, usable, {
			concurrency: concurrency.precompile,
			request: issue => scope.as( 'recording', issue ),
			onSettle: () => {
				state.recordedDone++
				report()
			},
		} )
		if ( !state.capturing && isWindowsPlatform() ) {
			state.shaderWarm = warmShaderModulesInChunks( device, usable.shaders )
		}
	} )
}

const nextFrame = () => new Promise( done => requestAnimationFrame( done ) )

function refreshStaticShadows( scene ) {
	if ( !scene?.traverse ) return
	scene.traverse( object => {
		if ( object.isLight && object.castShadow && object.shadow && object.shadow.autoUpdate === false ) {
			object.shadow.needsUpdate = true
		}
	} )
}

/**
 * Resolves once the renderer has drawn a frame with every pipeline it asked for and the GPU has
 * finished it; rejects when one failed to compile. From then on, pipelines are created as three
 * creates them, and the recording is let go.
 */
export async function firstCompleteFrame( renderer, options = {} ) {
	const renderFrame = typeof options === 'function' ? options : options?.render
	const scene = options?.scene ?? null
	const backend = renderer?.backend
	state.scene = true
	report()
	try {
		if ( backend?.isWebGPUBackend ) {
			if ( renderer._transferWarmPromise ) {
				await renderer._transferWarmPromise
			}
			if ( renderFrame && state.requested === 0 ) {
				renderFrame()
			}
			for ( ;; ) {
				const requested = state.requested
				if ( state.pending.length ) {
					await Promise.all( state.pending.splice( 0 ) )
					refreshStaticShadows( scene )
				}
				if ( renderFrame ) {
					renderFrame()
				} else {
					await nextFrame()
					await nextFrame()
				}
				if ( state.requested === requested && state.pending.length === 0 ) break
			}
			for ( const pipeline of state.created ) {
				if ( backend.get( pipeline )?.error ) throw new Error( 'A render pipeline failed to compile.' )
			}
			await backend.device.queue.onSubmittedWorkDone()
		} else if ( renderFrame ) {
			renderFrame()
			await nextFrame()
		} else {
			await nextFrame()
			await nextFrame()
		}
	} finally {
		finishFastStart()
	}
}

export function finishFastStart() {
	if ( state.finished ) return
	state.finished = true
	state.restore?.()
	state.restore = null
	state.shaderWarm?.cancel()
	state.shaderWarm = null
	const usage = state.scope?.usage( 'recording' )
	if ( import.meta.env.DEV && usage && usage.recording > usage.both ) {
		console.warn( `[fast start] ${usage.recording - usage.both} of ${usage.recording} recorded pipelines went unused: record them again (scripts/capture-pipelines.mjs)` )
	}
	globalThis.__fastStart = { pipelines: state.requested, ...usage }
	state.onProgress = null
	state.precompile?.release()
	state.precompile = null
	state.scope?.close()
	state.scope = null
	state.unmappedUpload?.unwrap()
	state.unmappedUpload = null
	state.lanes?.dispose()
	state.lanes = null
	state.created.clear()
}
