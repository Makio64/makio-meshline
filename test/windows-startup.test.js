import assert from 'node:assert/strict'
import test from 'node:test'

import { REVISION } from 'three/webgpu'

import { pipelineFingerprint, recordingForDevice } from '../demo/src/standalone/pipelineRecording.js'
import {
	canonicalizeHelperOrder,
	compactWGSL,
	localizeEntryPrivates,
	stripUnusedSubgroups,
} from '../demo/src/standalone/wgslCompact.js'
import {
	cacheShaderModules,
	consumeEarlyWebGPUDevice,
	isFirefoxBrowser,
	isWindowsPlatform,
	peekEarlyWebGPUDevice,
	resolvePipelineConcurrency,
	resolvePowerPreference,
	shouldCacheShaderModules,
	THREE_WEBGPU_FEATURES,
	warmShaderModulesInChunks,
	warmTransferPipelines,
} from '../demo/src/standalone/windowsStartup.js'

const WIN_CHROME_UA = {
	platform: 'Win32',
	hardwareConcurrency: 16,
	userAgentData: { platform: 'Windows' },
	userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
}

const WIN_EDGE_UA_FALLBACK = {
	platform: 'Win32',
	hardwareConcurrency: 8,
	userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36 Edg/136.0.0.0',
}

const WIN_FIREFOX_UA = {
	platform: 'Win32',
	hardwareConcurrency: 12,
	userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:141.0) Gecko/20100101 Firefox/141.0',
}

const MAC_CHROME_UA = {
	platform: 'MacIntel',
	hardwareConcurrency: 10,
	userAgentData: { platform: 'macOS' },
	userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
}

const SAFARI_UA = {
	platform: 'MacIntel',
	hardwareConcurrency: 8,
	userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
}

function makeMockDevice( features = [], maxUbo = 65536 ) {
	const set = new Set( features )
	return {
		features: { has: name => set.has( name ) },
		limits: { maxUniformBufferBindingSize: maxUbo },
	}
}

test( 'isWindowsPlatform detects Windows via Client Hints, UA fallback, and URL overrides', () => {
	assert.equal( isWindowsPlatform( WIN_CHROME_UA ), true )
	assert.equal( isWindowsPlatform( WIN_EDGE_UA_FALLBACK ), true )
	assert.equal( isWindowsPlatform( WIN_FIREFOX_UA ), true )
	assert.equal( isWindowsPlatform( MAC_CHROME_UA ), false )
	assert.equal( isWindowsPlatform( SAFARI_UA ), false )

	assert.equal( isWindowsPlatform( MAC_CHROME_UA, '?platform=windows' ), true )
	assert.equal( isWindowsPlatform( WIN_CHROME_UA, '?platform=mac' ), false )
	assert.equal( isWindowsPlatform( WIN_CHROME_UA, '?platform=webkit' ), false )
} )

test( 'resolvePowerPreference omits powerPreference on Windows Chromium and selects discrete GPU on Windows Firefox', () => {
	assert.equal( isFirefoxBrowser( WIN_FIREFOX_UA ), true )
	assert.equal( isFirefoxBrowser( WIN_CHROME_UA ), false )

	assert.equal( resolvePowerPreference( '', WIN_CHROME_UA ), undefined )
	assert.equal( resolvePowerPreference( '', WIN_FIREFOX_UA ), 'high-performance' )
	assert.equal( resolvePowerPreference( '', MAC_CHROME_UA ), undefined )

	assert.equal( resolvePowerPreference( '?power=high-performance', WIN_CHROME_UA ), 'high-performance' )
	assert.equal( resolvePowerPreference( '?power=low-power', WIN_FIREFOX_UA ), 'low-power' )
	assert.equal( resolvePowerPreference( '?power=default', WIN_FIREFOX_UA ), undefined )
} )

test( 'resolvePipelineConcurrency scales Dawn WorkerTaskPool concurrency on Windows CPUs', () => {
	assert.deepEqual( resolvePipelineConcurrency( '', MAC_CHROME_UA ), { precompile: 2, share: 6 } )
	assert.deepEqual( resolvePipelineConcurrency( '', WIN_EDGE_UA_FALLBACK ), { precompile: 4, share: 6 } )
	assert.deepEqual( resolvePipelineConcurrency( '', WIN_FIREFOX_UA ), { precompile: 6, share: 10 } )
	assert.deepEqual( resolvePipelineConcurrency( '', WIN_CHROME_UA ), { precompile: 8, share: 12 } )

	assert.deepEqual(
		resolvePipelineConcurrency( '?precompileConcurrency=10&compileConcurrency=8', WIN_CHROME_UA ),
		{ precompile: 10, share: 10 },
	)
} )

test( 'cacheShaderModules deduplicates identical WGSL per GPUDevice, respects maxEntries, and unwraps cleanly', () => {
	const compiled = []
	const nativeCreate = function ( desc ) {
		compiled.push( desc.code )
		return { code: desc.code, id: compiled.length }
	}
	const device = { createShaderModule: nativeCreate }

	const cache = cacheShaderModules( device, { maxEntries: 2 } )
	assert.equal( cacheShaderModules( device ), cache, 'idempotent on the same GPUDevice' )

	const m1 = device.createShaderModule( { code: 'shader-a' } )
	const m1Repeat = device.createShaderModule( { code: 'shader-a' } )
	assert.equal( m1, m1Repeat )
	assert.equal( compiled.length, 1 )

	// compilationHints bypass the cache so pipeline-specific hints stay intact.
	device.createShaderModule( { code: 'shader-a', compilationHints: [{ entryPoint: 'main' }] } )
	assert.equal( compiled.length, 2 )

	device.createShaderModule( { code: 'shader-b' } )
	device.createShaderModule( { code: 'shader-c' } ) // evicts shader-a (maxEntries = 2)
	assert.equal( cache.size(), 2 )

	device.createShaderModule( { code: 'shader-a' } )
	assert.equal( compiled.length, 5, 'evicted shader-a recompiles once' )

	cache.unwrap()
	assert.equal( device.createShaderModule, nativeCreate )
} )

test( 'cacheShaderModules keeps modules everywhere but WebKit, and ?shadercache decides', () => {
	assert.equal( shouldCacheShaderModules( '', MAC_CHROME_UA ), true )
	assert.equal( shouldCacheShaderModules( '', WIN_CHROME_UA ), true )
	assert.equal( shouldCacheShaderModules( '', SAFARI_UA ), false )
	assert.equal( shouldCacheShaderModules( '?platform=webkit', MAC_CHROME_UA ), false )
	assert.equal( shouldCacheShaderModules( '?shadercache=on', SAFARI_UA ), true )
	assert.equal( shouldCacheShaderModules( '?shadercache=off', WIN_CHROME_UA ), false )

	const nativeCreate = desc => ( { code: desc.code } )
	const device = { createShaderModule: nativeCreate }
	const cache = cacheShaderModules( device, { nav: SAFARI_UA } )
	assert.equal( device.createShaderModule, nativeCreate, 'WebKit keeps three creating its own modules' )
	assert.notEqual( device.createShaderModule( { code: 'a' } ), device.createShaderModule( { code: 'a' } ) )
	assert.equal( cache.size(), 0 )
	cache.unwrap()

	const forced = cacheShaderModules( device, { nav: SAFARI_UA, search: '?shadercache=on' } )
	assert.equal( device.createShaderModule( { code: 'a' } ), device.createShaderModule( { code: 'a' } ) )
	forced.unwrap()
	assert.equal( device.createShaderModule, nativeCreate )
} )

test( 'warmShaderModulesInChunks paces Tint WGSL parsing across task yields and stops on cancel', async () => {
	const created = []
	let yields = 0
	const device = {
		pushErrorScope() {},
		popErrorScope: () => Promise.resolve( null ),
		createShaderModule( { code } ) {
			if ( code === 'bad' ) throw new Error( 'validation error' )
			created.push( code )
			return { code }
		},
	}

	const warm = warmShaderModulesInChunks( device, ['s0', 's1', 'bad', 's2', 's3'], {
		chunkSize: 2,
		yieldTask: async () => { yields++ },
	} )
	const count = await warm.settled
	assert.equal( count, 4 )
	assert.deepEqual( created, ['s0', 's1', 's2', 's3'] )
	assert.equal( yields, 3, 'initial yield + 2 inter-chunk yields for 3 chunks' )

	const cancelledCreated = []
	let releaseYield
	const gate = new Promise( resolve => { releaseYield = resolve } )
	const warmCancelled = warmShaderModulesInChunks(
		{ createShaderModule: ( { code } ) => cancelledCreated.push( code ) },
		['a', 'b', 'c'],
		{ chunkSize: 1, yieldTask: () => gate },
	)
	warmCancelled.cancel()
	releaseYield()
	assert.equal( await warmCancelled.settled, 0 )
	assert.deepEqual( cancelledCreated, [] )
} )

test( 'warmTransferPipelines precompiles Three.js mipmap transfer pipeline asynchronously', async () => {
	const asyncCalls = []
	const mipmapModule = { label: 'mipmap' }
	const transferPipelines = {}
	const renderer = {
		backend: {
			isWebGPUBackend: true,
			device: {
				pushErrorScope() {},
				popErrorScope: () => Promise.resolve( null ),
				createRenderPipelineAsync( desc ) {
					asyncCalls.push( desc )
					return Promise.resolve( { label: desc.label } )
				},
			},
			textureUtils: {
				_getPassUtils: () => ( {
					mipmapShaderModule: mipmapModule,
					transferPipelines,
				} ),
			},
		},
	}

	const warmed = await warmTransferPipelines( renderer )
	assert.equal( warmed, 1 )
	assert.equal( asyncCalls.length, 1 )
	assert.equal( asyncCalls[0].label, 'mipmap-rgba8unorm-2d-array' )
	assert.equal( asyncCalls[0].fragment.entryPoint, 'main_2d_array' )
	assert.deepEqual( transferPipelines['rgba8unorm-2d-array'], { label: 'mipmap-rgba8unorm-2d-array' } )

	// Second call is a no-op once cached.
	assert.equal( await warmTransferPipelines( renderer ), 0 )
	assert.equal( asyncCalls.length, 1 )
} )

test( 'recordingForDevice adapts recordings across Windows D3D12, Firefox wgpu, Vulkan, and WebKit', () => {
	const fullFeatures = [
		'core-features-and-limits',
		'float32-filterable',
		'subgroups',
		'clip-distances',
		'texture-formats-tier1',
		'depth32float-stencil8',
		'rg11b10ufloat-renderable',
	]
	const baseRecording = {
		version: 1,
		fingerprint: {
			three: REVISION,
			features: fullFeatures,
			canvasFormat: 'bgra8unorm',
			maxUniformBufferBindingSize: 65536,
			uniformityDiagnostic: true,
		},
		shaders: [
			'enable subgroups;\n@compute @workgroup_size( 64 )\nfn main( @builtin( global_invocation_id ) id : vec3u, @builtin( subgroup_size ) subgroupSize : u32 ) {\n\t_ = id.x;\n}\n',
			'diagnostic( off, derivative_uniformity );\n@fragment\nfn main() -> @location( 0 ) vec4f {\n\treturn vec4f( 1.0 );\n}\n',
		],
		pipelines: [
			{
				label: 'renderPipeline_Output',
				descriptor: {
					layout: 'auto',
					vertex: { module: { shader: 1 } },
					fragment: {
						module: { shader: 1 },
						targets: [{ format: 'bgra8unorm' }],
					},
				},
			},
			{
				label: 'renderPipeline_HDR',
				descriptor: {
					layout: 'auto',
					vertex: { module: { shader: 1 } },
					fragment: {
						module: { shader: 1 },
						targets: [{ format: 'rgba16float' }],
					},
				},
			},
		],
	}

	// 1. Exact match returns same recording reference.
	const exactDevice = makeMockDevice( fullFeatures, 65536 )
	const bgraGpu = { getPreferredCanvasFormat: () => 'bgra8unorm' }
	assert.equal( recordingForDevice( baseRecording, exactDevice, { nav: WIN_CHROME_UA, gpu: bgraGpu } ), baseRecording )
	assert.deepEqual( pipelineFingerprint( exactDevice, { nav: WIN_CHROME_UA, gpu: bgraGpu } ), baseRecording.fingerprint )

	// 2. Windows D3D12 device missing unused subgroups/clip-distances/tier1/rg11b10ufloat still matches!
	const winMinimalD3D12 = makeMockDevice( ['core-features-and-limits', 'float32-filterable'], 65536 )
	const adaptedWin = recordingForDevice( baseRecording, winMinimalD3D12, { nav: WIN_CHROME_UA, gpu: bgraGpu } )
	assert.ok( adaptedWin )
	assert.equal( adaptedWin.shaders[0].includes( 'enable subgroups' ), false )

	// 3. Windows Firefox (no uniformity diagnostic + larger maxUniformBufferBindingSize) adapts cleanly.
	const winFirefoxDevice = makeMockDevice( ['core-features-and-limits', 'float32-filterable'], 134217728 )
	const adaptedFirefox = recordingForDevice( baseRecording, winFirefoxDevice, { nav: WIN_FIREFOX_UA, gpu: bgraGpu } )
	assert.ok( adaptedFirefox )
	assert.equal( adaptedFirefox.shaders[1].includes( 'derivative_uniformity' ), false )

	// 4. rgba8unorm swapchain retargets bgra8unorm output target while leaving rgba16float HDR target untouched.
	const rgbaGpu = { getPreferredCanvasFormat: () => 'rgba8unorm' }
	const adaptedRgba = recordingForDevice( baseRecording, winMinimalD3D12, { nav: WIN_CHROME_UA, gpu: rgbaGpu } )
	assert.ok( adaptedRgba )
	assert.equal( adaptedRgba.pipelines[0].descriptor.fragment.targets[0].format, 'rgba8unorm' )
	assert.equal( adaptedRgba.pipelines[1].descriptor.fragment.targets[0].format, 'rgba16float' )

	// 5. WebKit omitting core-features-and-limits still matches because keepCoreModeOnWebKit restores core mode.
	const webkitDevice = makeMockDevice( ['float32-filterable'], 65536 )
	assert.ok( recordingForDevice( baseRecording, webkitDevice, { nav: SAFARI_UA, gpu: bgraGpu } ) )

	// 6. Rejects when a shader genuinely uses a missing feature (`clip-distances` or `subgroupAdd`).
	const clipRecording = {
		...baseRecording,
		shaders: ['enable clip_distances;\n@vertex fn main() -> @builtin( position ) vec4f { return vec4f( 0.0 ); }'],
	}
	assert.equal( recordingForDevice( clipRecording, winMinimalD3D12, { nav: WIN_CHROME_UA, gpu: bgraGpu } ), null )

	const realSubgroupRecording = {
		...baseRecording,
		shaders: ['enable subgroups;\n@compute @workgroup_size( 64 )\nfn main() { let s = subgroupAdd( 1u ); _ = s; }'],
	}
	assert.equal( recordingForDevice( realSubgroupRecording, winMinimalD3D12, { nav: WIN_CHROME_UA, gpu: bgraGpu } ), null )
} )

test( 'wgslCompact optimizes WGSL for Tint/DXC: swizzle-aware privates, unused subgroups, and canonical helper order', () => {
	const meshlineStyle = [
		'var<private> aspect : f32;',
		'var<private> w : f32;',
		'var<private> sharedGlobal : vec3f;',
		'',
		'fn helperA( v : vec4f, aspect : f32 ) -> f32 {',
		'\tvar localCopy : f32 = v.w + aspect;',
		'\treturn localCopy + sharedGlobal.x;',
		'}',
		'',
		'@vertex',
		'fn main( @location( 0 ) pos : vec4f ) -> @builtin( position ) vec4f {',
		'\taspect = 1.777;',
		'\tw = helperA( pos, aspect );',
		'\treturn vec4f( pos.xyz, w );',
		'}',
	].join( '\n' )

	const localized = localizeEntryPrivates( meshlineStyle )
	assert.equal( localized.includes( 'var<private> aspect' ), false, 'aspect localized despite shadowed param' )
	assert.equal( localized.includes( 'var<private> w' ), false, 'w localized despite v.w swizzle in helper' )
	assert.equal( localized.includes( 'var<private> sharedGlobal' ), true, 'sharedGlobal kept at module scope' )
	assert.match( localized, /fn main[\s\S]*\{\n\tvar aspect : f32;\n\tvar w : f32;/ )

	const unusedSubgroupCompute = [
		'enable subgroups;',
		'@compute @workgroup_size( 64 )',
		'fn main( @builtin( global_invocation_id ) id : vec3u, @builtin( subgroup_size ) subgroupSize : u32 ) {',
		'\tlet idx = id.x;',
		'}',
	].join( '\n' )
	const stripped = stripUnusedSubgroups( unusedSubgroupCompute )
	assert.equal( stripped.includes( 'enable subgroups' ), false )
	assert.equal( stripped.includes( 'subgroup_size' ), false )

	const usedSubgroupCompute = [
		'enable subgroups;',
		'@compute @workgroup_size( 64 )',
		'fn main( @builtin( subgroup_size ) subgroupSize : u32 ) {',
		'\tlet lanes = subgroupSize;',
		'}',
	].join( '\n' )
	assert.equal( stripUnusedSubgroups( usedSubgroupCompute ), usedSubgroupCompute )

	const shaderOrderA = [
		'// codes',
		'fn helper_zebra( x : f32 ) -> f32 {',
		'\treturn x + 1.0;',
		'}',
		'',
		'fn helper_alpha( x : f32 ) -> f32 {',
		'\treturn helper_zebra( x ) * 2.0;',
		'}',
		'',
		'@fragment',
		'fn main() -> @location( 0 ) vec4f {',
		'\treturn vec4f( helper_alpha( 1.0 ) );',
		'}',
	].join( '\n' )

	const shaderOrderB = [
		'// codes',
		'fn helper_alpha( x : f32 ) -> f32 {',
		'\treturn helper_zebra( x ) * 2.0;',
		'}',
		'',
		'fn helper_zebra( x : f32 ) -> f32 {',
		'\treturn x + 1.0;',
		'}',
		'',
		'@fragment',
		'fn main() -> @location( 0 ) vec4f {',
		'\treturn vec4f( helper_alpha( 1.0 ) );',
		'}',
	].join( '\n' )

	assert.equal( canonicalizeHelperOrder( shaderOrderA ), shaderOrderB )
	assert.equal( compactWGSL( shaderOrderA ), compactWGSL( shaderOrderB ) )
} )

test( 'peekEarlyWebGPUDevice and consumeEarlyWebGPUDevice hand off valid <head> GPUDevices once and ignore lost/failed devices', async () => {
	assert.equal( THREE_WEBGPU_FEATURES.includes( 'core-features-and-limits' ), true )
	assert.equal( THREE_WEBGPU_FEATURES.includes( 'timestamp-query' ), true )

	const mockDevice = { label: 'early-gpu' }
	const host = {
		__earlyWebGPU: Promise.resolve( { device: mockDevice, lost: false, t0: 1, tReady: 32 } ),
	}

	assert.equal( await peekEarlyWebGPUDevice( host ), mockDevice )
	assert.equal( await consumeEarlyWebGPUDevice( host ), mockDevice )
	assert.equal( host.__earlyWebGPU, null )
	assert.equal( await consumeEarlyWebGPUDevice( host ), undefined )

	const lostHost = {
		__earlyWebGPU: Promise.resolve( { device: mockDevice, lost: true } ),
	}
	assert.equal( await peekEarlyWebGPUDevice( lostHost ), undefined )
	assert.equal( await consumeEarlyWebGPUDevice( lostHost ), undefined )

	const failedHost = {
		__earlyWebGPU: Promise.reject( new Error( 'adapter unavailable' ) ),
	}
	assert.equal( await peekEarlyWebGPUDevice( failedHost ), undefined )
	assert.equal( await consumeEarlyWebGPUDevice( failedHost ), undefined )
} )
