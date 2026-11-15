import assert from 'node:assert/strict'
import test from 'node:test'

import {
	isWebKitBrowser,
	keepCoreModeOnWebKit,
	resizeIfChanged,
	resolveCompileLaneCount,
	startCompileLanes,
	uploadWithoutMapping,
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

test( 'yieldByTasks installs a MessageChannel scheduler.yield polyfill on WebKit', async () => {
	const scope = { MessageChannel }
	assert.equal( yieldByTasks( scope, '', SAFARI_UA ), true )
	assert.equal( typeof scope.scheduler?.yield, 'function' )
	await scope.scheduler.yield()
} )
