import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, test } from 'node:test'

import { FileLoader } from 'three/webgpu'

import vue from '../demo/node_modules/@vitejs/plugin-vue/dist/index.mjs'
import { createServer } from '../demo/node_modules/vite/dist/node/index.js'

// Demos share one stage. A demo left while its init() still awaits finishes that init later, and
// whatever it adds then must not end up in the next demo. These tests run the real ExampleView.vue
// against a stage that records what happens to it.

const require = createRequire( new URL( '../demo/package.json', import.meta.url ) )
const { createRenderer, h, nextTick, provide, ref, shallowRef, ssrContextKey } = require( 'vue' )

const log = []
// The demo modules ExampleView asked for, in order.
const loaded = []
const signal = () => {
	const handlers = new Set()
	return { handlers, add: handler => handlers.add( handler ), remove: handler => handlers.delete( handler ) }
}
const stage = { width: 800, height: 600, onUpdate: signal(), onResize: signal() }
const stage3d = {
	backend: 'test',
	renderer: null,
	scene: [],
	owned: [],
	add( ...objects ) { this.scene.push( ...objects ) },
	own( resource ) {
		this.owned.push( resource )
		return resource
	},
	listen( source, ...args ) {
		source.add( ...args )
		this.own( () => source.remove( ...args ) )
	},
	clearDemo() {
		log.push( 'clearDemo' )
		for ( const resource of this.owned.splice( 0 ).reverse() ) resource()
		this.scene.length = 0
	},
}
const demos = {}
// A test can replace how a demo module loads: slower, or failing.
const loads = {}
globalThis.__exampleView = {
	stage,
	stage3d,
	store: { contentLoaded: ref( false ), menuOpen: ref( false ) },
	resolveDemoMeta: id => demos[id] && {
		id, title: id, subtitle: '', blurb: '', sourceFile: `${id}.js`,
		load: () => {
			loaded.push( id )
			return loads[id]?.() ?? Promise.resolve( { default: demos[id] } )
		},
	},
	describeDemoFailure: ( phase, error ) => ( { phase, eyebrow: '', title: '', summary: String( error?.message ?? error ), guidance: [], detail: '' } ),
}
const FAKES = {
	'@/demoMeta': 'export const resolveDemoMeta = id => globalThis.__exampleView.resolveDemoMeta( id )',
	'@/makio/core/stage': 'export default globalThis.__exampleView.stage',
	'@/makio/three/stage3d': 'export default globalThis.__exampleView.stage3d',
	'@/store': 'export const { contentLoaded, menuOpen } = globalThis.__exampleView.store',
	'@/utils/demoFailure': 'export const describeDemoFailure = ( ...args ) => globalThis.__exampleView.describeDemoFailure( ...args )',
	// What the real stage3d.js imports, for the download test.
	'../core/stage': 'export default globalThis.__exampleView.stage',
	'./controls/OrbitControl': 'export default class OrbitControl {}',
}

const hostRenderer = createRenderer( {
	patchProp() {},
	insert( child, parent ) { child.parent = parent },
	remove( child ) { child.parent = null },
	createElement: type => ( { type } ),
	createText: text => ( { type: 'text', text } ),
	createComment: text => ( { type: 'comment', text } ),
	setText() {},
	setElementText() {},
	parentNode: node => node.parent ?? null,
	nextSibling: () => null,
} )

// Its own cache, so a running `pnpm dev` keeps the demo's.
const cacheDir = mkdtempSync( join( tmpdir(), 'meshline-view-lifetime-' ) )
// Started before any test is declared, so after() always has a server to close, even when a
// name filter leaves no test of this file to run.
globalThis.window = new EventTarget()
const vite = await createServer( {
	root: new URL( '../demo', import.meta.url ).pathname,
	configFile: false,
	cacheDir,
	optimizeDeps: { noDiscovery: true },
	plugins: [
		vue(),
		{
			name: 'example-view-fakes',
			enforce: 'pre',
			resolveId: id => id in FAKES ? `\0${id}` : undefined,
			load: id => id.startsWith( '\0' ) ? FAKES[id.slice( 1 )] : undefined,
			// import.meta.hot does not exist here: the hot update test lends ExampleView one.
			transform: ( code, id ) => id.endsWith( '/src/ExampleView.vue' ) ? code.replaceAll( 'import.meta.hot', 'globalThis.__exampleView.hot' ) : undefined,
		},
	],
	server: { middlewareMode: true },
	appType: 'custom',
	logLevel: 'silent',
} )

after( async () => {
	await vite.close()
	rmSync( cacheDir, { recursive: true, force: true } )
	delete globalThis.window
	delete globalThis.__exampleView
} )

// A fresh evaluation of ExampleView.vue, as a hot update makes one.
async function loadExampleView() {
	vite.moduleGraph.invalidateAll()
	const { default: component } = await vite.ssrLoadModule( '/src/ExampleView.vue' )
	component.render = () => null
	return component
}
const ExampleView = await loadExampleView()

beforeEach( () => {
	log.length = 0
	loaded.length = 0
	stage3d.scene.length = 0
	stage3d.owned.length = 0
	stage.onUpdate.handlers.clear()
	for ( const map of [demos, loads] ) for ( const id of Object.keys( map ) ) delete map[id]
} )

// Lets every pending promise and Vue update run.
const flush = () => new Promise( resolve => setImmediate( resolve ) )

// A router stand-in: one ExampleView keyed by the demo id, re-mounted when the id changes.
async function openDemos( id ) {
	const current = ref( id )
	const component = shallowRef( ExampleView )
	const view = ref( null )
	const app = hostRenderer.createApp( {
		setup() {
			// The component is compiled for SSR, which registers itself with this context.
			provide( ssrContextKey, { modules: new Set() } )
			return () => h( component.value, { key: current.value, ref: view } )
		},
	} )
	app.config.globalProperties.$router = { get params() { return { id: current.value } } }
	app.mount( { type: 'root' } )
	await flush()
	return {
		view,
		async open( next ) {
			current.value = next
			await nextTick()
			await flush()
		},
		// What Vue's hot reload does: the same demo, re-mounted from a re-evaluated ExampleView.
		async swap( next ) {
			component.value = next
			await nextTick()
			await flush()
		},
		async close() {
			app.unmount()
			await flush()
		},
	}
}

// A demo whose init() adds to the stage, then waits for `gate` before adding more. Release every gate
// before the test ends: ExampleView makes each next demo wait for it, in later tests too.
function gatedDemo( name, { fail = false, late = () => {} } = {} ) {
	let release
	const gate = new Promise( resolve => { release = resolve } )
	demos[name] = class {
		update = () => {}
		async init() {
			log.push( `${name}:init` )
			stage3d.add( `${name}:early` )
			stage3d.own( () => log.push( `${name}:early released` ) )
			await gate
			log.push( `${name}:late` )
			stage3d.add( `${name}:late` )
			stage3d.own( () => log.push( `${name}:late released` ) )
			late()
			if ( fail ) throw new Error( `${name} failed late` )
		}
		dispose() { log.push( `${name}:dispose` ) }
		show() { log.push( `${name}:show` ) }
	}
	return release
}

function plainDemo( name ) {
	demos[name] = class {
		update = () => {}
		async init() {
			log.push( `${name}:init` )
			stage3d.add( name )
		}
	}
	return demos[name]
}

async function quietly( run ) {
	const errors = []
	const { error } = console
	console.error = ( ...args ) => errors.push( args )
	try {
		await run()
	} finally {
		console.error = error
	}
	return errors
}

test( 'a demo left during init() finishes and is cleared before the next demo starts', async () => {
	const release = gatedDemo( 'slow' )
	plainDemo( 'next' )
	const router = await openDemos( 'slow' )
	assert.deepEqual( log, ['slow:init'] )

	await router.open( 'next' )
	// Leaving disposes the demo and clears what it built so far; the next demo loads, then waits.
	assert.deepEqual( log, ['slow:init', 'slow:dispose', 'clearDemo', 'slow:early released'] )
	assert.deepEqual( stage3d.scene, [] )
	assert.deepEqual( loaded, ['slow', 'next'] )

	release()
	await flush()
	assert.deepEqual( log.slice( 4 ), ['slow:late', 'clearDemo', 'slow:late released', 'next:init'] )
	assert.deepEqual( stage3d.scene, ['next'] )
	assert.equal( stage3d.owned.length, 1 ) // next's update subscription
	assert.deepEqual( [...stage.onUpdate.handlers], [router.view.value.example.update] )
	assert.equal( router.view.value.isInitialized, true )
	await router.close()
} )

test( 'a demo left while it waits for the previous one never starts', async () => {
	const release = gatedDemo( 'slow' )
	plainDemo( 'skipped' )
	plainDemo( 'next' )
	const router = await openDemos( 'slow' )
	await router.open( 'skipped' )
	await router.open( 'next' )
	assert.equal( log.includes( 'skipped:init' ), false )
	assert.equal( log.includes( 'next:init' ), false )

	release()
	await flush()
	assert.equal( log.includes( 'skipped:init' ), false )
	assert.deepEqual( log.slice( -4 ), ['slow:late', 'clearDemo', 'slow:late released', 'next:init'] )
	assert.deepEqual( stage3d.scene, ['next'] )
	await router.close()
} )

test( 'a demo left while its module loads does not hold up the next one', async () => {
	let finishLoad
	loads.lazy = () => new Promise( resolve => { finishLoad = resolve } )
	plainDemo( 'lazy' )
	plainDemo( 'next' )
	const router = await openDemos( 'lazy' )
	await router.open( 'next' )
	assert.deepEqual( log, ['next:init'] )

	finishLoad( { default: demos.lazy } )
	await flush()
	assert.deepEqual( log, ['next:init'] )
	await router.close()
} )

test( 'a demo whose module fails to load does not hold up the next one', async () => {
	loads.missing = () => Promise.reject( new Error( 'chunk failed' ) )
	plainDemo( 'missing' )
	plainDemo( 'next' )
	let router
	const errors = await quietly( async () => {
		router = await openDemos( 'missing' )
	} )
	assert.equal( errors.length, 1 )
	assert.equal( router.view.value.failure.phase, 'load' )
	assert.equal( router.view.value.failure.summary, 'chunk failed' )

	await router.open( 'next' )
	assert.deepEqual( log, ['next:init'] )
	await router.close()
} )

test( 'a dead init() that rejects is still cleared, and the next demo shows no failure', async () => {
	const release = gatedDemo( 'doomed', { fail: true } )
	plainDemo( 'next' )
	const router = await openDemos( 'doomed' )
	await router.open( 'next' )

	const errors = await quietly( async () => {
		release()
		await flush()
	} )
	assert.deepEqual( errors, [] )
	assert.deepEqual( log.slice( -4 ), ['doomed:late', 'clearDemo', 'doomed:late released', 'next:init'] )
	assert.deepEqual( stage3d.scene, ['next'] )
	assert.equal( router.view.value.failure, null )
	await router.close()
} )

test( 'an error raised while a view waits for the previous demo is not taken for its own', async () => {
	const release = gatedDemo( 'slow' )
	plainDemo( 'next' )
	const router = await openDemos( 'slow' )
	await router.open( 'next' )

	const errors = await quietly( async () => {
		// Only the demo being left runs code now.
		window.dispatchEvent( Object.assign( new Event( 'error' ), { error: new Error( 'a late error' ) } ) )
		window.dispatchEvent( Object.assign( new Event( 'unhandledrejection' ), { reason: new Error( 'a late rejection' ) } ) )
		release()
		await flush()
	} )
	assert.deepEqual( errors, [] )
	assert.equal( router.view.value.failure, null )
	assert.deepEqual( stage3d.scene, ['next'] )
	await router.close()
} )

test( 'a demo that fails while its init() awaits leaves nothing for the next demo', async () => {
	const release = gatedDemo( 'broken' )
	plainDemo( 'next' )
	const router = await openDemos( 'broken' )

	const errors = await quietly( async () => {
		window.dispatchEvent( Object.assign( new Event( 'error' ), { error: new Error( 'an asset failed' ) } ) )
		await flush()
		release()
		await flush()
	} )
	assert.equal( errors.length, 1 )
	assert.equal( router.view.value.failure.phase, 'init' )
	// What the init added after the failure is cleared once it settles, and the demo is never shown.
	assert.deepEqual( stage3d.scene, [] )
	assert.equal( stage3d.owned.length, 0 )
	assert.equal( log.includes( 'broken:show' ), false )

	await router.open( 'next' )
	assert.deepEqual( stage3d.scene, ['next'] )
	await router.close()
} )

test( 'a demo whose dispose() throws still has its stage cleared', async () => {
	demos.brittle = class {
		async init() { stage3d.add( 'brittle' ) }
		dispose() { throw new Error( 'dispose failed' ) }
	}
	plainDemo( 'next' )
	const router = await openDemos( 'brittle' )

	const errors = await quietly( () => router.open( 'next' ) )
	assert.equal( errors.length, 1 )
	assert.deepEqual( log, ['clearDemo', 'next:init'] )
	assert.deepEqual( stage3d.scene, ['next'] )
	await router.close()
} )

test( 'a release that throws while a dead init() is cleared does not hold up the next demo', async () => {
	const release = gatedDemo( 'leaky', { late: () => stage3d.own( () => { throw new Error( 'release failed' ) } ) } )
	plainDemo( 'next' )
	const router = await openDemos( 'leaky' )
	await router.open( 'next' )

	const errors = await quietly( async () => {
		release()
		await flush()
	} )
	assert.equal( errors.length, 1 )
	assert.equal( log.at( -1 ), 'next:init' )
	await router.close()
} )

test( 'leaving a demo stops its downloads, so the next demo does not wait for them', async () => {
	const { default: realStage3d } = await vite.ssrLoadModule( '/src/makio/three/stage3d.js' )
	// Accepts each request and never answers, like a stalled download.
	const server = createHttpServer( () => {} )
	await new Promise( resolve => server.listen( 0, '127.0.0.1', resolve ) )
	const url = `http://127.0.0.1:${server.address().port}/model.glb`
	let timer
	try {
		const manager = realStage3d.loadingManager()
		const download = new FileLoader( manager ).loadAsync( url )
		realStage3d.clearDemo()
		// What a model asks for once its demo was left, such as a decoder, fails at once too.
		const late = new FileLoader( manager ).loadAsync( `${url}?decoder` )
		const stalled = new Promise( resolve => { timer = setTimeout( resolve, 2000, 'still downloading' ) } )
		const outcome = promise => Promise.race( [promise.then( () => 'loaded', error => error.name ), stalled] )
		assert.deepEqual( await Promise.all( [outcome( download ), outcome( late )] ), ['AbortError', 'AbortError'] )
	} finally {
		clearTimeout( timer )
		server.closeAllConnections()
		server.close()
	}
} )

test( 'every model a demo awaits downloads through a loading manager the stage aborts', async () => {
	const root = new URL( '../demo/src/', import.meta.url )
	const files = ( await readdir( root, { recursive: true } ) ).filter( name => /\.(?:js|vue)$/.test( name ) )
	const sources = await Promise.all( files.map( async name => ( { name, text: await readFile( new URL( name, root ), 'utf8' ) } ) ) )
	const loading = sources.filter( ( { text } ) => text.includes( '.loadAsync(' ) )
	assert.ok( loading.length > 0 )
	for ( const { name, text } of loading ) {
		const built = text.match( /new \w+Loader\(/g ) ?? []
		const managed = text.match( /new \w+Loader\( (?:stage3d\.loadingManager\(\)|manager) \)/g ) ?? []
		assert.equal( managed.length, built.length, `${name} builds a loader without stage3d.loadingManager()` )
		if ( managed.some( call => call.endsWith( '( manager )' ) ) ) assert.match( text, /const manager = stage3d\.loadingManager\(\)/, name )
	}
} )

test( 'a view re-mounted by a hot update waits for the one it replaced', async () => {
	globalThis.__exampleView.hot = { data: {} }
	try {
		const release = gatedDemo( 'slow' )
		const router = await openDemos( 'slow' )
		// Saving the demo re-evaluates ExampleView.vue too, and Vue re-mounts the view from it.
		plainDemo( 'slow' )
		await router.swap( await loadExampleView() )
		assert.deepEqual( log, ['slow:init', 'slow:dispose', 'clearDemo', 'slow:early released'] )

		release()
		await flush()
		assert.deepEqual( log.slice( 4 ), ['slow:late', 'clearDemo', 'slow:late released', 'slow:init'] )
		assert.deepEqual( stage3d.scene, ['slow'] )
		assert.equal( stage3d.owned.length, 1 )
		await router.close()
	} finally {
		delete globalThis.__exampleView.hot
	}
} )
