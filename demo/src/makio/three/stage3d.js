import * as THREE from 'three/webgpu'
import { LoadingManager, NoToneMapping, PCFShadowMap, PerspectiveCamera, Scene, WebGPURenderer } from 'three/webgpu'

import { keepCoreModeOnWebKit, resizeIfChanged } from '../../standalone/webkitStartup'
import { cacheShaderModules, consumeEarlyWebGPUDevice, resolvePowerPreference, warmTransferPipelines } from '../../standalone/windowsStartup'
import stage from '../core/stage'
import OrbitControl from './controls/OrbitControl'

class Stage3D {
	constructor() {
		this.scene = new Scene()
		this.camera = new PerspectiveCamera( 55, stage.width / stage.height, 1, 100 )
		this.camera.position.set( 0, 0, 10 )
		this.camera.lookAt( 0, 0, 0 )
		this.isWebGPU = false
		this.backend = 'uninitialized'
		this.isResizeSubscribed = false
		this.initializing = false
		this.owned = []
		this._sizeState = { pixelRatio: 0, width: 0, height: 0 }
		this._warmPromise = null
	}

	warm( options = {} ) {
		if ( this.renderer && this._warmPromise === null ) return Promise.resolve( this.renderer )
		if ( this._warmPromise ) return this._warmPromise
		this.maxPixelRatio = options.maxPixelRatio ?? this.maxPixelRatio ?? Infinity
		this._warmPromise = ( async () => {
			try {
				const params = new URLSearchParams( window.location.search )
				const forceWebGL = params.has( 'webgl' )
				const powerPreference = resolvePowerPreference( window.location?.search ?? '' )
				const earlyDevice = forceWebGL ? undefined : await consumeEarlyWebGPUDevice()
				const wantsTiming = params.has( 'timing' )
				const GPUTimerCtor = THREE.GPUTimer
				const renderer = new WebGPURenderer( {
					antialias: true,
					alpha: false,
					...( powerPreference ? { powerPreference } : {} ),
					...( earlyDevice ? { device: earlyDevice } : {} ),
					// `?webgl` exercises every demo's WebGL2 fallback on a WebGPU browser.
					forceWebGL,
					// `?timing` records GPU pass durations (r187 uses `trackTimestamp`; r188+ uses `GPUTimer`).
					...( wantsTiming && !GPUTimerCtor ? { trackTimestamp: true } : {} ),
				} )
				this.renderer = renderer

				const pixelRatio = Math.min( stage.devicePixelRatio, this.maxPixelRatio ?? Infinity )
				resizeIfChanged( renderer, this._sizeState, pixelRatio, stage.width, stage.height )
				renderer.domElement.classList.add( 'three' )

				if ( import.meta.env.DEV && new URLSearchParams( window.location.search ).has( 'inspector' ) ) {
					const { Inspector } = await import( 'three/addons/inspector/Inspector.js' )
					renderer.inspector = new Inspector()
					const style = document.createElement( 'style' )
					style.textContent = `#profiler-toggle:not(.position-right.panel-open) { right: 56px; }`
					document.head.appendChild( style )
				}

				await renderer.init()
				keepCoreModeOnWebKit( renderer, 4 )
				this._gpuTimer = wantsTiming && GPUTimerCtor ? new GPUTimerCtor( renderer ) : null
				this._gpuTimerPending = false
				this._gpuTimerFrame = 0
				this._trackLegacyTimestamps = !GPUTimerCtor && renderer.backend?.trackTimestamp === true
				this.gpuTime = null
				this.isWebGPU = renderer.backend?.isWebGPUBackend === true
				if ( this.isWebGPU ) {
					if ( !globalThis.__pipelineCapture ) cacheShaderModules( renderer.backend.device )
					warmTransferPipelines( renderer )
				}
				this.backend = this.isWebGPU ? 'webgpu' : 'webgl2'
				console.info( `[meshline demo] ${this.backend.toUpperCase()} backend` )
				document.body.appendChild( renderer.domElement )

				if ( renderer.inspector?.domElement ) {
					document.body.appendChild( renderer.inspector.domElement )
				}

				// `?shaderaudit` warns of the pipelines built once a demo plays: `window.__shaders.report()`.
				if ( new URLSearchParams( window.location.search ).has( 'shaderaudit' ) ) ( await import( '../../utils/shaderAudit' ) ).installShaderAudit( renderer, { stage: this } )

				renderer.setAnimationLoop( this.update )
				return renderer
			} catch ( error ) {
				this.renderer = null
				throw error
			} finally {
				this._warmPromise = null
			}
		} )()
		return this._warmPromise
	}

	async initRender( options = {} ) {
		this.maxPixelRatio = options.maxPixelRatio ?? Infinity
		await this.warm( options )
		if ( this.renderer?._transferWarmPromise ) {
			await this.renderer._transferWarmPromise
		}

		this.resetForDemo( options )
		if ( !this.isResizeSubscribed ) {
			stage.onResize.add( this.resize )
			this.isResizeSubscribed = true
		}

		this.syncSize()
	}

	resetForDemo( { background = 0x000000, clearAlpha = 1, fov = 55, near = 1, far = 100 } = {} ) {
		this.renderer.setClearColor( background, clearAlpha )
		this.renderer.toneMapping = NoToneMapping
		this.renderer.shadowMap.enabled = false
		this.renderer.shadowMap.transmitted = false
		this.renderer.shadowMap.type = PCFShadowMap

		this.camera.fov = fov
		this.camera.near = near
		this.camera.far = far
		this.camera.zoom = 1
		this.camera.up.set( 0, 1, 0 )
		this.camera.position.set( 0, 0, 10 )
		this.camera.lookAt( 0, 0, 0 )
		this.camera.updateProjectionMatrix()

		this.resetScene()
	}

	resetScene() {
		this.scene.background = null
		this.scene.backgroundNode = null
		this.scene.environment = null
		this.scene.environmentIntensity = 1
		this.scene.fog = null

		this.control = null
		this.renderPipeline = null
		this.postFX = null
	}

	//---------------------------------------------------------- DEMO LIFETIME
	// What a demo creates through these helpers, or adds to the scene, is released
	// by clearDemo(), which ExampleView runs after the demo's optional dispose().

	/** Orbit the camera. Options are OrbitControl properties, plus target, cameraOffset, theta and phi. */
	orbit( radius, options ) {
		this.control = this.own( new OrbitControl( this.camera, radius, options ) )
		return this.control
	}

	/** Release `resource` with the demo: a function, or anything with dispose(), destroy() or remove(). */
	own( resource ) {
		this.owned.push( resource )
		return resource
	}

	/** Subscribe to a Signal or an EventTarget for as long as the demo runs. */
	listen( source, ...args ) {
		const [add, remove] = source.addEventListener ? ['addEventListener', 'removeEventListener'] : ['add', 'remove']
		source[add]( ...args )
		this.own( () => source[remove]( ...args ) )
	}

	/** A LoadingManager whose downloads stop when the demo is left, so the next demo never waits for them. */
	loadingManager() {
		const manager = new LoadingManager()
		// Unlike manager.abort(), this also fails what its loaders request later, such as a model's decoder.
		this.own( () => manager.abortController.abort() )
		return manager
	}

	clearDemo() {
		for ( const resource of this.owned.splice( 0 ).reverse() ) this.release( resource )

		const objects = []
		this.scene.traverse( object => objects.push( object ) )
		for ( const object of objects.slice( 1 ) ) {
			object.removeFromParent()
			object.geometry?.dispose()
			for ( const material of [object.material].flat() ) material?.dispose()
			object.dispose()
		}

		this.resetScene()
		this._gpuTimerFrame = 0
		this.gpuTime = null
		this.renderer?.setClearColor( 0x000000 )
	}

	release( resource ) {
		if ( typeof resource === 'function' ) return resource()
		// Before r187 a storage buffer only leaves the GPU through the renderer.
		if ( resource.isBufferAttribute ) this.renderer._attributes.delete( resource )
		const dispose = resource.dispose ?? resource.destroy ?? resource.remove
		dispose.call( resource )
	}

	//---------------------------------------------------------- RENDER
	update = () => {
		// A collapsed or hidden host (a 0×0 iframe, a closed panel) has no
		// swapchain to draw into; rendering would only raise validation errors.
		if ( !this.renderer || this.initializing || stage.width === 0 || stage.height === 0 ) {
			return
		}
		this.render()
	}

	render = () => {
		const timer = this._gpuTimer && !this._gpuTimerPending && ( this._gpuTimerFrame++ % 15 === 0 ) ? this._gpuTimer : null
		if ( timer ) timer.begin()
		try {
			if ( this.renderPipeline ) {
				this.renderPipeline.render()
			} else {
				this.renderer.render( this.scene, this.camera )
			}
		} finally {
			if ( timer ) {
				this._gpuTimerPending = true
				timer.end().then( ms => {
					this._gpuTimerPending = false
					if ( ms !== null && this.renderer ) {
						this.gpuTime = ms
						this.renderer.info.render.timestamp = ms
						this.renderer.info.compute.timestamp = 0
					}
				} ).catch( () => {
					this._gpuTimerPending = false
				} )
			} else if ( this._trackLegacyTimestamps ) {
				// Timestamp pools only hold a couple of thousand queries on r187, so drain them every frame.
				this.renderer.resolveTimestampsAsync( 'render' )
				this.renderer.resolveTimestampsAsync( 'compute' )
			}
		}
	}

	//---------------------------------------------------------- ADD / REMOVE OBJECT3D
	add = ( ...objects ) => { this.scene.add( ...objects ) }
	remove = ( ...objects ) => { this.scene.remove( ...objects ) }

	removeAll = () => {
		while ( this.scene.children.length > 0 ) {
			this.scene.remove( this.scene.children[0] )
		}
	}

	//---------------------------------------------------------- PAUSE / RESUME
	pause = () => {
		this.renderer?.setAnimationLoop( null )
		this.control && ( this.control.isActive = false )
	}

	resume = () => {
		this.renderer?.setAnimationLoop( this.update )
		this.control && ( this.control.isActive = true )
	}

	//---------------------------------------------------------- RESIZE
	syncSize() {
		let w = stage.width
		let h = stage.height
		if ( w === 0 || h === 0 ) return false
		let aspect = w / h

		if ( this.camera.isOrthographicCamera ) {
			this.camera.left = ( -this.frustumSize * aspect ) / 2
			this.camera.right = ( this.frustumSize * aspect ) / 2
			this.camera.top = this.frustumSize / 2
			this.camera.bottom = -this.frustumSize / 2
		} else {
			this.camera.aspect = aspect
		}

		this.camera.updateProjectionMatrix()

		const pixelRatio = Math.min( stage.devicePixelRatio, this.maxPixelRatio ?? Infinity )
		resizeIfChanged( this.renderer, this._sizeState, pixelRatio, w, h )
		this.postFX?.resize( w, h )
		return true
	}

	resize = () => {
		if ( !this.syncSize() ) return
		if ( !this.initializing ) this.render()
	}

	//---------------------------------------------------------- GETTERS / SETTERS
	set fov( value ) {
		this.camera.fov = value
		this.camera.updateProjectionMatrix()
	}
	get fov() { return this.camera.fov }

	//---------------------------------------------------------- DISPOSE
	dispose() {
		this.renderer?.setAnimationLoop( null )
		this.removeAll()
		this.control?.disable()
		if ( this.isResizeSubscribed ) {
			stage.onResize.remove( this.resize )
			this.isResizeSubscribed = false
		}
		this.renderer?.clear()
		this.renderer?.dispose()
		this.renderer?.domElement.remove()
		this.renderer = null
		this._gpuTimer = null
		this._gpuTimerPending = false
		this._gpuTimerFrame = 0
		this._trackLegacyTimestamps = false
		this.gpuTime = null
		this._warmPromise = null
		this._sizeState = { pixelRatio: 0, width: 0, height: 0 }
		this.control = null
		this.renderPipeline = null
		this.postFX = null
	}

}

export default new Stage3D()
