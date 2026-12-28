import { float, Fn, instanceIndex, uint, uniform, vec4 } from 'three/tsl'
import { Color, Mesh, NoColorSpace, NoToneMapping, RenderTarget, RGBAFormat, Scene, UnsignedByteType, Vector2 } from 'three/webgpu'

import MeshLineNodeMaterial from './MeshLineNodeMaterial.js'
import { getDirectSnapStorage } from './positions/storagePositions.js'

const _size = new Vector2()
const _savedClearColor = new Color()
let _instancedPickingColorFn = null

const hasVertexProgressHook = options => !!(
	options.gpuPositionNode ||
	options.positionFn ||
	options.previousFn ||
	options.nextFn ||
	options.widthFn ||
	options.normalFn ||
	options.vertexFn
)

const getInstancedPickingColorNode = slotUniform => {
	if ( !_instancedPickingColorFn ) {
		_instancedPickingColorFn = Fn( ( [slot] ) => {
			const idx = instanceIndex.toUint()
			const hi = float( idx.shiftRight( uint( 8 ) ) ).mul( 1 / 255 )
			const lo = float( idx.bitAnd( uint( 255 ) ) ).mul( 1 / 255 )
			return vec4( slot, hi, lo, 1 )
		} )
	}
	return _instancedPickingColorFn( slotUniform )
}

class MeshLinePickingMaterial extends MeshLineNodeMaterial {

	static get type() {
		return 'MeshLinePickingMaterial'
	}

	constructor() {
		super()
		this.type = 'MeshLinePickingMaterial'
		this.isMeshLinePickingMaterial = true
		this._slot = uniform( 0 )
	}

	setSlot( slot ) {
		this._slot.value = slot / 255
	}

	customProgramCacheKey() {
		if ( this.constructor !== MeshLinePickingMaterial ) return super.customProgramCacheKey()
		return `${this.type}:${this._graphKey()}:${+( this.options?.instanceCount > 0 )}`
	}

	buildLine( options = {} ) {
		super.buildLine( {
			...options,
			antialias: false,
			transparent: false,
			alphaTest: 0,
			depthWrite: true,
			needsProgress: hasVertexProgressHook( options ),
			needsVertexColor: false,
			needsUV: false,
			gradientColor: null,
			map: null,
			alphaMap: null,
			colorFn: null,
			gradientFn: null,
			opacityFn: null,
			dashCount: null,
			dashRatio: null,
			dashFn: null,
			uvFn: null,
			discardFn: null,
			fragmentColorFn: null,
			fragmentAlphaFn: null,
		} )
		this.transparent = false
		this.alphaTest = 0
		this.depthWrite = true
	}

	setupShaders( builder ) {
		super.setupShaders( builder )

		const slotF = uniform( 0 ).onObjectUpdate( frame => frame.material?._slot?.value ?? 0 )
		const instanced = this.options && this.options.instanceCount > 0

		this.colorNode = instanced
			? getInstancedPickingColorNode( slotF )
			: vec4( slotF, float( 0 ), float( 0 ), 1 )

		// Keep exact joins exact, so a hit never lands on a clipped fold.
		this.opacityNode = this._foldCoverageNode ? Fn( () => this.clipFoldedJoins( float( 1 ) ) )() : float( 1 )
	}

}

/**
 * GPU pixel-picker for MeshLines. Renders registered lines with unique ID colors
 * to an offscreen target and reads back the pixel under the cursor to identify
 * which line / instance was hit.
 *
 * Works with GPU-positioned lines, instanced lines (any count), animated lines
 * and hook-driven geometry — because it reads what was rendered, not a CPU proxy.
 *
 * @example
 * const picker = new MeshLinePicker( renderer, scene, camera )
 * picker.add( meshLine )
 * window.addEventListener( 'pointermove', async ( e ) => {
 *   const hit = await picker.pick( e.clientX, e.clientY )
 *   if ( hit ) console.log( hit.line, hit.instanceId )
 * } )
 */
export default class MeshLinePicker {

	/**
	 * @param {import('three/webgpu').WebGPURenderer} renderer
	 * @param {import('three/webgpu').Scene} scene
	 * @param {import('three/webgpu').Camera} camera
	 * @param {{ targetSize?: number, hitRadius?: number }} [options]
	 *   - `hitRadius` multiplies the registered line's width when drawn into the
	 *     picking pass, making thin lines easier to hit (like raycast's `threshold`).
	 *     Default 15. Set to 1 for pixel-exact picking.
	 */
	constructor( renderer, scene, camera, { targetSize = 1, hitRadius = 15 } = {} ) {
		this.renderer = renderer
		this.scene = scene
		this.camera = camera
		this.targetSize = Math.max( 1, targetSize )
		this.hitRadius = Math.max( 1, hitRadius )

		this._pickScene = new Scene()
		this._registry = new Map()
		this._lineToSlot = new Map()
		this._nextSlot = 1

		const initialDpr = typeof this.renderer?.getPixelRatio === 'function' ? this.renderer.getPixelRatio() : 1
		const initialTargetSize = Math.max( 1, Math.ceil( this.targetSize * initialDpr ) )
		this._deviceTargetSize = initialTargetSize
		this._target = new RenderTarget( initialTargetSize, initialTargetSize, {
			format: RGBAFormat,
			type: UnsignedByteType,
			depthBuffer: true,
			stencilBuffer: false,
		} )
		this._target.texture.colorSpace = NoColorSpace
		this._target.texture.generateMipmaps = false
		this._bytesPerRow = Math.max( 256, Math.ceil( initialTargetSize * 4 / 256 ) * 256 )
		this._savedView = { enabled: true, fullWidth: 1, fullHeight: 1, offsetX: 0, offsetY: 0, width: 1, height: 1 }
		this._glReadState = null
		this._picking = false
		this._disposed = false
	}

	_ensureTargetSize() {
		const dpr = typeof this.renderer?.getPixelRatio === 'function' ? this.renderer.getPixelRatio() : 1
		const deviceTargetSize = Math.max( 1, Math.ceil( this.targetSize * dpr ) )
		if ( deviceTargetSize === this._deviceTargetSize ) return

		this._deviceTargetSize = deviceTargetSize
		this._target.setSize( deviceTargetSize, deviceTargetSize )

		// WebGPU enforces 256-byte row alignment on texture-to-buffer copies, so the
		// readback may be zero-padded per row. Track the padded stride for indexing.
		this._bytesPerRow = Math.max( 256, Math.ceil( deviceTargetSize * 4 / 256 ) * 256 )
	}

	/**
	 * Register a MeshLine for picking. The line's transform is tracked automatically.
	 * @param {import('./MeshLine.js').default} line
	 * @returns {this}
	 */
	add( line ) {
		if ( this._disposed ) return this
		if ( !line || !line.isMesh ) {
			console.warn( 'MeshLinePicker.add: expected a MeshLine (or Mesh).' )
			return this
		}
		if ( this._lineToSlot.has( line ) ) return this
		if ( this._nextSlot > 255 ) {
			console.warn( 'MeshLinePicker: slot limit reached (max 255 registered lines).' )
			return this
		}

		// A storage-backed line settles how it draws from the renderer.
		line._syncPositionStorage?.( this.renderer )
		if ( typeof line.ensureBuilt === 'function' ) line.ensureBuilt()
		if ( line.geometry?.isMeshLineSurfaceGeometry ) {
			console.warn( 'MeshLinePicker.add: world-space surfaces use standard triangle raycasting; call raycaster.intersectObject( surface ) instead.' )
			return this
		}

		const slot = this._nextSlot++
		const material = new MeshLinePickingMaterial()
		const options = line._effectiveOptions?.() ?? line._options ?? {}
		material.buildLine( {
			...options,
			needsVertexColor: false,
		} )
		material.setSlot( slot )

		const proxy = new Mesh( line.geometry, material )
		proxy.frustumCulled = false
		proxy.matrixAutoUpdate = false
		proxy.matrixWorldAutoUpdate = false
		if ( line.count > 0 ) proxy.count = line.count
		this._pickScene.add( proxy )

		const positionNode = options.gpuPositionNode ?? null
		const snap = getDirectSnapStorage( positionNode )
		const entry = {
			line,
			proxy,
			material,
			instanced: options.instanceCount > 0,
			join: line.material?.options?.join,
			positionNode,
			widthNode: snap?.widthNode ?? null,
			widthInW: !!snap?.widthInW,
			progressInW: !!snap?.progressInW,
			needsWidth: !!options.needsWidth,
			widthFn: options.widthFn ?? null,
		}
		this._registry.set( slot, entry )
		this._lineToSlot.set( line, slot )
		this._syncProxyMaterial( entry )
		return this
	}

	/**
	 * Unregister a MeshLine and dispose its picking material.
	 * @param {import('./MeshLine.js').default} line
	 * @returns {this}
	 */
	remove( line ) {
		const slot = this._lineToSlot.get( line )
		if ( slot === undefined ) return this
		const entry = this._registry.get( slot )
		this._pickScene.remove( entry.proxy )
		entry.material.dispose()
		this._registry.delete( slot )
		this._lineToSlot.delete( line )
		return this
	}

	/**
	 * Pick the line/instance under a canvas-relative pixel coordinate.
	 * @param {number} x - CSS pixel, relative to the renderer's canvas (like `event.clientX - canvas.left`)
	 * @param {number} y - CSS pixel, relative to the renderer's canvas (like `event.clientY - canvas.top`)
	 * @returns {Promise<{ line: import('./MeshLine.js').default, instanceId: number } | null>}
	 */
	async pick( x, y ) {
		if ( this._disposed || this._picking || this._registry.size === 0 ) return null
		this._picking = true

		try {
			this._ensureTargetSize()
			this.renderer.getDrawingBufferSize( _size )
			const dpr = this.renderer.getPixelRatio()
			const px = Math.floor( x * dpr )
			const py = Math.floor( y * dpr )

			if ( px < 0 || py < 0 || px >= _size.width || py >= _size.height ) return null

			this._syncProxies()

			const hasSavedView = !!this.camera.view
			if ( hasSavedView ) Object.assign( this._savedView, this.camera.view )
			const savedAspect = this.camera.aspect
			const savedTarget = this.renderer.getRenderTarget()
			const savedActiveMipLevel = this.renderer.getActiveMipmapLevel?.() ?? 0
			const savedClearAlpha = this.renderer.getClearAlpha()
			this.renderer.getClearColor( _savedClearColor )
			const savedToneMapping = this.renderer.toneMapping
			const savedOutputColorSpace = this.renderer.outputColorSpace
			this.renderer.toneMapping = NoToneMapping
			this.renderer.outputColorSpace = NoColorSpace

			const ts = this._deviceTargetSize
			const offX = px - Math.floor( ts / 2 )
			const offY = py - Math.floor( ts / 2 )
			this.camera.setViewOffset( _size.width, _size.height, offX, offY, ts, ts )

			this.renderer.setRenderTarget( this._target )
			this.renderer.setClearColor( 0x000000, 0 )
			this.renderer.clear( true, true, false )
			this.renderer.render( this._pickScene, this.camera )

			// Restore renderer & camera state BEFORE awaiting the async readback.
			// The main animation loop keeps firing while we await — if the picker target
			// stays bound, the next frame is drawn into our tiny target and the canvas
			// freezes. readRenderTargetPixelsAsync takes the target as an explicit arg,
			// so the readback still reads the right texture after restore.
			this.renderer.setRenderTarget( savedTarget, savedActiveMipLevel )
			this.renderer.setClearColor( _savedClearColor, savedClearAlpha )
			this.renderer.toneMapping = savedToneMapping
			this.renderer.outputColorSpace = savedOutputColorSpace
			this.camera.view = hasSavedView ? Object.assign( this.camera.view ?? {}, this._savedView ) : null
			this.camera.aspect = savedAspect
			this.camera.updateProjectionMatrix()

			const data = await this._readPixelsAsync( ts )
			if ( !data ) return null
			const buffer = data instanceof Uint8Array ? data : new Uint8Array( data )
			const packedStride = ts * 4
			const stride = buffer.length === packedStride * ts ? packedStride : this._bytesPerRow

			const offsets = this._pixelOffsets( ts, stride )
			for ( let i = 0; i < offsets.length; i++ ) {
				const pi = offsets[ i ]
				const r = buffer[ pi ]
				if ( r === 0 || buffer[ pi + 3 ] === 0 ) continue
				const entry = this._registry.get( r )
				if ( !entry ) continue
				return {
					line: entry.line,
					instanceId: entry.instanced ? ( ( buffer[ pi + 1 ] << 8 ) | buffer[ pi + 2 ] ) : -1,
				}
			}
			return null
		} finally {
			this._picking = false
		}
	}

	/**
	 * Snapshot of the currently registered lines, in registration order.
	 * @returns {Array<import('./MeshLine.js').default>}
	 */
	get lines() {
		const out = []
		for ( const entry of this._registry.values() ) out.push( entry.line )
		return out
	}

	_syncProxyMaterial( entry ) {
		// A line that moved to or from a storage buffer, or switched its stored
		// progress/width layout, draws through another graph and its proxy follows.
		const built = entry.line._effectiveOptions?.()
		if ( built ) {
			const positionNode = built.gpuPositionNode ?? null
			const snap = getDirectSnapStorage( positionNode )
			const widthNode = snap?.widthNode ?? null
			const widthInW = !!snap?.widthInW
			const progressInW = !!snap?.progressInW
			const needsWidth = !!built.needsWidth
			const widthFn = built.widthFn ?? null
			if (
				positionNode !== entry.positionNode ||
				widthNode !== entry.widthNode ||
				widthInW !== entry.widthInW ||
				progressInW !== entry.progressInW ||
				needsWidth !== entry.needsWidth ||
				widthFn !== entry.widthFn
			) {
				entry.positionNode = positionNode
				entry.widthNode = widthNode
				entry.widthInW = widthInW
				entry.progressInW = progressInW
				entry.needsWidth = needsWidth
				entry.widthFn = widthFn
				entry.instanced = built.instanceCount > 0
				entry.material.buildLine( { ...built, needsVertexColor: false } )
			}
		}
		const src = entry.line.material
		entry.material.lineWidth.value = src.lineWidth.value * this.hitRadius
		entry.material.dpr.value = src.dpr.value
		entry.material.resolution.value.copy( src.resolution.value )
		if ( src.miterLimit !== undefined ) entry.material.miterLimit = src.miterLimit
		// A join switched after registration changes the proxy's shader path too.
		const join = src.options?.join
		if ( join && entry.join !== join ) {
			entry.join = join
			entry.material.setJoin( join )
		}
	}

	/**
	 * Copy each registered line's transform & instance count onto its proxy so the
	 * picking scene renders in the correct place. Called internally by `pick()`
	 * before the pick render; exposed publicly for debug rendering.
	 */
	_syncProxies() {
		this.scene.updateMatrixWorld()
		for ( const entry of this._registry.values() ) {
			const visible = entry.line.visible
			entry.proxy.visible = visible
			if ( !visible ) continue
			if ( entry.line.count > 0 ) entry.proxy.count = entry.line.count
			entry.proxy.matrixWorld.copy( entry.line.matrixWorld )
			entry.proxy.renderOrder = entry.line.renderOrder
			this._syncProxyMaterial( entry )
		}
	}

	/**
	 * The internal "picking" scene containing the registered lines' ID-colored
	 * proxy meshes. Render it directly to the canvas to visually debug what the
	 * picker sees — each proxy is painted with its unique encoded slot/instance
	 * color. Call `updateDebug()` each frame before rendering to keep transforms
	 * in sync.
	 * @returns {import('three/webgpu').Scene}
	 */
	get debugScene() {
		return this._pickScene
	}

	/**
	 * Sync the debug scene's proxy transforms to the current line positions.
	 * Call this each frame before rendering `debugScene` to the canvas.
	 */
	updateDebug() {
		this._syncProxies()
	}

	/**
	 * Synchronize all registered proxy meshes and asynchronously precompile the
	 * offscreen picking scene's GPU pipelines via `renderer.compileAsync()`.
	 * @returns {Promise<this>}
	 */
	async warmupAsync() {
		if ( this._disposed || this._registry.size === 0 ) return this
		if ( this.renderer?._initialized === false && typeof this.renderer.init === 'function' ) {
			await this.renderer.init()
		}
		this._syncProxies()
		if ( typeof this.renderer?.compileAsync === 'function' && this.camera ) {
			await this.renderer.compileAsync( this._pickScene, this.camera )
		}
		return this
	}

	_pixelOrder( ts ) {
		if ( this._pixelOrderCache?.ts === ts ) return this._pixelOrderCache.order
		const center = Math.floor( ts / 2 )
		const order = []
		for ( let dy = -center; dy <= center; dy++ ) {
			for ( let dx = -center; dx <= center; dx++ ) {
				order.push( [dx, dy, dx * dx + dy * dy] )
			}
		}
		order.sort( ( a, b ) => a[ 2 ] - b[ 2 ] )
		const trimmed = order.map( ( [dx, dy] ) => [dx, dy] )
		this._pixelOrderCache = { ts, order: trimmed }
		return trimmed
	}

	_pixelOffsets( ts, stride ) {
		if ( this._pixelOffsetsCache?.ts === ts && this._pixelOffsetsCache.stride === stride ) {
			return this._pixelOffsetsCache.offsets
		}
		const order = this._pixelOrder( ts )
		const center = Math.floor( ts / 2 )
		const offsets = new Int32Array( order.length )
		for ( let i = 0; i < order.length; i++ ) {
			const [ox, oy] = order[ i ]
			offsets[ i ] = ( center + oy ) * stride + ( center + ox ) * 4
		}
		this._pixelOffsetsCache = { ts, stride, offsets }
		return offsets
	}

	_readPixelsAsync( ts ) {
		const backend = this.renderer?.backend
		const gl = backend?.isWebGLBackend === true ? backend.gl : null
		const texture = this._target.textures?.[ 0 ]
		if ( gl && backend.state && typeof backend.get === 'function' && typeof gl.fenceSync === 'function' && texture ) {
			const texData = backend.get( texture )
			if ( texData?.textureGPU && texData.glFormat === gl.RGBA && texData.glType === gl.UNSIGNED_BYTE ) {
				const byteLength = ts * ts * 4
				let state = this._glReadState
				if ( !state || state.gl !== gl ) {
					if ( state ) {
						state.gl.deleteFramebuffer( state.fb )
						state.gl.deleteBuffer( state.pbo )
					}
					state = {
						gl,
						fb: gl.createFramebuffer(),
						pbo: gl.createBuffer(),
						byteLength: 0,
						buffer: null,
						attachedTextureGPU: null,
					}
					this._glReadState = state
				}
				backend.state.bindFramebuffer( gl.READ_FRAMEBUFFER, state.fb )
				if ( state.attachedTextureGPU !== texData.textureGPU ) {
					gl.framebufferTexture2D( gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texData.textureGPU, 0 )
					state.attachedTextureGPU = texData.textureGPU
				}
				backend.state.pixelStorei( gl.PACK_ALIGNMENT, 1 )
				gl.bindBuffer( gl.PIXEL_PACK_BUFFER, state.pbo )
				if ( state.byteLength !== byteLength ) {
					gl.bufferData( gl.PIXEL_PACK_BUFFER, byteLength, gl.STREAM_READ )
					state.byteLength = byteLength
					state.buffer = new Uint8Array( byteLength )
				}
				gl.readPixels( 0, 0, ts, ts, gl.RGBA, gl.UNSIGNED_BYTE, 0 )
				gl.bindBuffer( gl.PIXEL_PACK_BUFFER, null )
				backend.state.bindFramebuffer( gl.READ_FRAMEBUFFER, null )

				const sync = gl.fenceSync( gl.SYNC_GPU_COMMANDS_COMPLETE, 0 )
				gl.flush()
				return new Promise( ( resolve, reject ) => {
					const poll = () => {
						if ( this._disposed ) {
							gl.deleteSync( sync )
							resolve( null )
							return
						}
						const res = gl.clientWaitSync( sync, 0, 0 )
						if ( res === gl.TIMEOUT_EXPIRED ) {
							setTimeout( poll, 1 )
							return
						}
						gl.deleteSync( sync )
						if ( res === gl.WAIT_FAILED ) {
							reject( new Error( 'MeshLinePicker: WebGL2 fence wait failed' ) )
							return
						}
						gl.bindBuffer( gl.PIXEL_PACK_BUFFER, state.pbo )
						gl.getBufferSubData( gl.PIXEL_PACK_BUFFER, 0, state.buffer )
						gl.bindBuffer( gl.PIXEL_PACK_BUFFER, null )
						resolve( state.buffer )
					}
					setTimeout( poll, 0 )
				} )
			}
		}
		return this.renderer.readRenderTargetPixelsAsync( this._target, 0, 0, ts, ts, 0 )
	}

	/**
	 * Dispose the render target, picking materials, and registry.
	 */
	dispose() {
		if ( this._disposed ) return
		for ( const entry of this._registry.values() ) {
			this._pickScene.remove( entry.proxy )
			entry.material.dispose()
		}
		this._registry.clear()
		this._lineToSlot.clear()
		if ( this._glReadState ) {
			this._glReadState.gl.deleteFramebuffer( this._glReadState.fb )
			this._glReadState.gl.deleteBuffer( this._glReadState.pbo )
			this._glReadState = null
		}
		this._target.dispose()
		this._disposed = true
	}

}
