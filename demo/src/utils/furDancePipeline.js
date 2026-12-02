/**
 * What Fur Dance lays over its picture: ambient occlusion (GTAO), light bounced from one
 * surface onto another (SSGI), SVGF + ReLAX spatio-temporal denoising, motion blur,
 * Karis-prefiltered bloom, audio-reactive VJ grading and a vignette, and how its edges are
 * smoothed: by the renderer's MSAA, or by TAAU, from three-advanced-techniques (MIT, in
 * demo/src/vendor), which gathers jittered frames drawn at the picture's size (TAA) or at
 * half of it (TAAU).
 *
 * The occlusion, bounce and motion blur read a second, plain drawing of the dancer: its fur
 * on a flat floor. It is drawn at half the size and without MSAA, since the effects gather
 * depth samples, which a multisampled depth texture cannot give, and without the mirror floor,
 * which would render its reflection once more. It holds packed view normals in `UnsignedByteType`,
 * depth, and a `HalfFloatType` velocity attachment packing camera+object NDC velocity in `.xy`
 * (for `temporalDenoise`) and camera-free motion in `.zw` (for artistic motion blur). Every
 * material of the demo is unlit, so the occlusion darkens the picture, and the bounce adds the
 * colours it gathers, tinted by the colour they fall on.
 */
import { temporalDenoise } from 'three/addons/tsl/display/DenoiseNode.js'
import { ao } from 'three/addons/tsl/display/GTAONode.js'
import { ssgi } from 'three/addons/tsl/display/SSGINode.js'
import { abs, cameraViewMatrix, clamp, context, dot, float, floor, Fn, getCurrentStack, If, interleavedGradientNoise, isBackgroundDepth, ivec2, length, luminance, max, min, mix, mrt, normalView, output, packNormalToRGB, pass, passTexture, perspectiveDepthToViewZ, rtt, sample, screenCoordinate, screenSize, screenUV, select, setCurrentStack, smoothstep, texture, textureLoad, textureSize, uniform, unpackRGBToNormal, uv, vec2, vec3, vec4, velocity } from 'three/tsl'
import { CircleGeometry, ClampToEdgeWrapping, HalfFloatType, Layers, LinearFilter, Mesh, MeshBasicNodeMaterial, Node, NodeMaterial, NodeUpdateType, QuadMesh, RendererUtils, RenderPipeline, RenderTarget, RGBAFormat, RGFormat, UnsignedByteType, Vector2 } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { dither } from '@/utils/dither'
import { syncUnjitteredProjection, taau } from '@/vendor/three-advanced-techniques/rendering/taau/TAAUNode.js'

/** The layer of what the plain drawing shows: the fur and a floor made here. */
export const STAND_IN_LAYER = 3

/** How the picture's edges are smoothed: the `aa` of `set()`. */
export const AA_MODES = [
	{ id: 'msaa', label: 'MSAA', title: 'Four samples a pixel: sharp edges, also in motion (A)' },
	{ id: 'taa', label: 'TAA', title: 'Jittered frames gathered over time: the finest hair edges, a little softer in motion (A)' },
	{ id: 'taau', label: 'TAAU', title: 'Drawn at half the size, then gathered over time to the full size: lighter to draw, softer (A)' },
]

const TAPS = 8 // the samples of the motion blur, besides the pixel's own
const TILE = 8 // pixels: a moving thing blurs up to twice as far past its own outline
const LONGEST = 0.05 // the longest blur, as a part of the picture
const SOFT_DEPTH = 0.05 // how far apart two points are, as a part of their distance, for one to be fully in front
const STALL = 0.1 // seconds: the longest frame the stage steps by, after a stall or on a return to the tab

const BLOOM_MIPS = 5
const LIGHT_SCALE = 0.25 // the occlusion and the bounce are gathered and denoised at a quarter of the picture

const _quadMesh = new QuadMesh()
const _size = new Vector2()
let _rendererState

const rtOptions = ( extra = {} ) => ( {
	depthBuffer: false,
	type: HalfFloatType,
	format: RGBAFormat,
	minFilter: LinearFilter,
	magFilter: LinearFilter,
	wrapS: ClampToEdgeWrapping,
	wrapT: ClampToEdgeWrapping,
	...extra,
} )

// Soft highlight shoulder above 0.96 luminance so strong peaks compress cleanly while vivid colors stay punchy.
const rollHighlights = Fn( ( [col] ) => {
	const luma = luminance( col ).toVar()
	const over = luma.sub( 0.96 ).max( 0 )
	const soft = float( 0.96 ).add( over.div( over.mul( 1.1 ).add( 1 ) ) )
	const compressed = col.mul( soft.div( luma.max( 0.0001 ) ) )
	return select( luma.greaterThan( 0.96 ), mix( compressed, vec3( soft ), smoothstep( 0.96, 2.6, luma ).mul( 0.25 ) ), col )
} )

// Packed velocity MRT: `.xy` holds full camera+object NDC velocity (`curNDC - prevNDC`) for
// `temporalDenoise`, and `.zw` holds camera-free UV motion for artistic motion blur.
const standInMotion = Fn( ( { material } ) => vec4( material.userData.ndcVelocity ?? velocity, material.userData.motion ?? vec2( 0 ) ) )()

// What TAAU brings the last frames back by: NDC velocity, the coat's from its own points, since
// three's `velocity` sees only the camera move lines whose points live in storage.
const sceneVelocity = Fn( ( { material } ) => vec4( material.userData.ndcVelocity ?? velocity, 0, 1 ) )()

// Of a few samples of `source`, `step` apart, the one that moved the farthest.
const fastest = ( source, taps, step, channel = 'xy' ) => Fn( () => {
	const best = vec2( 0 ).toVar()
	for ( const [x, y] of taps ) {
		const moved = source.sample( screenUV.add( step.mul( vec2( x, y ) ) ) )[channel]
		best.assign( select( dot( moved, moved ).greaterThan( dot( best, best ) ), moved, best ) )
	}
	return vec4( best, 0, 1 )
} )()

// Invertible Karis inverse-luminance compression for suppressing isolated single-ray GI fireflies.
const karis = c => c.div( luminance( c ).mul( 0.25 ).add( 1 ) )
const unkaris = c => c.div( float( 1 ).sub( luminance( c ).mul( 0.25 ) ).max( 0.05 ) )

/**
 * 9-pass Jimenez (CoD:AW) progressive downsample + tent-upsample bloom with a Karis
 * inverse-luminance 13-tap prefilter on Pass 0 so 1-px bright fur tips never shimmer or sparkle.
 */
class KarisBloomNode extends Node {
	constructor( scenePass, inputNode, strength = 1.45, scatter = 0.6, threshold = 0.92, smoothWidth = 0.12 ) {
		super( 'vec4' )

		this.scenePass = scenePass
		this.inputNode = inputNode
		this.strength = uniform( strength )
		this.scatter = uniform( scatter )
		this.threshold = uniform( threshold )
		this.smoothWidth = uniform( smoothWidth )

		this._downRT = Array.from( { length: BLOOM_MIPS }, () => new RenderTarget( 1, 1, rtOptions() ) )
		this._upRT = Array.from( { length: BLOOM_MIPS - 1 }, () => new RenderTarget( 1, 1, rtOptions() ) )

		this._downInvSize = Array.from( { length: BLOOM_MIPS }, () => uniform( new Vector2( 1, 1 ) ) )
		this._upInvSize = Array.from( { length: BLOOM_MIPS - 1 }, () => uniform( new Vector2( 1, 1 ) ) )

		this._downMats = Array.from( { length: BLOOM_MIPS }, ( _, i ) => Object.assign( new NodeMaterial(), { name: `KarisBloomDown_${i}`, fog: false } ) )
		this._upMats = Array.from( { length: BLOOM_MIPS - 1 }, ( _, i ) => Object.assign( new NodeMaterial(), { name: `KarisBloomUp_${i}`, fog: false } ) )

		this._built = false
		this._textureNode = passTexture( this, this._upRT[0].texture )
		this.updateBeforeType = NodeUpdateType.FRAME
	}

	getTextureNode() {
		return this._textureNode
	}

	// Blooms another picture: its passes are built again, from the same shaders, on the next frame.
	setInput( scenePass, inputNode ) {
		if ( scenePass === this.scenePass ) return
		this.scenePass = scenePass
		this.inputNode = inputNode
		this._built = false
	}

	setSize( width, height ) {
		let w = Math.max( 1, Math.floor( width * 0.5 ) )
		let h = Math.max( 1, Math.floor( height * 0.5 ) )
		this._downInvSize[0].value.set( 1 / Math.max( 1, width ), 1 / Math.max( 1, height ) )

		for ( let i = 0; i < BLOOM_MIPS; i++ ) {
			this._downRT[i].setSize( w, h )
			if ( i < BLOOM_MIPS - 1 ) this._upRT[i].setSize( w, h )
			if ( i + 1 < BLOOM_MIPS ) this._downInvSize[i + 1].value.set( 1 / w, 1 / h )
			w = Math.max( 1, Math.floor( w * 0.5 ) )
			h = Math.max( 1, Math.floor( h * 0.5 ) )
		}

		for ( let i = BLOOM_MIPS - 2; i >= 0; i-- ) {
			const src = i === BLOOM_MIPS - 2 ? this._downRT[BLOOM_MIPS - 1] : this._upRT[i + 1]
			this._upInvSize[i].value.set( 1 / src.width, 1 / src.height )
		}
	}

	updateBefore( frame ) {
		const { renderer } = frame

		frame.updateBeforeNode( this.scenePass )

		const size = renderer.getDrawingBufferSize( _size )
		this.setSize( size.width, size.height )

		_rendererState = RendererUtils.resetRendererState( renderer, _rendererState )

		for ( let i = 0; i < BLOOM_MIPS; i++ ) {
			renderer.setRenderTarget( this._downRT[i] )
			_quadMesh.material = this._downMats[i]
			_quadMesh.name = `KarisBloomDown_${i}`
			_quadMesh.render( renderer )
		}

		for ( let i = BLOOM_MIPS - 2; i >= 0; i-- ) {
			renderer.setRenderTarget( this._upRT[i] )
			_quadMesh.material = this._upMats[i]
			_quadMesh.name = `KarisBloomUp_${i}`
			_quadMesh.render( renderer )
		}

		RendererUtils.restoreRendererState( renderer, _rendererState )
	}

	setup( builder ) {
		this.inputNode.build( builder )
		if ( this._built ) return this._textureNode
		this._built = true

		const sharedContext = context( builder.getSharedContext() )

		const makeDown = ( srcTex, invSize, useKaris ) => Fn( () => {
			const uvNode = uv()
			const ts = invSize
			const tap = ( dx, dy ) => {
				const c = srcTex.sample( uvNode.add( ts.mul( vec2( dx, dy ) ) ) ).rgb.max( 0 )
				if ( !useKaris ) return c
				return c.mul( smoothstep( this.threshold, this.threshold.add( this.smoothWidth ), luminance( c ) ) )
			}

			const a = tap( -2, 2 )
			const b = tap( 0, 2 ).toVar()
			const c = tap( 2, 2 )
			const d = tap( -1, 1 )
			const e = tap( 1, 1 )
			const f = tap( -2, 0 ).toVar()
			const g = tap( 0, 0 ).toVar()
			const h = tap( 2, 0 ).toVar()
			const i = tap( -1, -1 )
			const j = tap( 1, -1 )
			const k = tap( -2, -2 )
			const l = tap( 0, -2 ).toVar()
			const m = tap( 2, -2 )

			const g0 = d.add( e ).add( i ).add( j ).mul( 0.25 ).toConst()
			const g1 = a.add( b ).add( g ).add( f ).mul( 0.25 ).toConst()
			const g2 = b.add( c ).add( h ).add( g ).mul( 0.25 ).toConst()
			const g3 = f.add( g ).add( l ).add( k ).mul( 0.25 ).toConst()
			const g4 = g.add( h ).add( m ).add( l ).mul( 0.25 ).toConst()

			if ( useKaris ) {
				const w0 = float( 0.5 ).div( luminance( g0 ).add( 1 ) ).toConst()
				const w1 = float( 0.125 ).div( luminance( g1 ).add( 1 ) ).toConst()
				const w2 = float( 0.125 ).div( luminance( g2 ).add( 1 ) ).toConst()
				const w3 = float( 0.125 ).div( luminance( g3 ).add( 1 ) ).toConst()
				const w4 = float( 0.125 ).div( luminance( g4 ).add( 1 ) ).toConst()
				const wSum = w0.add( w1 ).add( w2 ).add( w3 ).add( w4 ).max( 1e-5 )
				const sum = g0.mul( w0 ).add( g1.mul( w1 ) ).add( g2.mul( w2 ) ).add( g3.mul( w3 ) ).add( g4.mul( w4 ) )
				return vec4( sum.div( wSum ), 1 )
			}

			return vec4( g0.mul( 0.5 ).add( g1.add( g2 ).add( g3 ).add( g4 ).mul( 0.125 ) ), 1 )
		} )

		const makeUp = ( smallTex, downTex, invSize, applyStrength ) => Fn( () => {
			const uvNode = uv()
			const ts = invSize.mul( 1.25 ).toConst()
			const s = ( dx, dy ) => smallTex.sample( uvNode.add( ts.mul( vec2( dx, dy ) ) ) ).rgb

			const tent = s( -1, 1 ).add( s( 1, 1 ) ).add( s( -1, -1 ) ).add( s( 1, -1 ) )
				.add( s( 0, 1 ).add( s( -1, 0 ) ).add( s( 1, 0 ) ).add( s( 0, -1 ) ).mul( 2 ) )
				.add( s( 0, 0 ).mul( 4 ) )
				.mul( 1 / 16 )

			const downColor = downTex.sample( uvNode ).rgb
			const mixed = mix( downColor, tent, this.scatter )
			return vec4( applyStrength ? mixed.mul( this.strength ) : mixed, 1 )
		} )

		const downSrcs = [
			this.inputNode,
			...this._downRT.slice( 0, -1 ).map( rt => texture( rt.texture ) ),
		]
		for ( let i = 0; i < BLOOM_MIPS; i++ ) {
			const mat = this._downMats[i]
			mat.contextNode = sharedContext
			mat.fragmentNode = makeDown( downSrcs[i], this._downInvSize[i], i === 0 )()
			mat.needsUpdate = true
		}

		for ( let i = BLOOM_MIPS - 2; i >= 0; i-- ) {
			const smallTex = texture( i === BLOOM_MIPS - 2 ? this._downRT[BLOOM_MIPS - 1].texture : this._upRT[i + 1].texture )
			const downTex = texture( this._downRT[i].texture )
			const mat = this._upMats[i]
			mat.contextNode = sharedContext
			mat.fragmentNode = makeUp( smallTex, downTex, this._upInvSize[i], i === 0 )()
			mat.needsUpdate = true
		}

		return this._textureNode
	}

	dispose() {
		super.dispose()
		for ( const rt of this._downRT ) rt.dispose()
		for ( const rt of this._upRT ) rt.dispose()
		for ( const mat of this._downMats ) mat.dispose()
		for ( const mat of this._upMats ) mat.dispose()
	}
}

/**
 * `floorRadius`: the plain floor's. `set( { aa, ao, gi, blur, bloom, vignette, sound } )` picks how
 * the edges are smoothed (an id of `AA_MODES`) and turns each effect on or off; with MSAA and every
 * effect off the scene renders straight, at no cost. `update( delta )` runs once a frame, after the
 * camera moved. `aoAmount`, `giAmount`, `blurAmount`, `bloomAmount`, `bloomBoost`, `gamma`,
 * `contrast`, `brightness`, `vignetteAmount` and `resetHistory` are exposed. `canGI` is false on a
 * device that cannot render the bounce's texture format.
 */
export function createFurDancePipeline( { floorRadius } ) {
	const { renderer, scene, camera } = stage3d
	const renderPipeline = new RenderPipeline( renderer )
	// The scene camera's range: over the whole picture, `cameraNear` and `cameraFar` are the quad's.
	const sceneNear = uniform( camera.near ).onRenderUpdate( () => camera.near )
	const sceneFar = uniform( camera.far ).onRenderUpdate( () => camera.far )

	const standInFloor = new Mesh( new CircleGeometry( floorRadius, 48 ), new MeshBasicNodeMaterial() )
	standInFloor.rotation.x = -Math.PI / 2
	standInFloor.layers.set( STAND_IN_LAYER )
	stage3d.add( standInFloor )
	const layers = new Layers()
	layers.set( STAND_IN_LAYER )

	const standInMRT = mrt( { output: packNormalToRGB( normalView ), velocity: standInMotion } )
	standInMRT.setClearColor( 'velocity', 0x000000, 0 )

	const standIn = pass( scene, camera, { samples: 0, type: UnsignedByteType } )
	standIn.name = 'Fur Dance stand-in'
	standIn.setLayers( layers )
	standIn.transparent = false
	standIn.setMRT( standInMRT )
	// At half the size: what reads it works at half the size or less, and a full-size drawing
	// only costs them more to sample.
	standIn.setResolutionScale( 0.5 )
	const normals = standIn.getTextureNode()
	const depth = standIn.getTextureNode( 'depth' )
	const moved = standIn.getTextureNode( 'velocity' )
	standIn.getTexture( 'velocity' ).type = HalfFloatType

	const sceneNormal = sample( at => {
		const n = unpackRGBToNormal( normals.sample( at ).rgb )
		return select( dot( n, n ).greaterThan( 1e-4 ), n, vec3( 0, 0, 1 ) ).normalize()
	} )

	// Rendered smaller, filtered there, and read back by the picture.
	const smaller = ( node, scale, options ) => rtt( node, null, null, { resolutionScale: scale, depthBuffer: false, ...options } )

	// The picture, drawn the first time a way of smoothing it is picked: `pass` renders it,
	// `picture` is its smoothed colour, and `raw` the colour the bounce gathers.
	const pictures = {}

	// Four samples a pixel: the renderer's own antialiasing.
	const drawMSAA = () => {
		const scenePass = pass( scene, camera )
		const picture = scenePass.getTextureNode( 'output' )
		return { key: 'msaa', pass: scenePass, picture, raw: picture, nodes: [scenePass] }
	}

	// One sample a pixel, the camera jittered a little differently each frame, and the frames before
	// brought back over it by how everything moved since. At the picture's size, or at half of it,
	// which TAAU brings back to the full size.
	const drawJittered = () => {
		const jittered = pass( scene, camera, { samples: 0 } )
		jittered.name = 'Fur Dance jittered'
		jittered.setMRT( mrt( { output, velocity: sceneVelocity } ) )
		const raw = jittered.getTextureNode( 'output' )
		const smooth = taau( raw, jittered.getTextureNode( 'depth' ), jittered.getTextureNode( 'velocity' ), camera )
		return { key: 'taa', pass: smooth, picture: smooth.getTextureNode(), raw, jittered, smooth, nodes: [smooth, jittered] }
	}

	const pictureFor = aa => {
		const key = aa === 'msaa' ? 'msaa' : 'taa'
		pictures[key] ??= key === 'msaa' ? drawMSAA() : drawJittered()
		return pictures[key]
	}

	// Darker where the fur and the floor hide the sky: under the dancer, under its long hair, between its limbs.
	// At a quarter of the size, like the bounce below: the denoiser brings both back to the picture.
	const aoPass = ao( depth, sceneNormal, camera )
	aoPass.resolutionScale = LIGHT_SCALE
	aoPass.useTemporalFiltering = true
	aoPass.samples.value = 12
	aoPass.radius.value = 0.9
	aoPass.thickness.value = 1

	// The colours nearby surfaces send each other: the coat onto the floor, the floor under the arms.
	// Also provides horizon-bitfield AO (`getAONode()`) from the same pass when GI is enabled, saving
	// an extra GTAO pass. It gathers the colours of the picture in use.
	const canGI = !renderer.backend.isWebGPUBackend || renderer.hasFeature( 'rg11b10ufloat-renderable' )
	let giPass = null
	const bounceOf = from => {
		if ( !giPass ) {
			giPass = ssgi( from.raw, depth, sceneNormal, camera )
			giPass.resolutionScale = LIGHT_SCALE
			giPass.useTemporalFiltering = true
			giPass.sliceCount.value = 2
			giPass.stepCount.value = 8
			giPass.radius.value = 3
			giPass.thickness.value = 0.5
			giPass.aoIntensity.value = 1.35
			giPass.giIntensity.value = 16
		}
		giPass.beautyNode = from.raw
		return giPass
	}

	const makeRawLight = ( withAO, withGI ) => Fn( () => {
		const uvNode = uv()
		const halfSize = vec2( textureSize( depth, 0 ) ).toConst()
		const halfMax = ivec2( halfSize ).sub( 1 ).toConst()
		const halfTexel = clamp( ivec2( floor( uvNode.mul( halfSize ) ) ), ivec2( 0 ), halfMax ).toConst()
		const d = textureLoad( depth, halfTexel ).r.toConst()
		const out = vec4( 0, 0, 0, 1 ).toVar()

		// Sky guard: SSGINode clears to white (0xffffff) and discards sky, so force sky pixels to
		// black GI / 1.0 AO before DenoiseNode computes 3x3 neighborhood moments.
		If( isBackgroundDepth( d ).not(), () => {
			const giVal = vec3( 0 ).toVar()
			const aoVal = float( 1 ).toVar()

			if ( withGI ) {
				const giRaw = giPass.getGINode()
				const giSize = vec2( textureSize( giRaw, 0 ) ).toConst()
				const giMax = ivec2( giSize ).sub( 1 ).toConst()
				const giTexel = clamp( ivec2( floor( uvNode.mul( giSize ) ) ), ivec2( 0 ), giMax ).toConst()

				const loadValidGI = ti => {
					const cTi = clamp( ti, ivec2( 0 ), giMax ).toConst()
					const dCoord = clamp( ivec2( floor( vec2( cTi ).add( 0.5 ).mul( halfSize ).div( giSize ) ) ), ivec2( 0 ), halfMax )
					return {
						valid: isBackgroundDepth( textureLoad( depth, dCoord ).r ).not(),
						color: textureLoad( giRaw, cTi ).rgb.max( 0 ),
					}
				}

				const curr = textureLoad( giRaw, giTexel ).rgb.max( 0 ).toVar()

				// 5-tap Karis outlier clamp suppresses isolated single-ray fireflies while keeping vivid color bounce.
				const cK = karis( curr ).toConst()
				const m1 = cK.toVar()
				const m2 = cK.mul( cK ).toVar()
				for ( const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] ) {
					const nb = loadValidGI( giTexel.add( ivec2( dx, dy ) ) )
					const nbK = karis( select( nb.valid, nb.color, curr ) ).toConst()
					m1.addAssign( nbK )
					m2.addAssign( nbK.mul( nbK ) )
				}
				const mean = m1.div( 5 ).toConst()
				const std = m2.div( 5 ).sub( mean.mul( mean ) ).max( 0 ).sqrt().toConst()
				const maxL = luminance( mean ).add( luminance( std ).mul( 2.2 ) )
				const lCenter = luminance( cK )
				const clampedK = select( lCenter.greaterThan( maxL ), cK.mul( maxL.div( lCenter.max( 1e-4 ) ) ), cK )
				const clean = unkaris( clampedK ).toConst()
				giVal.assign( clean.div( luminance( clean ).mul( 0.08 ).add( 1 ) ) )

				if ( withAO ) aoVal.assign( textureLoad( giPass.getAONode(), giTexel ).r )
			} else if ( withAO ) {
				const aoRaw = aoPass.getTextureNode()
				const aoSize = vec2( textureSize( aoRaw, 0 ) ).toConst()
				const aoMax = ivec2( aoSize ).sub( 1 ).toConst()
				const aoTexel = clamp( ivec2( floor( uvNode.mul( aoSize ) ) ), ivec2( 0 ), aoMax )
				aoVal.assign( textureLoad( aoRaw, aoTexel ).r )
			}

			out.assign( withGI ? vec4( giVal, aoVal ) : vec4( vec3( aoVal ), 1 ) )
		} )

		return out
	} )()

	// Pre-build the active sub-pass with an empty TSL stack so its internal nodes never leak into `makeRawLight`'s body.
	const makeRawNode = ( withAO, withGI ) => {
		const rawNode = new Node( 'vec4' )
		rawNode.setup = builder => {
			const prevStack = getCurrentStack()
			setCurrentStack( null )
			try {
				if ( withGI ) giPass.build( builder )
				else if ( withAO ) aoPass.build( builder )
			} finally {
				setCurrentStack( prevStack )
			}
			return makeRawLight( withAO, withGI )
		}
		return rawNode
	}

	let rawLight = null
	let denoiseNode = null
	let lightKey = null
	let wasDenoising = false

	// The bounce is gathered from the picture in use, so the denoiser built around it is made
	// again when the picture changes; the occlusion alone reads the plain drawing only.
	const ensureDenoiser = ( from, withAO, withGI ) => {
		const key = withGI ? `${from.key}:${withAO}:gi` : 'ao'
		if ( key === lightKey && denoiseNode !== null ) return denoiseNode
		lightKey = key
		denoiseNode?.dispose()
		rawLight?.dispose()
		if ( withGI ) bounceOf( from )
		// Denoised at the size it was gathered at: the three passes of the denoiser at half the size
		// cost four times as much, to sharpen what the picture then reads through a bilinear tap.
		rawLight = rtt( makeRawNode( withAO, withGI ), null, null, { resolutionScale: LIGHT_SCALE, depthBuffer: false, type: HalfFloatType } )
		denoiseNode = temporalDenoise( rawLight, {
			depth,
			normal: sceneNormal,
			camera,
			velocity: moved,
			alpha: withAO && withGI,
			quality: 'fast',
		} )
		denoiseNode.iterations = 2
		denoiseNode.maxFrames.value = 14
		denoiseNode.luminancePhi.value = 5
		denoiseNode.planePhi.value = 0.14
		denoiseNode.normalPhi.value = 48
		return denoiseNode
	}

	// A moving thing blurs past its own outline: each pixel is blurred the way the fastest
	// thing near it moved, found in tiles, then among each tile's neighbours.
	// A pixel of the picture: the plain drawing is half its size, and `.zw` holds camera-free motion.
	let tiles = null
	let spread = null
	let lit = null
	const around = [-1, 0, 1].flatMap( y => [-1, 0, 1].map( x => [x, y] ) )
	const blurAmount = uniform( 0.6 )
	const frameScale = uniform( 1 ) // a usual frame over this one, set by update()

	// Half of a streak, as a part of the picture: how far `motion` goes this frame while the shutter
	// is open, at most half the longest blur.
	const halfStreak = motion => {
		const reach = motion.mul( blurAmount.mul( frameScale ).mul( 0.5 ) ).toVar()
		return reach.mul( float( LONGEST / 2 ).div( length( reach ).max( LONGEST / 2 ) ) )
	}
	// How much a streak `radius` pixels long covers a point `apart` pixels from where it starts:
	// less and less to its end (cone), or all of it to its end (cylinder).
	const cone = ( apart, radius ) => clamp( float( 1 ).sub( apart.div( radius ) ), 0, 1 )
	const cylinder = ( apart, radius ) => float( 1 ).sub( smoothstep( radius.mul( 0.95 ), radius.mul( 1.05 ), apart ) )
	// How far in front of `b` `a` is, both distances from the camera: 1 in front, 0 behind.
	const inFront = ( a, b ) => clamp( float( 1 ).sub( a.sub( b ).div( min( a, b ).mul( SOFT_DEPTH ) ) ), 0, 1 )

	// After McGuire et al., "A Reconstruction Filter for Plausible Motion Blur" (2012).
	const smear = source => Fn( () => {
		const own = source.sample( screenUV ).rgb.toVar()
		const out = own.toVar()
		// The farthest anything near the pixel moves: under half a pixel, there is nothing to blur.
		const reach = halfStreak( spread.sample( screenUV ).xy ).toVar()
		const reachPixels = length( reach.mul( screenSize ) ).toVar()
		If( reachPixels.greaterThan( 0.5 ), () => {
			// The plain drawing, texel by texel: how far each point is, and how far it moved.
			const size = vec2( textureSize( moved ) ).toConst()
			const last = ivec2( size ).sub( 1 ).toConst()
			const texelAt = at => clamp( ivec2( floor( at.mul( size ) ) ), ivec2( 0 ), last )
			const distanceAt = texel => perspectiveDepthToViewZ( textureLoad( depth, texel ).r, sceneNear, sceneFar ).negate()
			const streakAt = texel => length( halfStreak( textureLoad( moved, texel ).zw ).mul( screenSize ) ).max( 0.5 )
			const here = texelAt( screenUV ).toConst()
			const distance = distanceAt( here ).toConst()
			const streak = streakAt( here ).toConst()
			// The pixel's own colour counts for less, the longer its streak.
			const weight = streak.reciprocal().toVar()
			const sum = own.mul( weight ).toVar()
			// The samples start a little apart from one pixel to the next, so few of them do.
			const start = interleavedGradientNoise( screenCoordinate.xy ).sub( 0.5 ).toConst()
			for ( let tap = 0; tap < TAPS; tap++ ) {
				// Along the streak, from one end to the other.
				const along = start.add( tap + 1 ).div( TAPS + 1 ).mul( 2 ).sub( 1 )
				const at = screenUV.add( reach.mul( along ) )
				const there = texelAt( at )
				const distanceThere = distanceAt( there )
				const streakThere = streakAt( there )
				const apart = reachPixels.mul( abs( along ) )
				// What moves in front blurs over the pixel, the pixel's own streak shows what is behind
				// it, and two streaks blend where both reach.
				const tapWeight = inFront( distanceThere, distance ).mul( cone( apart, streakThere ) )
					.add( inFront( distance, distanceThere ).mul( cone( apart, streak ) ) )
					.add( cylinder( apart, streakThere ).mul( cylinder( apart, streak ) ).mul( 2 ) )
					.toVar()
				weight.addAssign( tapWeight )
				sum.addAssign( source.sample( at ).level( 0 ).rgb.mul( tapWeight ) )
			}
			out.assign( sum.div( weight ) )
		} )
		return out
	} )()

	// The length of a usual frame, in seconds: each frame moves it a little, and by half again at most.
	let usualFrame = 1 / 60
	const update = delta => {
		usualFrame += ( Math.min( delta, usualFrame * 1.5 ) - usualFrame ) * 0.05
		// A streak spans a usual frame's motion, whatever this frame's length: a longer one moved
		// farther, and would streak farther. A frame as long as the stage allows blurs nothing.
		frameScale.value = delta >= STALL ? 0 : Math.min( 4, usualFrame / delta )
		// The materials TAAU compiled read the projection without its jitter, also once it is no longer in use.
		if ( pictures.taa ) syncUnjitteredProjection( camera )
	}

	const aoAmount = uniform( 1 )
	const giAmount = uniform( 1 )
	const bloomAmount = uniform( 0.65 )
	const bloomBoost = uniform( 0 )
	const gamma = uniform( 1 )
	const contrast = uniform( 1 )
	const brightness = uniform( 0 )
	const vignetteAmount = uniform( 0.65 )

	// Highlight bloom across bright fur tips, specular glints, and floor rings, of the picture in use.
	let bloomPass = null
	const bloomOf = from => {
		bloomPass ??= new KarisBloomNode( from.pass, from.picture, 1.45, 0.6, 0.92, 0.12 )
		bloomPass.setInput( from.pass, from.picture )
		return bloomPass.getTextureNode()
	}

	// Audio-reactive gamma / contrast / brightness grade after Stained Glass's vjing.fs.
	const vjGrade = Fn( ( [col] ) => {
		const lifted = max( col, vec3( 0 ) ).pow( vec3( float( 1 ).div( gamma.max( 0.25 ) ) ) )
		return max( vec3( 0 ), lifted.sub( 0.5 ).mul( contrast ).add( 0.5 ).add( brightness ) )
	} )

	let smoothing = null // the last `aa`
	const set = ( { aa = 'msaa', ao: withAO, gi: withGI, blur: withBlur, bloom: withBloom, vignette: withVignette, sound: withSound = false } ) => {
		withGI = withGI && canGI
		if ( !AA_MODES.some( mode => mode.id === aa ) ) aa = 'msaa'
		const from = pictureFor( aa )
		if ( from.smooth ) {
			from.jittered.setResolutionScale( aa === 'taau' ? 0.5 : 1 )
			// About 8 jitter phases for each output pixel an input pixel covers, as TAAU advises.
			from.smooth.jitterPhases = aa === 'taau' ? 32 : 8
			if ( aa !== smoothing ) from.smooth.resetHistory()
		}
		smoothing = aa
		const { picture } = from

		let color = picture.rgb
		if ( withAO || withGI ) {
			const denoiser = ensureDenoiser( from, withAO, withGI )
			if ( !wasDenoising ) denoiser.reset()
			wasDenoising = true
			const denoised = denoiser.getTextureNode()
			const lightAt = denoised.sample( screenUV ).toVar()
			const distance = perspectiveDepthToViewZ( depth.sample( screenUV ).r, sceneNear, sceneFar ).negate().toVar()
			const valid = distance.lessThan( sceneFar.mul( 0.99 ) )
			if ( withAO ) {
				const aoSample = withGI ? lightAt.a : lightAt.r
				// Deep in the fur a little light always gets through, and far floor occlusion fades out
				// from 18 units away, past the dancer even when the camera is pulled all the way back.
				const aoFactor = select(
					valid,
					mix( float( 1 ), aoSample.mul( 0.8 ).add( 0.2 ), smoothstep( 28, 18, distance ) ),
					float( 1 )
				)
				color = color.mul( mix( float( 1 ), aoFactor, aoAmount ) )
			}
			if ( withGI ) {
				const up = cameraViewMatrix.mul( vec4( 0, 1, 0, 0 ) ).xyz
				const floorAt = smoothstep( 0.985, 0.998, dot( sceneNormal.sample( screenUV ).rgb.normalize(), up ) )
				const giLight = select( valid, lightAt.rgb.mul( mix( 0.4, 1.6, floorAt ) ), vec3( 0 ) )
				color = color.add( picture.rgb.mul( giLight ).mul( giAmount ) )
			}
		} else {
			wasDenoising = false
		}
		if ( withBlur ) {
			if ( !tiles ) {
				const texel = vec2( 0.5 ).div( textureSize( moved ) )
				tiles = smaller( fastest( moved, [[-2, -2], [2, -2], [-2, 2], [2, 2]], texel, 'zw' ), 1 / TILE, { format: RGFormat } )
				spread = smaller( fastest( tiles, around, texel.mul( TILE ), 'xy' ), 1 / TILE, { format: RGFormat } )
			}
			if ( withAO || withGI ) {
				if ( !lit ) lit = rtt( vec4( picture.rgb, 1 ) )
				lit.node = vec4( color, 1 )
				color = smear( lit )
			} else {
				color = smear( picture )
			}
		}
		color = rollHighlights( vjGrade( color ) )
		if ( withBloom ) {
			color = color.add( bloomOf( from ).sample( screenUV ).rgb.mul( bloomAmount.add( bloomBoost ) ) )
		}
		if ( withVignette ) {
			// From the middle of the picture, 0, to its corners, 1.
			const out = length( screenUV.sub( 0.5 ) ).mul( Math.SQRT2 )
			color = color.mul( float( 1 ).sub( vignetteAmount.mul( smoothstep( 0.3, 1.05, out ) ) ) )
		}
		// Single final 8-bit sRGB dither over the denoised, graded, bloomed output.
		renderPipeline.outputNode = vec4( dither( color ), picture.a )
		renderPipeline.needsUpdate = true
		stage3d.renderPipeline = aa !== 'msaa' || withAO || withGI || withBlur || withBloom || withVignette || withSound ? renderPipeline : null
	}

	return stage3d.own( {
		canGI,
		aoAmount,
		giAmount,
		blurAmount,
		bloomAmount,
		bloomBoost,
		gamma,
		contrast,
		brightness,
		vignetteAmount,
		resetHistory: () => {
			denoiseNode?.reset()
			pictures.taa?.smooth.resetHistory()
		},
		set,
		update,
		dispose() {
			if ( stage3d.renderPipeline === renderPipeline ) stage3d.renderPipeline = null
			renderPipeline.dispose()
			standInFloor.removeFromParent()
			standInFloor.geometry.dispose()
			standInFloor.material.dispose()
			const drawn = Object.values( pictures ).flatMap( from => from.nodes )
			for ( const node of [lit, spread, tiles, denoiseNode, rawLight, bloomPass, giPass, aoPass, standIn, ...drawn] ) node?.dispose()
		},
	} )
}
