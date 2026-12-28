/**
 * Venus & David: two sculptures engraved in light. Each is a stack of outlines, cut from the
 * model by horizontal planes, whose lines swell where the lamp hits the marble. All of them are
 * one instanced draw that morphs on the GPU between two `DataTexture`s.
 *
 * Key APIs:
 * - `.instances( outlines ).segments( SAMPLES ).closed( true )`
 * - `.gpuPositionNode()` reading both textures and blending them by `morph`
 * - `.widthFn()` and `.colorFn()` lighting the line from the normals stored beside its points
 */
import { animate, utils } from 'animejs'
import { MeshLine } from 'makio-meshline'
import { attribute, cameraPosition, exp, float, Fn, instanceIndex, int, ivec2, length, mix, normalLocal, normalWorld, positionLocal, positionWorld, positionWorldDirection, property, screenUV, smoothstep, texture, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { ACESFilmicToneMapping, Color, MathUtils, Mesh, MeshBasicNodeMaterial, Vector3 } from 'three/webgpu'
import { markRaw } from 'vue'

import Venus from '@/components/Venus.vue'
import stage3d from '@/makio/three/stage3d'
import { isMobile, reducedMotion } from '@/makio/utils/detect'
import { createBloomPipeline } from '@/utils/bloomPipeline'
import { sampleContourRings, unpackNormal } from '@/utils/venusContourRings'

// Far enough apart to read as lines, close enough to carry the light: a coarser screen takes fewer.
const ringCount = height => MathUtils.clamp( Math.round( height / 9 ), 110, 160 )
const SAMPLES = isMobile ? 96 : 144
// How much of the statue the floor mirrors, in world units.
const REFLECTION_DEPTH = 3.4

// Each statue has its own light: its lines from shade to full light, and the lamp behind it.
const TONES = {
	david: { shade: 0x7A2808, light: 0xFFBB6B, rim: 0x5468FF },
	venus: { shade: 0x5E1246, light: 0xFFB6CC, rim: 0x2FA8FF },
	aurelius: { shade: 0x7A2808, light: 0xFFBB6B, rim: 0x5468FF },
	nefertiti: { shade: 0x0E3F55, light: 0xFFDC96, rim: 0x2FD6C4 },
}

// Theta A keeps an extra turn, so morphing swings the camera around the statue.
const DAVID_AND_VENUS = { models: ['david', 'venus'], thetaA: 2.05 + Math.PI * 2, thetaB: 2.45 }
const AURELIUS_AND_NEFERTITI = { models: ['aurelius', 'nefertiti'], thetaA: 1.8 + Math.PI * 2, thetaB: 2.6 + Math.PI }

const _right = new Vector3()
const _up = new Vector3()
const _back = new Vector3()

export default class VenusExample {
	uiComponent = markRaw( Venus )
	time = 0
	morph = uniform( 0 )
	opacity = uniform( 0 )
	// Toward the lamp that models the marble, and the one behind it that draws its outline.
	lamp = uniform( new Vector3() )
	rimLamp = uniform( new Vector3() )
	pair = new URLSearchParams( window.location.search ).has( 'cleopatra' ) ? AURELIUS_AND_NEFERTITI : DAVID_AND_VENUS
	tones = ['shade', 'light', 'rim'].map( tone => this.pair.models.map( model => uniform( new Color( TONES[model][tone] ) ) ) )

	async init() {
		await stage3d.initRender( { fov: 50 } )
		const control = stage3d.orbit( 17, { theta: this.pair.thetaA, phi: 1.5, minPhi: 0.9, maxPhi: 1.9, minRadius: 5, maxRadius: 30 } )
		stage3d.own( () => utils.remove( [this.opacity, this.morph, control] ) )

		const rings = ringCount( stage3d.renderer.domElement.height )
		const statues = await sampleContourRings( this.pair.models, rings, SAMPLES )
		control.minHeight = statues.bottom + 0.4
		stage3d.renderer.toneMapping = ACESFilmicToneMapping
		this.createBackdrop( statues )
		this.createBodies( statues )
		this.createLines( statues )
		this.createLines( statues, { mirrored: true } )
		this.moveLamps( 0 )
		createBloomPipeline( { strength: 0.5, radius: 0.55, threshold: 0.5, opaque: true } )

		// Render one hidden frame and wait for the GPU: the reveal then starts with every
		// pipeline compiled instead of running while the first image is still on its way.
		stage3d.render()
		await stage3d.renderer.backend.device?.queue.onSubmittedWorkDone()
		animate( this.opacity, { value: 1, duration: 2.4, delay: 0.02, ease: 'outQuart' } )
	}

	// A dark gallery: a halo behind the statue, and the lamp's pool on the polished floor.
	createBackdrop( { bottom } ) {
		const [, light, rim] = this.tones.map( ( [from, to] ) => mix( from, to, this.morph ) )
		stage3d.scene.backgroundNode = Fn( () => {
			const halo = exp( length( screenUV.sub( vec2( 0.5, 0.4 ) ).mul( vec2( 1.9, 1.35 ) ) ).pow( 2 ).mul( -5 ) )
			const ray = positionWorldDirection.normalize()
			const hit = cameraPosition.add( ray.mul( float( bottom ).sub( cameraPosition.y ).div( ray.y.min( -1e-3 ) ) ) )
			const pool = exp( hit.xz.dot( hit.xz ).mul( -0.03 ) ).mul( smoothstep( 0, -0.02, ray.y ) )
			return vec4( rim.mul( halo ).mul( 0.05 ).add( light.mul( pool ).mul( 0.03 ) ), 1 )
		} )()
	}

	// The marble, almost black, hides the lines behind it. A body stands only where its rings are home.
	createBodies( { geometries, bottom, top } ) {
		const level = positionLocal.y.sub( bottom ).div( top - bottom )
		const home = [level.greaterThan( this.morph.mul( 2 ) ), level.lessThan( this.morph.mul( 2 ).sub( 1 ) )]
		this.bodies = geometries.map( ( geometry, statue ) => {
			const edge = normalWorld.dot( cameraPosition.sub( positionWorld ).normalize() ).max( 0 ).oneMinus().pow( 3 )
			const rim = edge.mul( normalWorld.dot( this.rimLamp ).max( 0 ) ).mul( this.opacity ).mul( 0.16 )
			const marble = { positionNode: positionLocal.sub( normalLocal.mul( 0.04 ) ), maskNode: home[statue] }
			const body = new Mesh( geometry, new MeshBasicNodeMaterial( { ...marble, colorNode: this.tones[2][statue].mul( rim ) } ) )
			// Its reflection hides what is behind it and leaves the floor to the backdrop.
			const reflection = new Mesh( geometry, new MeshBasicNodeMaterial( { ...marble, colorWrite: false } ) )
			reflection.scale.y = -1
			reflection.position.y = bottom * 2
			stage3d.add( body.add( reflection ) )
			return body
		} )
	}

	/** Every outline of the statue, or with `mirrored` the lowest ones again under the floor. */
	createLines( { strands, maps, bottom, pitch }, { mirrored = false } = {} ) {
		const drawn = mirrored ? strands.filter( ( { y } ) => y < bottom + REFLECTION_DEPTH ) : strands
		const strand = attribute( 'strand', 'vec3' ) // level from 0 to 1, then how present it is on each statue
		const flight = this.morph.mul( 2 ).sub( strand.x ).clamp()
		const percent = smoothstep( 0, 1, flight )
		const flying = flight.mul( Math.PI ).sin().pow( 2 )
		const alpha = mix( strand.y, strand.z, percent )

		const samples = maps.map( map => texture( map ) )
		const read = progress => {
			const texel = ivec2( int( progress.mul( SAMPLES ).add( 0.5 ) ).mod( SAMPLES ), instanceIndex )
			return samples.map( map => map.load( texel ) )
		}
		// The colour hook runs first and leaves the line's width here for the width hook.
		const engraving = property( 'float', 'engraving' )

		const line = new MeshLine()
			.instances( drawn.length )
			.segments( SAMPLES )
			.closed( true )
			.lineWidth( pitch )
			.gpuPositionNode( Fn( ( [progress] ) => {
				const [a, b] = read( progress )
				const point = mix( a.xyz, b.xyz, percent ).toVar()
				point.xz.mulAssign( flying.mul( 0.55 ).add( 1 ) )
				if ( mirrored ) point.y.assign( float( bottom * 2 ).sub( point.y ) )
				return point
			} ) )
			.colorFn( Fn( ( [, progress] ) => {
				const [a, b] = read( progress ).map( texel => texel.toVar() )
				const normal = mix( unpackNormal( a.w ), unpackNormal( b.w ), percent ).normalize().toVar()
				const eye = mirrored ? vec3( cameraPosition.x, float( bottom * 2 ).sub( cameraPosition.y ), cameraPosition.z ) : cameraPosition
				const toEye = eye.sub( mix( a.xyz, b.xyz, percent ) ).normalize().toVar()
				const facing = normal.dot( toEye ).toVar()

				const lit = smoothstep( -0.15, 1, normal.dot( this.lamp ) ).pow( 1.3 ).toVar()
				const shine = normal.dot( this.lamp.add( toEye ).normalize() ).max( 0 ).pow( 28 )
				const rim = facing.max( 0 ).oneMinus().pow( 2 ).mul( normal.dot( this.rimLamp ).max( 0 ) ).toVar()

				// Lines turned away from the eye close up, except in flight, when the statue is a cloud of rings.
				const seen = mix( smoothstep( -0.35, -0.05, facing ), 1, flying )
				const drawnIn = smoothstep( 0, 0.12, this.opacity.mul( 1.12 ).sub( strand.x ) ).toVar()
				engraving.assign( mix( 0.18, 0.68, lit.add( rim ).clamp() ).mul( flying.mul( -0.3 ).add( 1 ) ).mul( seen ).mul( alpha ).mul( drawnIn ) )

				const [shade, light, back] = this.tones.map( ( [from, to] ) => mix( from, to, percent ) )
				const tone = mix( shade.mul( 0.5 ), light, lit ).add( light.mul( shine.mul( 1.6 ) ) ).add( back.mul( rim.mul( 2.2 ) ) )
				// The front of the reveal glows as it climbs.
				const front = drawnIn.mul( drawnIn.oneMinus() ).mul( 6 )
				const glow = tone.mul( front.add( flying.mul( 0.2 ) ).add( 1 ) )
				if ( !mirrored ) return vec4( glow, 1 )
				const depth = mix( a.y, b.y, percent ).sub( bottom ).div( REFLECTION_DEPTH )
				return vec4( glow.mul( smoothstep( 1, 0, depth ).pow( 2 ).mul( 0.4 ) ), 1 )
			} ) )
			.widthFn( Fn( ( [width] ) => width.mul( engraving ) ) )
			.autoResize()

		line.addInstanceAttribute( 'strand', 3 )
		line.setInstanceValues( 'strand', drawn.flatMap( ( { level, alphas } ) => [level, ...alphas] ) )
		stage3d.add( line )
	}

	// The lamps follow the eye, so the marble is modelled from every side, and drift a little.
	moveLamps( dt ) {
		if ( !reducedMotion.matches ) this.time += dt * 0.001
		stage3d.camera.matrixWorld.extractBasis( _right, _up, _back )
		const sway = Math.sin( this.time * 0.4 )
		this.lamp.value.copy( _right ).multiplyScalar( -0.75 + sway * 0.35 ).addScaledVector( _up, 0.6 ).addScaledVector( _back, 0.55 ).normalize()
		this.rimLamp.value.copy( _right ).multiplyScalar( 0.85 ).addScaledVector( _up, 0.25 ).addScaledVector( _back, -0.55 ).normalize()
	}

	update = dt => {
		this.moveLamps( dt )
		this.bodies[0].visible = this.morph.value < 0.5
		this.bodies[1].visible = this.morph.value > 0.5
	}

	morphTo( value, theta ) {
		animate( this.morph, { value, duration: 2.4, ease: 'linear' } )
		animate( stage3d.control, { theta, duration: 2.2, ease: 'inOutQuad' } )
	}

	venus() {
		this.morphTo( 1, this.pair.thetaB )
	}

	david() {
		this.morphTo( 0, this.pair.thetaA )
	}
}
