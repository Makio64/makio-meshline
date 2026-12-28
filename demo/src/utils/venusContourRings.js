/** The statues of Venus & David as matching stacks of outlines, ready for `gpuPositionNode()`. */
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { floor, Fn, sign, vec2, vec3 } from 'three/tsl'
import { BufferGeometry, DataTexture, FloatType, RGBAFormat } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { sliceMesh } from '@/utils/contourSlices'
import { centerAndScaleModel } from '@/utils/modelUtils'
import { times } from '@/utils/points'

const MODEL_SIZE = 12
// A unit vector in one float: its octahedral map, 11 bits an axis, is an integer a float holds exactly.
const NORMAL_STEPS = 2047

const packNormal = ( [x, y, z] ) => {
	const size = Math.abs( x ) + Math.abs( y ) + Math.abs( z )
	let [u, v] = [x / size, y / size]
	if ( z < 0 ) [u, v] = [( 1 - Math.abs( v ) ) * ( u < 0 ? -1 : 1 ), ( 1 - Math.abs( u ) ) * ( v < 0 ? -1 : 1 )]
	return Math.round( ( u * 0.5 + 0.5 ) * NORMAL_STEPS ) * ( NORMAL_STEPS + 1 ) + Math.round( ( v * 0.5 + 0.5 ) * NORMAL_STEPS )
}

export const unpackNormal = Fn( ( [packed] ) => {
	const u = floor( packed.div( NORMAL_STEPS + 1 ) )
	const map = vec2( u, packed.sub( u.mul( NORMAL_STEPS + 1 ) ) ).div( NORMAL_STEPS ).mul( 2 ).sub( 1 )
	const normal = vec3( map, map.x.abs().add( map.y.abs() ).oneMinus() ).toVar()
	normal.xy.subAssign( sign( normal.xy ).mul( normal.z.negate().max( 0 ) ) )
	return normal.normalize()
} )

// One world-space geometry per statue, with only what its slices and its body read.
function mergeModel( model ) {
	const parts = []
	model.traverse( object => {
		if ( !object.isMesh ) return
		const { index, attributes } = object.geometry
		const part = new BufferGeometry().setIndex( index )
		part.setAttribute( 'position', attributes.position ).setAttribute( 'normal', attributes.normal )
		parts.push( part.applyMatrix4( object.matrixWorld ) )
	} )
	return mergeGeometries( parts )
}

const centre = ( { points } ) => ['x', 'z'].map( axis => points.reduce( ( sum, point ) => sum + point[axis], 0 ) / points.length )

// The outline of `candidates` closest to `outline`: where an arm or a leg that only one statue has grows from.
const nearest = ( candidates, outline ) => {
	const [x, z] = centre( outline )
	const reach = candidates.map( candidate => {
		const [cx, cz] = centre( candidate )
		return Math.hypot( cx - x, cz - z )
	} )
	return candidates[reach.indexOf( Math.min( ...reach ) )]
}

/**
 * Load two statues, fit them to the same size and cut both by the same `ringCount` planes. A plane
 * can cross a statue several times, so each ring pairs the outlines of one statue with the other's,
 * and an outline without a pair grows out of the nearest one. Returns:
 * - `geometries`: the statues' bodies
 * - `strands`: per outline from the feet up, its `level` from 0 to 1 and its `alphas`, 0 on a statue without it
 * - `maps`: per statue, one row per strand and one texel per sample: x, y, z and the packed normal
 * - `bottom` and `top` of the stack, and its `pitch` from ring to ring
 */
export async function sampleContourRings( names, ringCount, sampleCount ) {
	const manager = stage3d.loadingManager()
	const draco = new DRACOLoader( manager ).setDecoderPath( '/draco/' )
	const loader = new GLTFLoader( manager ).setDRACOLoader( draco )
	// Leaving Venus aborts the downloads, and the decoder stops either way.
	const gltfs = await Promise.all( names.map( name => loader.loadAsync( `/models/${name}.glb` ) ) ).finally( () => draco.dispose() )

	const bounds = gltfs.map( ( { scene } ) => centerAndScaleModel( scene, MODEL_SIZE ).bounds )
	const bottom = Math.min( ...bounds.map( ( { min } ) => min.y ) )
	const top = Math.max( ...bounds.map( ( { max } ) => max.y ) )
	const pitch = ( top - bottom ) / ringCount
	const heights = times( ringCount, ring => bottom + pitch * ( ring + 0.5 ) )

	const geometries = gltfs.map( ( { scene } ) => mergeModel( scene ) )
	const slices = geometries.map( ( { index, attributes } ) => sliceMesh(
		{ index: index.array, positions: attributes.position.array, normals: attributes.normal.array },
		heights,
		{ samples: sampleCount },
	) )

	const strands = heights.flatMap( ( y, ring ) => {
		const statues = slices.map( statue => statue[ring] )
		return times( Math.max( ...statues.map( outlines => outlines.length ) ), i => {
			const paired = statues.map( outlines => outlines[i] )
			const own = paired.find( Boolean )
			return {
				y,
				level: ( y - bottom ) / ( top - bottom ),
				alphas: paired.map( outline => outline ? 1 : 0 ),
				// Above the shorter statue there is nothing to grow from: its points wait on the axis.
				outlines: paired.map( ( outline, statue ) => outline ?? ( statues[statue].length ? nearest( statues[statue], own ) : null ) ),
			}
		} )
	} )

	const maps = names.map( ( _, statue ) => {
		const texels = new Float32Array( strands.length * sampleCount * 4 )
		strands.forEach( ( { y, outlines }, row ) => {
			for ( let i = 0; i < sampleCount; i++ ) {
				const { x, z, normal } = outlines[statue]?.points[i] ?? { x: 0, z: 0, normal: [0, 1, 0] }
				texels.set( [x, y, z, packNormal( normal )], ( row * sampleCount + i ) * 4 )
			}
		} )
		const map = stage3d.own( new DataTexture( texels, sampleCount, strands.length, RGBAFormat, FloatType ) )
		map.needsUpdate = true
		return map
	} )

	return { geometries, strands, maps, bottom, top, pitch }
}
