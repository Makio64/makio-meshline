import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const read = path => readFile( new URL( `../${path}`, import.meta.url ), 'utf8' )

test( 'the Fur Dance orbit stops above the floor instead of dipping under it', async () => {
	const [source, orbit] = await Promise.all( [
		read( 'demo/src/demos/furDance.js' ),
		read( 'demo/src/makio/three/controls/OrbitControl.js' ),
	] )
	const setup = source.slice( source.indexOf( 'stage3d.orbit( this.fitRadius(), {' ) )
	const options = setup.slice( 0, setup.indexOf( '} )' ) )
	const option = name => Number( options.match( new RegExp( `\\b${name}: ([0-9.]+)` ) )?.[1] )

	// The orbit swings around the middle of the floor, so an angle past 90° takes the camera under it.
	assert.ok( option( 'maxPhi' ) < Math.PI / 2 || option( 'minHeight' ) > 0, 'the camera can go under the floor' )
	const place = orbit.slice( orbit.indexOf( '\tplace() {' ), orbit.indexOf( '\t_isGuiEvent' ) )
	assert.match( place, /this\.minHeight/, 'OrbitControl.place() should keep the camera above minHeight' )
} )
