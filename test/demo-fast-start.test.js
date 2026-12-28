import assert from 'node:assert/strict'
import test from 'node:test'

import { PMREMGenerator, WebGPUBackend, WebGPURenderer } from 'three/webgpu'

import { firstCompleteFrame, installFastStart } from '../demo/src/standalone/fastStart.js'

// Pipelines compile side by side at the start, and three skips a draw whose pipeline is on its way: whatever is
// drawn or computed only once must not stay black for it.
test( 'the first complete frame has its reflection maps and its bloom', async () => {
	const log = []
	const asked = new Set()
	const compiled = new Set()

	// three, reduced to what a start needs. A skipped draw is logged in parentheses.
	const draw = name => {
		if ( !asked.has( name ) ) renderer.backend.createRenderPipeline( { name }, null )
		asked.add( name )
		log.push( compiled.has( name ) ? name : `(${name})` )
	}
	const compile = async name => { compiled.add( await name ) }
	WebGPUBackend.prototype.createRenderPipeline = ( { name }, promises ) => promises ? promises.push( compile( name ) ) : compiled.add( name )
	const fromScene = PMREMGenerator.prototype.fromScene = ( scene, sigma, near, far, { renderTarget = 'map' } = {} ) => {
		draw( 'studio' )
		return renderTarget
	}
	WebGPURenderer.prototype.compute = ( { name } ) => log.push( name )
	WebGPURenderer.prototype.compileComputeAsync = ( { name } ) => compile( name )
	const backend = Object.assign( Object.create( WebGPUBackend.prototype ), {
		isWebGPUBackend: true,
		device: { queue: { onSubmittedWorkDone: async () => {} } },
		get: () => ( {} ),
	} )
	const renderer = Object.assign( Object.create( WebGPURenderer.prototype ), { backend } )

	installFastStart()
	// A demo's init(): it frees the studio as soon as its reflection map is drawn.
	let freed = 0
	const material = { dispose: () => { freed++ } }
	const studio = { traverse: visit => visit( { material } ) }
	assert.equal( new PMREMGenerator( renderer ).fromScene( studio, 0.04 ), 'map' )
	asked.delete( 'studio' )
	material.dispose()
	renderer.compute( { name: 'positions' } )

	const bloom = { name: 'bloom', everyFrame: true }
	await firstCompleteFrame( renderer, { render: () => {
		draw( 'line' )
		renderer.compute( bloom )
	} } )
	assert.deepEqual( log, ['(studio)', 'positions', '(line)', 'studio', 'line', 'bloom'] )
	assert.equal( freed, 2, 'the studio is freed again after its second drawing' )

	// From then on three draws, compiles and computes as it always does.
	assert.equal( PMREMGenerator.prototype.fromScene, fromScene )
	draw( 'late line' )
	renderer.compute( { name: 'late bloom', everyFrame: true } )
	assert.deepEqual( log.slice( 6 ), ['late line', 'late bloom'] )
} )
