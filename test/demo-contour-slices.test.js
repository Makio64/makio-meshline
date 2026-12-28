import assert from 'node:assert/strict'
import test from 'node:test'

import { BoxGeometry, CylinderGeometry, TorusGeometry } from 'three'

import { sliceMesh } from '../demo/src/utils/contourSlices.js'

const mesh = ( ...geometries ) => {
	const positions = []
	const normals = []
	const index = []
	for ( const geometry of geometries ) {
		const base = positions.length / 3
		positions.push( ...geometry.attributes.position.array )
		normals.push( ...geometry.attributes.normal.array )
		index.push( ...Array.from( geometry.index.array, vertex => vertex + base ) )
	}
	return { positions, normals, index }
}
const near = ( actual, expected, tolerance ) => assert.ok( Math.abs( actual - expected ) <= tolerance, `${actual} is not ${expected} ± ${tolerance}` )
const heights = ( from, to, count ) => Array.from( { length: count }, ( _, i ) => from + ( to - from ) * i / ( count - 1 ) )

test( 'a slice through a cylinder is one evenly sampled circle with outward normals', () => {
	const slices = sliceMesh( mesh( new CylinderGeometry( 1, 1, 4, 96, 1, true ) ), heights( -1.5, 1.5, 7 ), { samples: 64 } )

	assert.equal( slices.length, 7 )
	for ( const outlines of slices ) {
		assert.equal( outlines.length, 1 )
		near( outlines[0].perimeter, Math.PI * 2, 0.01 )
		assert.equal( outlines[0].points.length, 64 )
		outlines[0].points.forEach( ( { x, z, normal }, i, points ) => {
			near( Math.hypot( x, z ), 1, 0.002 )
			near( normal[0] * x + normal[2] * z, 1, 0.002 )
			const next = points[( i + 1 ) % points.length]
			near( Math.hypot( next.x - x, next.z - z ), Math.PI * 2 / 64, 0.002 )
		} )
	}
} )

test( 'every outline starts on the same side and turns the same way', () => {
	for ( const flip of [1, -1] ) {
		const { positions, normals, index } = mesh( new CylinderGeometry( 1, 1, 2, 48, 1, true ) )
		if ( flip < 0 ) index.reverse()
		const [[{ points }]] = sliceMesh( { positions, normals, index }, [0.1, 0.2], { samples: 48 } )
		near( points[0].x, 1, 0.003 )
		assert.ok( points[0].x * points[1].z - points[1].x * points[0].z > 0 )
	}
} )

test( 'a plane that crosses a mesh twice gives both outlines, longest first', () => {
	const legs = mesh( new BoxGeometry( 1, 4, 1 ).translate( -2, 0, 0 ), new BoxGeometry( 2, 4, 2 ).translate( 2, 0, 0 ) )
	const [outlines] = sliceMesh( legs, [0.3, 0.4], { samples: 32 } )

	assert.deepEqual( outlines.map( ( { perimeter } ) => Math.round( perimeter * 1000 ) / 1000 ), [8, 4] )
	assert.ok( outlines[0].points.every( ( { x } ) => x > 0 ) && outlines[1].points.every( ( { x } ) => x < 0 ) )

	// An upright torus is one outline under its hole, two beside it.
	const counts = sliceMesh( mesh( new TorusGeometry( 2, 0.5, 48, 96 ) ), heights( -2.3, 2.3, 5 ) ).map( slice => slice.length )
	assert.deepEqual( counts, [1, 2, 2, 2, 1] )
	assert.equal( sliceMesh( legs, [0.3, 0.4], { most: 1 } )[0].length, 1 )
	assert.equal( sliceMesh( legs, [0.3, 0.4], { shortest: 5 } )[0].length, 1 )
} )

test( 'parts that meet along a seam close into one outline', () => {
	// Two half tubes whose shared edges differ by less than the seam: a scan split into parts.
	const half = ( from, shift ) => new CylinderGeometry( 1, 1, 2, 24, 1, true, from, Math.PI ).translate( shift, 0, 0 )
	const [outlines] = sliceMesh( mesh( half( 0, 0.02 ), half( Math.PI, -0.02 ) ), [0.1, 0.2] )

	assert.equal( outlines.length, 1 )
	near( outlines[0].perimeter, Math.PI * 2, 0.12 )
} )

test( 'a height outside the mesh gives no outline', () => {
	const slices = sliceMesh( mesh( new BoxGeometry( 1, 1, 1 ) ), heights( -0.9, 0.9, 5 ) )
	assert.deepEqual( slices.map( slice => slice.length ), [0, 1, 1, 1, 0] )
} )
