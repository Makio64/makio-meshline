/**
 * Bamboo Grove — four instanced MeshLine layers (culms, nodes, twigs, leaves) with shadows and wind.
 * Demonstrates: .instances( count ), .addInstanceAttributes( spec ), billboard shadow casting & receiving,
 * .widthCallback( fn ), and TSL position/width/color hooks sharing one wind offset.
 */
import { MeshLine, straightLine } from 'makio-meshline'
import { attribute, cameraPosition, cameraViewMatrix, color, cos, distance, Fn, fract, max, mix, normalize, normalView, pow, sin, smoothstep, uniform, varying, vec3, vec4 } from 'three/tsl'
import { DirectionalLight, HemisphereLight, Vector3 } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile, reducedMotion } from '@/makio/utils/detect'
import { createGround, PATH_RADIUS } from '@/utils/bambooGroveGround'
import { growBamboo } from '@/utils/bambooGroveGrowth'
import { createShafts } from '@/utils/bambooGroveLight'
import { fillWithMist } from '@/utils/bambooGroveMist'
import { createDemoControls } from '@/utils/demoControls'
import { softShadowFilter } from '@/utils/softShadowFilter'

// Horizontal sway at 12 m; it grows with the square of the height.
const SWAY = 0.34
const SWAY_REFERENCE_HEIGHT = 12
// How long a node is along its culm.
const NODE_LENGTH = 0.13

// The low sun stands behind the grove as the camera first sees it, a little to the right. Both
// go around it, this many radians a second.
const DRIFT = 0.03
const SUN_SIDE = 0.34
const SUN_HEIGHT = 0.52
const SUN_DISTANCE = 36

const BAMBOO_PARTS = [
	{ id: 'stalks', label: 'Culms', key: '1' },
	{ id: 'nodes', label: 'Nodes', key: '2' },
	{ id: 'twigs', label: 'Twigs', key: '3' },
	{ id: 'leaves', label: 'Leaves', key: '4' },
]

// Botanical bamboo leaf silhouette: narrow petiole at the base swelling into a
// lanceolate blade around 28% of its length, then tapering to an acuminate tip.
const bambooLeafWidth = progress => {
	const petiole = 0.08
	if ( progress < petiole ) {
		const u = progress / petiole
		return 0.08 + 0.14 * u * u
	}
	const bladeT = ( progress - petiole ) / ( 1 - petiole )
	const belly = Math.sin( Math.PI * Math.pow( bladeT, 0.62 ) )
	const taper = Math.pow( 1 - bladeT, 0.42 )
	return Math.max( 0, belly * taper )
}

// A node swells out of the culm into a ridge, then back into it.
const nodeWidth = progress => 1 + 0.24 * Math.exp( -( ( ( progress - 0.62 ) / 0.13 ) ** 2 ) )

const leafVeins = Fn( ( [leafColor, , progress, side] ) => {
	const absSide = side.abs()
	// Central midrib vein: crisp warm ridge along side = 0, tapering toward the tip.
	const midribWidth = mix( 0.14, 0.035, progress )
	const midrib = smoothstep( midribWidth, 0, absSide ).mul( progress.mul( 0.65 ).oneMinus() )
	// The blade folds along it: one half catches more light than the other.
	const halfFold = smoothstep( -0.08, 0.08, side ).mul( 0.22 ).sub( 0.11 )
	const edgeMargin = smoothstep( 0.68, 0.98, absSide ).mul( 0.14 )
	const shaded = leafColor.rgb
		.mul( halfFold.add( 1 ).sub( edgeMargin ) )
		.add( color( 0xC6D86B ).mul( midrib.mul( 0.16 ) ) )
	return vec4( shaded, leafColor.a )
} )

// Whatever grows right in front of the lens thins out to nothing.
const clearOfCamera = Fn( ( [at] ) => smoothstep( 1.1, 2.4, distance( cameraPosition.xz, at ) ) )

const hash = Fn( ( [value] ) => fract( sin( value.mul( 12.9898 ).add( 7.13 ) ).mul( 43758.5453 ) ) )

const pack = ( items, read ) => new Float32Array( items.flatMap( read ) )
const packTransform = stalk => [stalk.x, stalk.z, stalk.height, stalk.width / 0.1]
const packLean = stalk => [stalk.lean, stalk.leanDirX, stalk.leanDirZ, stalk.phase]

export default class BambooGroveExample {
	time = 0
	evenFrame = false
	wireframeEnabled = false
	swayTime = uniform( 0 )
	sun = uniform( new Vector3() )

	// Shared by every layer: culms, nodes, twigs and leaves sway together
	// because they evaluate the same offset for the same stalk and height.
	swayOffset = Fn( ( [phase, height] ) => {
		const reach = height.div( SWAY_REFERENCE_HEIGHT )
		const amount = reach.mul( reach ).mul( SWAY )
		return vec3(
			sin( this.swayTime.add( phase ) ),
			0,
			cos( this.swayTime.mul( 0.83 ).add( phase.mul( 1.37 ) ) ),
		).mul( amount )
	} )

	// Where a culm is at height `y`: it leans, and it sways.
	culmPoint = Fn( ( [transform, lean, y] ) => {
		const fraction = y.div( transform.z )
		const leanAmount = lean.x.mul( fraction.mul( fraction ) )
		return vec3( transform.x.add( lean.y.mul( leanAmount ) ), y, transform.y.add( lean.z.mul( leanAmount ) ) ).add( this.swayOffset( lean.w, y ) )
	} )

	// A culm is a round, waxy cylinder drawn on a flat ribbon. A line that receives shadows gets the
	// `normalView` of such a cylinder: 1 in z where it faces the eye, 0 along its outline.
	culmSkin = Fn( ( [seed, side] ) => {
		const green = mix( color( 0x1F5A31 ), color( 0x8A9431 ), seed.mul( seed ) )
		const streaks = sin( side.mul( 9 ).add( seed.mul( 60 ) ) ).mul( 0.07 ).add( 1 )
		const rim = normalView.z.oneMinus()
		// Round: darker as it turns away, then a sheen of the bright air behind it along the outline.
		return green.mul( streaks ).mul( rim.mul( -0.9 ).add( 1.3 ) ).add( this.air.mul( smoothstep( 0.35, 1, rim ).mul( 0.75 ) ) )
	} )

	async init() {
		await stage3d.initRender( { background: 0x93AC82, fov: 50 } )
		stage3d.renderer.shadowMap.enabled = true

		// Standing on the path at eye height, looking up into the leaves. The control orbits
		// `cameraOffset` and only aims at `target`, so the orbit centre is lifted to eye level
		// and phi keeps the camera above the ground.
		stage3d.orbit( PATH_RADIUS, {
			target: [0, 4.6, 0],
			cameraOffset: [0, 2.2, 0],
			phi: 1.62,
			minPhi: 1.25,
			maxPhi: 1.66,
			minRadius: 6,
			maxRadius: 20,
			autoRotate: DRIFT / 1000,
		} )

		this.initLights()
		this.air = fillWithMist( this.sun, this.swayTime )
		this.shafts = createShafts( this.sun )
		stage3d.add( createGround() )

		const { stalks, nodes, twigs, leaves } = growBamboo()
		this.parts = {
			stalks: this.createStalks( stalks ),
			nodes: this.createNodes( nodes ),
			twigs: this.createTwigs( twigs ),
			leaves: this.createLeaves( leaves ),
		}
		stage3d.add( ...Object.values( this.parts ) )

		this.controls = createDemoControls( [
			...BAMBOO_PARTS.map( part => ( { ...part, pressed: true, onClick: () => this.togglePart( part.id ) } ) ),
			'divider',
			{ id: 'wireframe', label: 'Wireframe', key: 'W', pressed: false, onClick: () => this.toggleWireframe() },
		], { accent: '#a3e635', label: 'Bamboo parts and wireframe' } )
	}

	initLights() {
		stage3d.add( new HemisphereLight( 0xDCEBC4, 0x3B4424, 1.1 ) )

		this.light = new DirectionalLight( 0xFFE6B4, 8 )
		this.light.castShadow = true

		const { shadow } = this.light
		shadow.mapSize.setScalar( isMobile ? 1024 : 2048 )
		shadow.filterNode = softShadowFilter( 2 )
		// The wind is slow: update() has the shadows drawn every other frame.
		Object.assign( shadow, { bias: -0.001, normalBias: 0.02, autoUpdate: false } )
		Object.assign( shadow.camera, { near: 2, far: SUN_DISTANCE + 24, left: -17, right: 17, top: 15, bottom: -13 } )

		stage3d.add( this.light )
		this.placeSun()
	}

	createStalks( stalks ) {
		const transform = attribute( 'instanceTransform', 'vec4' )
		const lean = attribute( 'instanceLean', 'vec4' )
		const seed = varying( hash( lean.w ) )

		const mesh = new MeshLine()
			.lines( straightLine( 1, 14, true ) )
			.instances( stalks.length )
			.lineWidth( 0.1 )
			.needsUV( false )
			.shadow( true, true )
			.positionFn( Fn( ( [position] ) => this.culmPoint( transform, lean, position.y.mul( transform.z ) ) ) )
			// Culms taper to their tip, and one in front of the lens steps aside.
			.widthFn( Fn( ( [width, progress] ) => width.mul( transform.w ).mul( mix( 1, 0.35, progress.mul( progress ) ) ).mul( clearOfCamera( transform.xy ) ) ) )
			.fragmentColorFn( Fn( ( [, , progress, side] ) => {
				// Damp earth and moss darken the foot of a culm.
				const foot = smoothstep( 0, 0.09, progress ).mul( 0.5 ).add( 0.5 )
				return vec4( this.culmSkin( seed, side ).mul( foot ), 1 )
			} ) )
			.autoResize()

		mesh.addInstanceAttributes( { instanceTransform: 4, instanceLean: 4 } )
		mesh.setInstanceValues( 'instanceTransform', pack( stalks, packTransform ) )
		mesh.setInstanceValues( 'instanceLean', pack( stalks, packLean ) )
		return mesh
	}

	createNodes( nodes ) {
		const transform = attribute( 'instanceTransform', 'vec4' )
		const lean = attribute( 'instanceLean', 'vec4' )
		const height = attribute( 'nodeHeight', 'float' )
		const seed = varying( hash( lean.w ) )

		const mesh = new MeshLine()
			.lines( straightLine( NODE_LENGTH, 8, true ) )
			.instances( nodes.length )
			.lineWidth( 0.1 )
			.needsUV( false )
			.widthCallback( nodeWidth )
			.shadow( true, true )
			// It lies on its culm: a touch nearer to the eye, it never sinks into it.
			.positionFn( Fn( ( [position] ) => {
				const point = this.culmPoint( transform, lean, height.add( position.y ) )
				return point.add( normalize( cameraPosition.sub( point ) ).mul( 0.03 ) )
			} ) )
			.widthFn( Fn( ( [width] ) => {
				const along = height.div( transform.z )
				return width.mul( transform.w ).mul( mix( 1, 0.35, along.mul( along ) ) ).mul( clearOfCamera( transform.xy ) )
			} ) )
			.fragmentColorFn( Fn( ( [, , progress, side] ) => {
				const skin = this.culmSkin( seed, side )
				// White powder under the ridge, the dark scar of the old sheath, and the ridge itself.
				const powder = smoothstep( 0, 0.5, progress ).mul( smoothstep( 0.62, 0.52, progress ) )
				const scar = smoothstep( 0.075, 0, progress.sub( 0.56 ).abs() )
				const ridge = smoothstep( 0.1, 0, progress.sub( 0.68 ).abs() )
				return vec4( mix( mix( skin, color( 0xC9D3B4 ), powder.mul( 0.45 ) ).add( ridge.mul( 0.07 ) ), color( 0x2A3216 ), scar.mul( 0.8 ) ), 1 )
			} ) )
			.autoResize()

		mesh.addInstanceAttributes( { instanceTransform: 4, instanceLean: 4, nodeHeight: 1 } )
		mesh.setInstanceValues( 'instanceTransform', pack( nodes, node => packTransform( node.stalk ) ) )
		mesh.setInstanceValues( 'instanceLean', pack( nodes, node => packLean( node.stalk ) ) )
		mesh.setInstanceValues( 'nodeHeight', pack( nodes, node => node.y - NODE_LENGTH / 2 ) )
		return mesh
	}

	createTwigs( twigs ) {
		const start = attribute( 'twigStart', 'vec3' )
		const end = attribute( 'twigEnd', 'vec4' )

		const mesh = new MeshLine()
			.lines( straightLine( 1, 2 ) )
			.instances( twigs.length )
			.color( 0x66752F )
			.lineWidth( 0.022 )
			.widthCallback( progress => 1 - progress * 0.6 )
			.shadow( true, true )
			.positionFn( Fn( ( [position] ) => {
				const point = mix( start, end.xyz, position.x )
				return point.add( this.swayOffset( end.w, point.y ) )
			} ) )
			.autoResize()

		mesh.addInstanceAttributes( { twigStart: 3, twigEnd: 4 } )
		mesh.setInstanceValues( 'twigStart', pack( twigs, t => t.start ) )
		mesh.setInstanceValues( 'twigEnd', pack( twigs, t => [...t.end, t.phase] ) )
		return mesh
	}

	createLeaves( leaves ) {
		const origin = attribute( 'leafOrigin', 'vec4' )
		const direction = attribute( 'leafDirection', 'vec4' )
		const shape = attribute( 'leafShape', 'vec4' )
		const curl = origin.w
		const tint = direction.w

		const bladePosition = Fn( ( [position] ) => {
			const t = position.x
			// Travelling wind wave along the blade so the tip ripples with phase lag.
			const wavePhase = this.swayTime.mul( 2.4 ).add( shape.y ).sub( t.mul( 2.1 ) )
			const flutter = sin( wavePhase ).mul( 0.16 )
				.add( sin( wavePhase.mul( 1.85 ).add( shape.z ) ).mul( 0.06 ) )
			const sideVec = normalize( vec3( direction.z.negate(), 0.0001, direction.x ) )
			const lateral = sideVec.mul( t.mul( t.mul( 0.35 ).oneMinus() ).mul( curl ).add( flutter.mul( t ) ) )
			// Lift slightly out of the petiole, then arch into a catenary droop.
			const arch = t.mul( t.oneMinus() ).mul( 0.14 )
				.sub( t.mul( t ).mul( shape.w ) )
				.add( flutter.mul( 0.22 ).mul( t ) )
			const bladeOffset = direction.xyz.mul( t ).add( lateral ).add( vec3( 0, arch, 0 ) ).mul( shape.x )
			return origin.xyz.add( bladeOffset ).add( this.swayOffset( shape.z, origin.y ) )
		} )

		const bladeColor = Fn( ( [, progress] ) => {
			const green = mix( color( 0x37792A ), color( 0x93BE42 ), tint )
			const dryTip = mix( green, color( 0xB89F52 ), smoothstep( 0.78, 1, progress ).mul( tint.mul( 0.6 ) ) )
			// Seen against the sun, a leaf glows with the light that comes through it.
			const against = max( normalize( origin.xyz.sub( cameraPosition ) ).dot( this.sun ), 0 )
			return vec4( mix( dryTip, color( 0xB4DC3C ).mul( 1.15 ), pow( against, 3 ).mul( 0.85 ) ), 1 )
		} )

		const mesh = new MeshLine()
			.lines( straightLine( 1, 6 ) )
			.instances( leaves.length )
			// Fragment hooks add a uv stream by default. These never read it, and it
			// would be the 9th vertex buffer, past WebGPU's portable limit of 8.
			.needsUV( false )
			.lineWidth( 0.075 )
			.widthCallback( bambooLeafWidth )
			.shadow( true, true )
			.positionFn( bladePosition )
			.widthFn( Fn( ( [width] ) => width.mul( shape.x.mul( 1.6 ).add( 0.3 ) ).mul( clearOfCamera( origin.xz ) ) ) )
			.colorFn( bladeColor )
			.fragmentColorFn( leafVeins )
			.autoResize()

		// Light passes through a leaf, so it is as bright whichever way it faces: only a shadow dims it.
		mesh.material.normalNode = normalize( cameraViewMatrix.mul( vec4( this.sun, 0 ) ).xyz )
		mesh.addInstanceAttributes( { leafOrigin: 4, leafDirection: 4, leafShape: 4 } )
		mesh.setInstanceValues( 'leafOrigin', pack( leaves, leaf => [...leaf.origin, leaf.curl] ) )
		mesh.setInstanceValues( 'leafDirection', pack( leaves, leaf => [...leaf.direction, leaf.tint] ) )
		mesh.setInstanceValues( 'leafShape', pack( leaves, leaf => [leaf.length, leaf.flutter, leaf.phase, leaf.droop] ) )
		return mesh
	}

	togglePart( partKey ) {
		const mesh = this.parts[partKey]
		mesh.visible = !mesh.visible
		this.controls.setPressed( partKey, mesh.visible )
	}

	toggleWireframe() {
		this.wireframeEnabled = !this.wireframeEnabled
		Object.values( this.parts ).forEach( mesh => mesh.wireframe( this.wireframeEnabled ) )
		this.controls.setPressed( 'wireframe', this.wireframeEnabled )
	}

	// The sun goes around the grove as slowly as the camera does, and stays behind the leaves.
	placeSun() {
		// Nearer to the middle on a narrow screen.
		const side = Math.min( SUN_SIDE, stage3d.camera.aspect * 0.22 )
		const angle = this.time * DRIFT - Math.PI / 2 + side
		this.sun.value.set( Math.cos( angle ) * Math.cos( SUN_HEIGHT ), Math.sin( SUN_HEIGHT ), Math.sin( angle ) * Math.cos( SUN_HEIGHT ) )
		this.light.position.copy( this.sun.value ).multiplyScalar( SUN_DISTANCE )
	}

	update = dt => {
		const seconds = dt * 0.001
		if ( !reducedMotion.matches ) this.time += seconds
		this.swayTime.value += seconds * ( reducedMotion.matches ? 0.2 : 0.9 )
		this.placeSun()
		this.shafts.update()

		this.evenFrame = !this.evenFrame
		if ( this.evenFrame ) this.light.shadow.needsUpdate = true
	}
}
