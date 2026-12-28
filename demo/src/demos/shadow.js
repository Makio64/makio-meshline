/**
 * Shadows: dashed `MeshLine` rings turn around a white ball, lit by a red, a green and a blue
 * light that add up to white. A ring hides one light at a time, so its three shadows print on
 * the paper in cyan, magenta and yellow, and mix where they cross.
 *
 * Key APIs:
 * - `.shadow( true, true )` to cast and receive shadows, with the normals of a round tube
 *   rebuilt on the flat billboard
 * - `.dash( { count, ratio } )` with an animated `line.material.dashOffset.value`
 */
import { circlePositions, MeshLine } from 'makio-meshline'
import { CircleGeometry, Color, DirectionalLight, HemisphereLight, MathUtils, Mesh, MeshLambertNodeMaterial, SphereGeometry } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile, reducedMotion } from '@/makio/utils/detect'
import { softShadowFilter } from '@/utils/softShadowFilter'

const PAPER = 0xF4F1EA
// Linear red, green and blue of each light. The three add up to 1, 1, 1: together they light the
// paper in plain white, and the shadow of one is what the two others leave.
const LIGHTS = [[0.97, 0.2, 0.03], [0.01, 0.74, 0.23], [0.02, 0.06, 0.74]]
const INK = 0x14151B
// Brighter than white, because the shading of the tube takes some of it back.
const ENAMEL = new Color( 2.1, 2.05, 1.95 )
const RINGS = [
	{ radius: 2.05, width: 0.17, color: ENAMEL },
	{ radius: 2.6, width: 0.15, color: INK, dash: { count: 24, ratio: 0.55 } },
	{ radius: 3.2, width: 0.12, color: INK, dash: { count: 36, ratio: 0.45 } },
	{ radius: 3.8, width: 0.09, color: INK, dash: { count: 56, ratio: 0.4 } },
]
const SCULPTURE_RADIUS = 3.9
const FLOOR = -4.1
// As far as the shadows ever reach. The background goes on from there.
const PAPER_RADIUS = 7.5
const CAMERA_RADIUS = 15

const addWhite = ( geometry, { castShadow = false } = {} ) => {
	const mesh = new Mesh( geometry, new MeshLambertNodeMaterial( { color: PAPER } ) )
	mesh.receiveShadow = true
	mesh.castShadow = castShadow
	stage3d.add( mesh )
	return mesh
}

export default class ShadowExample {
	time = 0

	async init() {
		// The paper has the colour of the background, so its edge never shows.
		await stage3d.initRender( { background: PAPER, fov: 42 } )
		stage3d.renderer.shadowMap.enabled = true
		stage3d.orbit( CAMERA_RADIUS, { target: [0, -1.4, 0], phi: 0.92, theta: 0.78, minPhi: 0.1, maxPhi: 1.45, minRadius: 8, maxRadius: 40 } )
		this.onResize()

		addWhite( new CircleGeometry( PAPER_RADIUS, 64 ).rotateX( -Math.PI / 2 ) ).position.y = FLOOR
		addWhite( new SphereGeometry( 1.35, 64, 48 ), { castShadow: true } )
		this.createLights()
		this.createRings()
		this.update( 0 )
	}

	createLights() {
		this.lights = LIGHTS.map( rgb => {
			const light = new DirectionalLight( new Color( ...rgb ) )
			const { shadow } = light
			light.castShadow = true
			shadow.filterNode = softShadowFilter( isMobile ? 2 : 3 )
			shadow.bias = -0.0006
			shadow.normalBias = 0.02
			Object.assign( shadow.camera, { left: -SCULPTURE_RADIUS, right: SCULPTURE_RADIUS, top: SCULPTURE_RADIUS, bottom: -SCULPTURE_RADIUS, near: 1, far: 24 } )
			return light
		} )
		// The light that the paper sends back up, which only what looks down receives.
		stage3d.add( new HemisphereLight( 0x000000, PAPER, 1.6 ), ...this.lights )
	}

	createRings() {
		this.lines = RINGS.map( ( { radius, width, color, dash } ) => {
			const line = new MeshLine()
				.lines( circlePositions( 200, radius ), true )
				.color( color )
				.lineWidth( width )
				.shadow( true, true )
				.needsUV( false )
				.autoResize()
			if ( dash ) line.dash( dash )
			// update() writes the dashOffset uniform, which build() creates.
			return line.build()
		} )
		stage3d.add( ...this.lines )
	}

	update = dt => {
		if ( !reducedMotion.matches ) this.time += dt * 0.001

		this.lines.forEach( ( line, i ) => {
			line.rotation.x = this.time * ( 0.1 + i * 0.07 ) + i * 0.9
			line.rotation.y = this.time * ( 0.08 + i * 0.04 )
			if ( line.material.dashOffset ) line.material.dashOffset.value = -this.time * ( 0.5 + i * 0.25 )
		} )

		// The lights turn together. As they rise, the three prints of a shadow slide over each other
		// into black; at the same height, they always add up to the same white.
		const height = 1.16 + Math.sin( this.time * 0.35 ) * 0.14
		this.lights.forEach( ( light, i ) => {
			light.position.setFromSphericalCoords( 12, Math.PI / 2 - height, this.time * 0.12 + i * Math.PI * 2 / 3 )
			light.intensity = Math.PI / Math.sin( height )
		} )
	}

	// Narrow screens back the camera away so the whole sculpture still fits the width.
	onResize = () => {
		const { control } = stage3d
		const halfFov = MathUtils.degToRad( stage3d.camera.fov / 2 )
		const portraitFit = SCULPTURE_RADIUS / ( Math.tan( halfFov ) * stage3d.camera.aspect )
		control.snapRadius( MathUtils.clamp( portraitFit, CAMERA_RADIUS, control.maxRadius ) )
	}
}
