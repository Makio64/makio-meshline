/** Schlieren view of the Wind Tunnel demo: optics that turn the density of the air into light and shadow. None of it is MeshLine API. */
import './windTunnelCaption.styl'

import { dot, Fn, If, interleavedGradientNoise, length, mix, pass, screenCoordinate, screenSize, screenUV, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { Color, MathUtils, Mesh, MeshBasicNodeMaterial, Scene, Vector2 } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile, noUI } from '@/makio/utils/detect'

// Seconds the view takes to come up or to go.
const FADE_SECONDS = 0.9
// Texels of the plate across which the optics compare the air, and how much each pair counts: a fine one
// for the filaments, a wide one for the pressure that builds around the car.
const FINE = 0.75
const BROAD = 4.5
// The most texels the plate ever holds, and the share of the screen it shrinks to while nobody looks at it.
const PLATE_TEXELS = 1.3e6
const PARKED = 0.01
const FINE_GAIN = 0.55
const BROAD_GAIN = 0.5
// The direction the knife edge cuts the beam along: nearly upright, so streams that run along the tunnel stand out in relief.
const KNIFE = [0.3, 0.95]
// The evenly lit field of the mirror, and the light and the dark a gradient bends it to.
const FIELD = [0.22, 0.27, 0.33]
const LIGHT = [2.2, 2, 1.7]
const DARK = [0.004, 0.008, 0.02]

const _size = new Vector2()

/**
 * A second picture of the tunnel for `lens`, the glow pass of the stage. Whatever is added to `scene`
 * adds the density of its air to the red channel; `carRoot` stops the beam, so it shows as a silhouette.
 * The optics light a pixel by how fast that density changes across it, as a knife edge does in a real tunnel.
 *
 * Returns `{ scene, set( on ), update( seconds ) }`.
 */
export function createSchlierenView( carRoot, { lit, show } ) {
	const amount = uniform( 0 )
	// Screen pixels to a texel of the plate.
	const texel = uniform( 1 )

	const scene = new Scene()
	scene.background = new Color( 0x000000 )

	// The silhouette goes to the green channel, where no line writes. Nothing here hides anything else, so nothing tests depth.
	const body = stage3d.own( new MeshBasicNodeMaterial( { depthTest: false, depthWrite: false } ) )
	body.colorNode = vec3( 0, 1, 0 )
	carRoot.updateWorldMatrix( true, true )
	carRoot.traverse( node => {
		if ( !node.isMesh ) return
		const shape = new Mesh( node.geometry, body )
		shape.matrixAutoUpdate = false
		shape.matrix.copy( node.matrixWorld )
		scene.add( shape )
	} )
	// clearDemo() only empties the stage's own scene: the lines added to this one leave with it.
	stage3d.own( () => {
		for ( const object of [...scene.children] ) {
			if ( object.material !== body ) object.dispose()
		}
	} )

	// The plate is soft by nature, so a texel to a CSS pixel is all it resolves; skip MSAA on mobile.
	const beam = stage3d.own( pass( scene, stage3d.camera, { samples: isMobile ? 0 : 4, depthBuffer: false, storeMultisampledColorBuffer: false } ) )
	beam.setResolutionScale( PARKED )
	const air = beam.getTextureNode()

	const picture = Fn( () => {
		const result = lit.toVar()

		// A uniform branch: the optics cost nothing while the view is off.
		If( amount.greaterThan( 0 ), () => {
			const pixel = vec2( texel ).div( screenSize ).toVar()
			const across = reach => {
				const tap = ( x, y ) => air.sample( screenUV.add( vec2( x, y ).mul( reach ).mul( pixel ) ) ).toVar()
				return { right: tap( 1, 0 ), left: tap( -1, 0 ), up: tap( 0, 1 ), down: tap( 0, -1 ) }
			}
			const slope = ( { right, left, up, down } ) => vec2( right.r.sub( left.r ), up.r.sub( down.r ) )
			const near = across( FINE )

			// The knife edge cuts the beam along one direction: air that thickens across it bends light past the edge, air that thins bends it into it.
			const bent = dot( slope( near ).mul( FINE_GAIN ).add( slope( across( BROAD ) ).mul( BROAD_GAIN ) ), vec2( ...KNIFE ) ).toVar()
			// The plate saturates gently: strong gradients crowd towards white and black without flattening.
			const cut = bent.div( bent.abs().add( 1 ) ).toVar()
			// The field of the mirror: evenly lit, a little less towards its rim.
			const rim = length( screenUV.sub( 0.5 ).mul( vec2( screenSize.x.div( screenSize.y ), 1 ) ) )
			const field = vec3( ...FIELD ).mul( smoothstep( 1.1, 0.2, rim ).mul( 0.5 ).add( 0.5 ) )
			const tone = mix( mix( field, vec3( ...LIGHT ), cut.max( 0 ) ), vec3( ...DARK ), cut.negate().max( 0 ) )
			// Film grain, as on the plate of a schlieren photograph.
			const grain = interleavedGradientNoise( screenCoordinate ).sub( 0.5 ).mul( 0.07 ).add( 1 )

			// The body blocks the beam, and light bends round its outline.
			const mask = near.right.g.add( near.left.g ).add( near.up.g ).add( near.down.g ).mul( 0.25 ).toVar()
			const outline = mask.mul( mask.oneMinus() ).mul( 4 )
			const plate = mix( tone.mul( grain ), vec3( ...DARK ), smoothstep( 0.2, 0.8, mask ) ).add( vec3( ...LIGHT ).mul( outline ).mul( 0.05 ) )

			result.assign( mix( lit, vec4( plate, 1 ), amount ) )
		} )
		return result
	} )()
	const caption = createCaption()
	let on = false
	let showing = false
	let progress = 0
	let lastScale = PARKED

	return {
		scene,
		set( value ) {
			on = value
			caption?.classList.toggle( 'is-hidden', !on )
		},
		update( seconds ) {
			progress = MathUtils.clamp( progress + ( on ? seconds : -seconds ) / FADE_SECONDS, 0, 1 )
			amount.value = MathUtils.smootherstep( progress, 0, 1 )
			scene.visible = progress > 0
			// Detach `beam` from the render pipeline while Schlieren is off so it compiles and runs only when viewed.
			const active = progress > 0
			if ( active !== showing ) {
				showing = active
				show( active ? picture : lit )
			}

			// The plate only takes its memory while it shows. Its pipelines do not depend on its size.
			let scale = PARKED
			if ( active ) {
				const { renderer } = stage3d
				const { width, height } = renderer.getDrawingBufferSize( _size )
				scale = Math.min( 1 / renderer.getPixelRatio(), Math.sqrt( PLATE_TEXELS / ( width * height ) ) )
			}
			if ( scale !== lastScale ) {
				lastScale = scale
				texel.value = 1 / scale
				beam.setResolutionScale( scale )
			}
		},
	}
}

/** What the picture shows, in the corner the pressure map keeps its scale in. */
function createCaption() {
	if ( noUI ) return null

	const caption = stage3d.own( document.createElement( 'div' ) )
	caption.className = 'TunnelCaption is-hidden'
	caption.textContent = 'Light bends where the air changes density'
	document.body.appendChild( caption )
	return caption
}
