/** The ground of the grove: low mounds under fallen leaves, and a trodden path. Not a MeshLine. */
import { color, float, length, luminance, mix, positionWorld, sin, smoothstep, texture, varying } from 'three/tsl'
import { CanvasTexture, Mesh, MeshLambertNodeMaterial, PlaneGeometry, RepeatWrapping, SRGBColorSpace } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { random } from '@/makio/utils/random'

// The path runs around the grove, where the camera walks.
export const PATH_RADIUS = 14.4
const PATH_WIDTH = 1.5

const LITTER_SIZE = 1024
// Metres that one tile of fallen leaves covers.
const LITTER_TILE = 3
const LITTER_TONES = ['#a8925e', '#917849', '#786339', '#6d6a38', '#5c4c2f', '#847344', '#bba878', '#66552f']

/** Height of the ground: soft mounds on both sides of the flat path. */
export function groundHeight( x, z ) {
	const mound = Math.sin( x * 0.31 + 1.3 ) * Math.sin( z * 0.27 + 0.4 ) + Math.sin( x * 0.13 - z * 0.17 + 2.1 ) * 1.2 + Math.sin( x * 0.7 + z * 0.55 ) * 0.25
	const beside = Math.min( 1, Math.max( 0, ( Math.abs( Math.hypot( x, z ) - PATH_RADIUS ) - PATH_WIDTH ) / 3 ) )
	return Math.max( 0, mound + 0.9 ) * 0.26 * beside * beside
}

// Fallen bamboo leaves, painted on a tile that repeats.
function paintLitter() {
	const canvas = document.createElement( 'canvas' )
	canvas.width = canvas.height = LITTER_SIZE
	const context = canvas.getContext( '2d' )
	context.fillStyle = '#4b3b25'
	context.fillRect( 0, 0, LITTER_SIZE, LITTER_SIZE )

	const blade = ( x, y, angle, length, width, tone ) => {
		// A blade over an edge of the tile goes on at the other side.
		for ( const dx of [-LITTER_SIZE, 0, LITTER_SIZE] ) {
			for ( const dy of [-LITTER_SIZE, 0, LITTER_SIZE] ) {
				if ( x + dx < -length || x + dx > LITTER_SIZE + length || y + dy < -length || y + dy > LITTER_SIZE + length ) continue
				context.setTransform( Math.cos( angle ), Math.sin( angle ), -Math.sin( angle ), Math.cos( angle ), x + dx, y + dy )
				context.fillStyle = tone
				context.beginPath()
				context.moveTo( -length / 2, 0 )
				context.quadraticCurveTo( -length * 0.1, -width, length / 2, 0 )
				context.quadraticCurveTo( -length * 0.1, width, -length / 2, 0 )
				context.fill()
			}
		}
	}
	for ( let i = 0; i < 4200; i++ ) {
		const x = random( 0, LITTER_SIZE )
		const y = random( 0, LITTER_SIZE )
		const angle = random( 0, Math.PI * 2 )
		const length = random( 28, 64 )
		const width = length * random( 0.09, 0.15 )
		// Its shadow on the leaves under it, then the leaf.
		blade( x + 2.5, y + 3, angle, length * 1.04, width * 1.3, 'rgba(24, 16, 8, .42)' )
		blade( x, y, angle, length, width, LITTER_TONES[Math.floor( random( 0, LITTER_TONES.length ) )] )
	}

	const litter = stage3d.own( new CanvasTexture( canvas ) )
	litter.wrapS = litter.wrapT = RepeatWrapping
	litter.colorSpace = SRGBColorSpace
	litter.anisotropy = 8
	return litter
}

export function createGround() {
	const geometry = new PlaneGeometry( 110, 110, 110, 110 ).rotateX( -Math.PI / 2 )
	const { position } = geometry.attributes
	for ( let i = 0; i < position.count; i++ ) position.setY( i, groundHeight( position.getX( i ), position.getZ( i ) ) )
	geometry.computeVertexNormals()

	const litter = paintLitter()
	const at = positionWorld.xz
	const leaves = texture( litter, at.div( LITTER_TILE ) ).rgb.toVar()
	// Moss grows in patches, which tell the tiles apart.
	const patches = varying( sin( at.x.mul( 0.83 ).add( sin( at.y.mul( 0.61 ) ).mul( 1.7 ) ) ).mul( sin( at.y.mul( 0.97 ).add( sin( at.x.mul( 0.47 ) ).mul( 1.9 ) ) ) ) )
	const moss = color( 0x5F7A2C ).mul( luminance( leaves ).mul( 2.6 ).add( 0.25 ) )
	const path = smoothstep( PATH_WIDTH, PATH_WIDTH * 0.4, length( at ).sub( float( PATH_RADIUS ) ).abs() )

	const material = new MeshLambertNodeMaterial()
	material.colorNode = mix( mix( leaves, moss, smoothstep( -0.1, 0.8, patches ).mul( 0.75 ) ), leaves.mul( 0.55 ).add( color( 0x8A744C ).mul( 0.5 ) ), path )

	const ground = new Mesh( geometry, material )
	ground.receiveShadow = true
	return ground
}
