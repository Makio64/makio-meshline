import assert from 'node:assert/strict'
import test from 'node:test'

import { installShaderAudit, isShaderAuditEnabled } from '../demo/src/utils/shaderAudit.js'

// Three's pipeline cache and animation loop, as far as the audit sees them.
class Pipelines {
	constructor() {
		this.caches = new Map()
	}

	_getRenderPipeline( renderObject, stageVertex, stageFragment, cacheKey, promises ) {
		const pipeline = { cacheKey }
		this.caches.set( cacheKey, pipeline )
		promises?.push( Promise.resolve() )
		return pipeline
	}

	_getComputePipeline( computeNode, stageCompute, cacheKey, bindings, promises ) {
		const pipeline = { cacheKey }
		this.caches.set( cacheKey, pipeline )
		promises?.push( Promise.resolve() )
		return pipeline
	}

	_releasePipeline( pipeline ) {
		this.caches.delete( pipeline.cacheKey )
	}
}

class Renderer {
	constructor() {
		this._pipelines = new Pipelines()
		this.info = { frame: 0 }
		this.backend = {}
		this.loop = null
		this.work = null
	}

	setAnimationLoop( callback ) {
		this.loop = callback
	}

	// A frame of three's animation loop: the frame id first, then the app's callback.
	frame( work = null ) {
		this.info.frame++
		this.work = work
		this.loop?.( 0 )
	}

	draw( material, object = 'mesh', context = { renderTarget: null }, promises = null ) {
		const stage = { usedTimes: 0 }
		return this._pipelines._getRenderPipeline( { material: { name: material }, object: { name: object }, context }, stage, { usedTimes: 1 }, `${material}-${object}`, promises )
	}
}

test( 'isShaderAuditEnabled follows ?shaderaudit unless it is off', () => {
	assert.equal( isShaderAuditEnabled( '' ), false )
	assert.equal( isShaderAuditEnabled( '?shaderaudit' ), true )
	assert.equal( isShaderAuditEnabled( '?webgl&shaderaudit=1' ), true )
	assert.equal( isShaderAuditEnabled( '?shaderaudit=off' ), false )
	assert.equal( installShaderAudit( new Renderer(), { search: '' } ), null )
} )

test( 'installShaderAudit warns of pipelines built once a demo plays, and reports their frames', t => {
	const warn = t.mock.method( console, 'warn', () => {} )
	const renderer = new Renderer()
	const stage = { initializing: true }
	const scope = {}
	let clock = 0
	const audit = installShaderAudit( renderer, { stage, scope, search: '?shaderaudit', now: () => clock } )
	assert.equal( scope.__shaders, audit )
	assert.equal( installShaderAudit( renderer, { stage, scope, search: '?shaderaudit' } ), audit, 'once per renderer' )

	renderer.setAnimationLoop( () => renderer.work?.() )
	const prepass = { renderTarget: { texture: { name: 'output' }, samples: 4 }, mrt: { outputNodes: { output: 1, normal: 1 } } }
	renderer.frame( () => renderer.draw( 'Lines', 'ring', prepass ) )
	stage.initializing = false
	// The first frame after init() still loads; the first that builds nothing settles the page.
	renderer.frame( () => renderer.draw( 'Output', 'quad' ) )
	assert.equal( audit.phase, 'loading' )
	renderer.frame()
	assert.equal( audit.phase, 'playing' )

	renderer.frame( () => {
		clock += 30
		renderer.draw( 'Smoke', 'rake' )
	} )
	clock += 20
	renderer.frame( () => {
		renderer._pipelines._getComputePipeline( { name: '', id: 7 }, { usedTimes: 0 }, 'compute-7', [], null )
		renderer.draw( 'Warm', 'later', undefined, [] )
	} )
	// Between frames, as a picker draws in a pointer handler: it counts against the next frame.
	renderer.draw( 'Picker', 'lines' )
	clock += 12
	renderer.frame()
	assert.equal( warn.mock.callCount(), 3 )
	assert.match( warn.mock.calls[0].arguments[0], /mid-play in frame 4: Smoke/ )
	assert.match( warn.mock.calls[2].arguments[0], /mid-play between frames: Picker/ )

	const report = audit.report()
	assert.deepEqual( report.built, { loading: 2, warmup: 1, playing: 3 } )
	assert.deepEqual( report.hitches.map( ( { frame, outside, ms, gapMs, pipelines } ) => ( { frame, outside, ms, gapMs, pipelines } ) ), [
		{ frame: 4, outside: false, ms: 30, gapMs: 50, pipelines: ['Smoke (rake, canvas)'] },
		{ frame: 5, outside: false, ms: 0, gapMs: 12, pipelines: ['compute #7 (compute)'] },
		{ frame: 6, outside: true, ms: 0, gapMs: 12, pipelines: ['Picker (lines, canvas)'] },
	] )
	assert.equal( report.entries[0].pass, 'output[output+normal] x4' )
	assert.equal( report.entries[0].newShaders, 1 )

	// The next demo loads again.
	stage.initializing = true
	renderer.frame( () => renderer.draw( 'Next', 'demo' ) )
	assert.equal( audit.report().built.loading, 3 )
	assert.equal( warn.mock.callCount(), 3 )

	const pipeline = renderer.draw( 'Released', 'mesh' )
	renderer._pipelines._releasePipeline( pipeline )
	assert.equal( audit.report().entries.at( -1 ).released, true )

	audit.dispose()
	assert.equal( Object.hasOwn( renderer._pipelines, '_getRenderPipeline' ), false )
	assert.equal( Object.hasOwn( renderer, 'setAnimationLoop' ), false )
	assert.equal( scope.__shaders, undefined )
	assert.deepEqual( Object.getOwnPropertyDescriptor( stage, 'initializing' ), { value: true, writable: true, enumerable: true, configurable: true } )
} )

test( 'installShaderAudit counts a page that keeps building as playing after two seconds of frames', t => {
	t.mock.method( console, 'warn', () => {} )
	const renderer = new Renderer()
	const audit = installShaderAudit( renderer, { scope: {}, search: '?shaderaudit' } )
	renderer.setAnimationLoop( () => renderer.work?.() )
	for ( let i = 0; i < 121; i++ ) renderer.frame( () => renderer.draw( `Material${i}` ) )
	assert.deepEqual( audit.report().built, { loading: 120, warmup: 0, playing: 1 } )
	audit.dispose()
} )
