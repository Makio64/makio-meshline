import { float, Fn, reference, renderGroup, texture, vec2 } from 'three/tsl'

const mapSizes = new WeakMap()

function mapSize( shadow ) {
	let node = mapSizes.get( shadow )
	if ( !node ) {
		node = reference( 'mapSize', 'vec2', shadow ).setGroup( renderGroup )
		mapSizes.set( shadow, node )
	}
	return node
}

/**
 * A `shadow.filterNode` with soft edges and no grain. three's PCF filter turns its five taps by
 * per-pixel noise, which shows as grain once `shadow.radius` widens it. With `PCFShadowMap` the
 * depth texture has a linear compare sampler, so each tap already blends four texels: `taps` by
 * `taps` taps two texels apart weigh a square `2 * taps` texels wide evenly.
 */
export const softShadowFilter = ( taps = 3 ) => Fn( ( { depthTexture, shadowCoord, shadow, depthLayer } ) => {
	const texel = vec2( 1 ).div( mapSize( shadow ) ).toConst()
	let lit = float( 0 )
	for ( let x = 0; x < taps; x++ ) {
		for ( let y = 0; y < taps; y++ ) {
			const offset = vec2( x * 2 - taps + 1, y * 2 - taps + 1 ).mul( texel )
			let depth = texture( depthTexture, shadowCoord.xy.add( offset ) )
			if ( depthTexture.isArrayTexture ) depth = depth.depth( depthLayer )
			lit = lit.add( depth.compare( shadowCoord.z ) )
		}
	}
	return lit.div( taps * taps )
} )
