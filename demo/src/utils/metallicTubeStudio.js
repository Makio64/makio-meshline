/** Staging of the Metallic Tube demo: the baked reflection studio, the backdrop and the floor. */
import { color, exp, length, mix, positionLocal, positionWorld, smoothstep, uniform, uv, vec3 } from 'three/tsl'
import { AdditiveBlending, BackSide, Mesh, MeshBasicNodeMaterial, PlaneGeometry, PMREMGenerator, Scene, SphereGeometry } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { createMirrorFloor, mirroredBackdrop } from '@/utils/mirrorFloor'

// Softboxes for the reflection studio: [x, y, z, width, height, color, intensity]. Tall strips all
// around, so from any side the chrome mirrors streaks of light with darkness between them.
const STUDIO_SOFTBOXES = [
	[0, 9, 1.5, 14, 5, 0xe8f0ff, 3.4],
	[-9, 2, -3, 2.2, 11, 0x36d9ff, 3],
	[-4, 2, 8.5, 1.6, 11, 0xffffff, 2.2],
	[4, 2, -9, 2.2, 11, 0xffc857, 2.4],
	[9, 2, 3, 2.2, 11, 0xff477e, 2.8],
	[7, 1, -6, 1, 9, 0xffffff, 1.6],
	[-7, 1, 5, 1, 9, 0x7c8cff, 1.8],
]

// Bake a small studio (dark floor, soft horizon, softboxes tinted like the
// orbiting lights) into a PMREM once. Reflecting it through the standard
// environment pipeline keeps the highlights anchored in the world, blurred by
// roughness and tinted by the metal, so they slide over the chrome as the view
// orbits instead of painting fixed bands onto the screen.
export function createStudioEnvironment() {
	const scene = new Scene()

	const direction = positionLocal.normalize()
	const domeMaterial = new MeshBasicNodeMaterial( { side: BackSide } )
	const below = mix( vec3( 0.03, 0.022, 0.035 ), vec3( 0.012, 0.014, 0.022 ), smoothstep( -0.05, -0.6, direction.y ) )
	const above = mix( vec3( 0.12, 0.15, 0.22 ), vec3( 0.025, 0.035, 0.07 ), smoothstep( 0.02, 0.7, direction.y ) )
	domeMaterial.colorNode = mix( below, above, smoothstep( -0.04, 0.04, direction.y ) )
	scene.add( new Mesh( new SphereGeometry( 20, 48, 24 ), domeMaterial ) )

	// Feathered panels add onto the dome, so their reflections fall off softly
	// instead of reading as hard-edged neon strips on a thin tube.
	const edge = uv().sub( 0.5 ).abs().mul( 2 )
	const feather = smoothstep( 0.35, 1, edge.x ).oneMinus().mul( smoothstep( 0.35, 1, edge.y ).oneMinus() )
	STUDIO_SOFTBOXES.forEach( ( [x, y, z, width, height, hex, intensity] ) => {
		const material = new MeshBasicNodeMaterial( { blending: AdditiveBlending, depthWrite: false } )
		material.colorNode = color( hex ).mul( intensity ).mul( feather )
		const panel = new Mesh( new PlaneGeometry( width, height ), material )
		panel.position.set( x, y, z )
		panel.lookAt( 0, 0, 0 )
		scene.add( panel )
	} )

	const pmrem = new PMREMGenerator( stage3d.renderer )
	const target = stage3d.own( pmrem.fromScene( scene, 0.04 ) )
	pmrem.dispose()
	scene.traverse( object => {
		object.geometry?.dispose()
		object.material?.dispose()
	} )

	return target.texture
}

const LACQUER = vec3( 0.004, 0.005, 0.009 )

// The wall at `height`, the sine of the angle above the horizon: a faint blue glow on near-black.
const wall = height => mix( LACQUER, vec3( 0.012, 0.018, 0.05 ), smoothstep( 0, 0.35, height ).mul( exp( height.sub( 0.35 ).max( 0 ).mul( -3 ) ) ) )

export function createBackdrop() {
	stage3d.scene.backgroundNode = mirroredBackdrop( wall, LACQUER )
}

/** Black lacquer that mirrors the knot, with a pool of each lamp's colour under it. */
export function createLacquerFloor( lights ) {
	const pools = lights.reduce( ( sum, light ) => {
		const away = length( positionWorld.sub( uniform( light.position ) ) )
		return sum.add( color( light.color ).mul( exp( away.mul( -0.75 ) ).mul( 0.5 ) ) )
	}, LACQUER )
	const floor = createMirrorFloor( { radius: 34, color: pools, pool: 0, fade: 5, blur: 3.5, strength: 0.85, edge: false, resolutionScale: 0.35, dither: false } )
	floor.position.y = -2.3
	stage3d.add( floor )
}
