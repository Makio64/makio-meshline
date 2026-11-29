import assert from 'node:assert/strict'
import test from 'node:test'

import { sharePipelineCompiles } from '../demo/src/standalone/pipelineRecording.js'
import {
	installFreshShaderModules,
	isWebKitBrowser,
	keepCoreModeOnWebKit,
	resizeIfChanged,
	resolveCompileLaneCount,
	startCompileLanes,
	uploadWithoutMapping,
	useFreshShaderModules,
	yieldByTasks,
} from '../demo/src/standalone/webkitStartup.js'

const SAFARI_UA = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15' }
const CHROME_UA = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36' }

test( 'isWebKitBrowser distinguishes Safari/WebKit from Chromium and honors ?platform overrides', () => {
	assert.equal( isWebKitBrowser( SAFARI_UA ), true )
	assert.equal( isWebKitBrowser( CHROME_UA ), false )
	assert.equal( isWebKitBrowser( CHROME_UA, '?platform=webkit' ), true )
	assert.equal( isWebKitBrowser( SAFARI_UA, '?platform=windows' ), false )
} )

test( 'keepCoreModeOnWebKit restores core mode and MSAA sample count only on WebKit', () => {
	const renderer = {
		samples: 0,
		backend: { isWebGPUBackend: true, _compatibilityMode: true },
	}
	assert.equal( keepCoreModeOnWebKit( renderer, 4, CHROME_UA ), false )
	assert.equal( renderer.backend._compatibilityMode, true )

	assert.equal( keepCoreModeOnWebKit( renderer, 4, SAFARI_UA ), true )
	assert.equal( renderer.backend._compatibilityMode, false )
	assert.equal( renderer.samples, 4 )
} )

test( 'resizeIfChanged skips duplicate swapchain resizes when pixelRatio and dimensions match', () => {
	const calls = []
	const renderer = {
		setPixelRatio( dpr ) { calls.push( ['dpr', dpr] ) },
		setSize( w, h ) { calls.push( ['size', w, h] ) },
	}
	const state = { pixelRatio: 0, width: 0, height: 0 }

	assert.equal( resizeIfChanged( renderer, state, 2, 1280, 720 ), true )
	assert.deepEqual( calls, [['dpr', 2], ['size', 1280, 720]] )

	assert.equal( resizeIfChanged( renderer, state, 2, 1280, 720 ), false )
	assert.equal( calls.length, 2, 'identical resize should not touch setSize' )
} )

test( 'uploadWithoutMapping stages mappedAtCreation buffers through writeBuffer and unwraps cleanly', () => {
	const created = []
	const writes = []
	const device = {
		createBuffer( desc ) {
			created.push( desc )
			return {
				desc,
				unmap() {},
				destroy() {},
			}
		},
		queue: {
			writeBuffer( buf, dstOffset, data, srcOffset, byteLength ) {
				writes.push( { buf, dstOffset, copy: new Uint32Array( data.slice( srcOffset, srcOffset + byteLength ) ) } )
			},
		},
	}

	const wrapper = uploadWithoutMapping( device, true )
	const buf = device.createBuffer( { size: 16, usage: 0x0020, mappedAtCreation: true } )
	assert.equal( created[0].mappedAtCreation, false )
	assert.equal( ( created[0].usage & 0x0008 ) !== 0, true, 'adds COPY_DST' )

	new Uint32Array( buf.getMappedRange() ).set( [10, 20, 30, 40] )
	buf.unmap()
	assert.equal( writes.length, 1 )
	assert.deepEqual( Array.from( writes[0].copy ), [10, 20, 30, 40] )

	wrapper.unwrap()
	device.createBuffer( { size: 16, usage: 0x0020, mappedAtCreation: true } )
	assert.equal( created[1].mappedAtCreation, true, 'native createBuffer restored after unwrap' )
} )

test( 'startCompileLanes mirrors shaders and pipelines on WebKit and restores methods on dispose', () => {
	assert.equal( resolveCompileLaneCount( '', SAFARI_UA ), 1 )
	assert.equal( resolveCompileLaneCount( '', CHROME_UA ), 0 )
	assert.equal( resolveCompileLaneCount( '?lanes=2', CHROME_UA ), 2 )

	const posted = []
	const device = {
		createShaderModule( desc ) { return { code: desc.code } },
		createRenderPipelineAsync( desc ) { return Promise.resolve( desc ) },
	}
	const origShader = device.createShaderModule
	const lanes = startCompileLanes( device, {
		search: '',
		nav: SAFARI_UA,
		createWorker: () => ( {
			postMessage( msg ) { posted.push( msg ) },
			terminate() {},
		} ),
	} )

	const mod = device.createShaderModule( { code: '@vertex fn main() -> @builtin(position) vec4f { return vec4f(0); }' } )
	device.createRenderPipelineAsync( { layout: 'auto', vertex: { module: mod, entryPoint: 'main' } } )
	lanes.preload( { shaders: ['code'], pipelines: [{ vertex: { shader: 0 } }] } )
	lanes.dispose()

	assert.equal( device.createShaderModule, origShader )
	assert.deepEqual( posted.map( m => m.type ), ['shader', 'compile', 'preload', 'close'] )
} )

function moduleDevice() {
	const native = []
	const calls = []
	const device = {
		createShaderModule( desc ) {
			const module = { code: desc.code, getCompilationInfo: () => Promise.resolve( { messages: [desc.code] } ) }
			native.push( module )
			return module
		},
		createRenderPipeline( desc ) {
			calls.push( desc )
			return { desc }
		},
		createRenderPipelineAsync( desc ) {
			calls.push( desc )
			return Promise.resolve( { desc } )
		},
		createComputePipelineAsync( desc ) {
			calls.push( desc )
			return Promise.resolve( { desc } )
		},
	}
	return { device, native, calls }
}

test( 'installFreshShaderModules hands out stand-ins and gives each pipeline call native modules nobody keeps', async () => {
	assert.equal( useFreshShaderModules( '' ), false )
	assert.equal( useFreshShaderModules( '?freshmodules=on' ), true )
	assert.equal( useFreshShaderModules( '?freshmodules=off' ), false )

	const { device, native, calls } = moduleDevice()
	const nativeCreate = device.createShaderModule
	assert.deepEqual( installFreshShaderModules( device, false ), { count: 0 } )
	assert.equal( device.createShaderModule, nativeCreate )

	const fresh = installFreshShaderModules( device, true )
	assert.equal( installFreshShaderModules( device, true ), fresh, 'once per device' )

	// Three refills one descriptor for every module.
	const reused = { code: 'vertex', label: 'v' }
	const vertex = device.createShaderModule( reused )
	reused.code = 'fragment'
	reused.label = 'f'
	const fragment = device.createShaderModule( reused )
	assert.equal( native.length, 0, 'no native module before a pipeline needs one' )
	assert.equal( Object.prototype.toString.call( vertex ), '[object GPUShaderModule]' )
	assert.equal( vertex.label, 'v' )

	const descriptor = { layout: 'auto', vertex: { module: vertex, entryPoint: 'main' }, fragment: { module: fragment, entryPoint: 'main', targets: [] } }
	await device.createRenderPipelineAsync( descriptor )
	device.createRenderPipeline( descriptor )
	assert.deepEqual( calls.map( call => [call.vertex.module.code, call.fragment.module.code] ), [['vertex', 'fragment'], ['vertex', 'fragment']] )
	assert.notEqual( calls[1].vertex.module, calls[0].vertex.module, 'a native module per call' )
	assert.equal( descriptor.vertex.module, vertex, 'the caller keeps its stand-ins' )

	// One stand-in in both stages makes one native module; native modules pass as they are.
	device.createRenderPipeline( { vertex: { module: vertex }, fragment: { module: vertex, targets: [] } } )
	assert.equal( calls[2].vertex.module, calls[2].fragment.module )
	const passed = { vertex: { module: native[0] } }
	device.createRenderPipeline( passed )
	assert.equal( calls[3], passed )

	await device.createComputePipelineAsync( { layout: 'auto', compute: { module: device.createShaderModule( { code: 'compute' } ) } } )
	assert.equal( calls[4].compute.module.code, 'compute' )
	assert.deepEqual( await vertex.getCompilationInfo(), { messages: ['vertex'] } )
	assert.equal( fresh.count, 7 )
	assert.equal( native.length, 7 )
} )

test( 'installFreshShaderModules stand-ins survive shared compiles, which copy descriptors and put methods back', async () => {
	const { device, calls } = moduleDevice()
	installFreshShaderModules( device, true )
	const swapping = device.createRenderPipelineAsync
	const scope = sharePipelineCompiles( device, { limit: 1 } )
	const module = device.createShaderModule( { code: 'shared' } )
	await Promise.all( [
		device.createRenderPipelineAsync( { layout: 'auto', vertex: { module, entryPoint: 'a' } } ),
		device.createRenderPipelineAsync( { layout: 'auto', vertex: { module, entryPoint: 'b' } } ),
	] )
	assert.deepEqual( calls.map( call => call.vertex.module.code ), ['shared', 'shared'] )
	scope.close()
	assert.equal( device.createRenderPipelineAsync, swapping )
} )

test( 'yieldByTasks installs a MessageChannel scheduler.yield polyfill on WebKit', async () => {
	const scope = { MessageChannel }
	assert.equal( yieldByTasks( scope, '', SAFARI_UA ), true )
	assert.equal( typeof scope.scheduler?.yield, 'function' )
	await scope.scheduler.yield()
} )
