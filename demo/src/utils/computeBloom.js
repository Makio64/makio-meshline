/**
 * three's bloom (`three/addons/tsl/display/BloomNode.js`, r187) in one compute pass: the same bright
 * pass, the same five Gaussian levels with the same kernels and the same composite, as five dispatches
 * where three renders twelve passes. A level blurs a tile in workgroup memory, horizontally then
 * vertically, so it costs one dispatch and one texture instead of two passes and two targets; the
 * first level runs the bright pass on the texels its taps reach, so the bright picture is never stored;
 * and the levels are composited by whatever draws the node, as three's composite pass would. WebGPU
 * only (compute, storage textures, workgroup memory): `createBloomPipeline` keeps three's node on
 * WebGL2. None of it is MeshLine API.
 */
import { clamp, float, Fn, globalId, If, int, localId, luminance, mix, passTexture, smoothstep, texture, textureStore, uint, uniform, uvec2, vec2, vec3, vec4, workgroupArray, workgroupBarrier, workgroupId } from 'three/tsl'
import { HalfFloatType, LinearFilter, Node, NodeUpdateType, StorageTexture, Vector2, Vector3 } from 'three/webgpu'

// three's kernel radius per level, and what each level adds before `radius` evens them out.
const RADII = [6, 10, 14, 18, 22]
const FACTORS = [1, 0.8, 0.6, 0.4, 0.2]
// A workgroup of 8 by 32 threads blurs a tile of 8 columns by 32 rows, a texel a thread: its rows, and
// `radius` more above and below, fill workgroup memory.
const TILE_X = 8
const TILE_Y = 32

const _size = new Vector2()

/**
 * three's coefficients: a Gaussian of sigma `radius / 3` at whole texels (`coefficients`), each pair
 * of neighbours merged into one linearly filtered tap at their weighted middle (`offsets`, `weights`).
 */
export function bloomKernel( radius ) {
	const sigma = radius / 3
	const coefficients = Array.from( { length: radius }, ( _, i ) => 0.39894 * Math.exp( -0.5 * i * i / ( sigma * sigma ) ) / sigma )
	const offsets = []
	const weights = []
	for ( let i = 1; i < radius; i += 2 ) {
		const a = coefficients[i]
		const b = i + 1 < radius ? coefficients[i + 1] : 0
		offsets.push( ( i * a + ( i + 1 ) * b ) / ( a + b ) )
		weights.push( a + b )
	}
	return { center: coefficients[0], offsets, weights, coefficients }
}

function storageTarget( name ) {
	const target = new StorageTexture( 1, 1 )
	target.type = HalfFloatType
	target.minFilter = LinearFilter
	target.magFilter = LinearFilter
	target.generateMipmaps = false
	target.name = name
	return target
}

// three's horizontal taps on a level's texture at `at`: the centre and each merged pair.
const mergedTaps = source => ( { kernel: { center, offsets, weights }, at, texel } ) => {
	const tap = uv => source.sample( uv ).level( 0 ).rgb
	const sum = tap( at ).mul( center ).toVar()
	offsets.forEach( ( offset, k ) => {
		const step = vec2( texel.x.mul( offset ), 0 )
		sum.addAssign( tap( at.add( step ) ).add( tap( at.sub( step ) ) ).mul( weights[k] ) )
	} )
	return sum
}

// The value `position` rows from row `base`: linear between the two rows around it, as three's
// vertical pass samples between texels.
function between( read, base, position ) {
	const lower = Math.floor( position )
	const t = position - lower
	return t === 0 ? read( base.add( lower ) ) : mix( read( base.add( lower ) ), read( base.add( lower + 1 ) ), t )
}

/**
 * Drop-in for three's `BloomNode`: `new ComputeBloomNode( inputNode, strength, radius, threshold )`,
 * with the same `strength`, `radius`, `threshold`, `smoothWidth` uniforms, `bloomTintColors`,
 * `setResolutionScale()` and `getTextureNode()`. `inputNode` is a texture node, such as a pass's
 * output. Unlike three's, its bright pass is fixed (there is no `highPassFn`), and it composites where
 * it is drawn, sampling the levels at the drawing's `uv()` as three's node samples its output there:
 * `getTextureNode()` adds a composite dispatch, for a texture to pass on.
 */
export class ComputeBloomNode extends Node {
	static get type() {
		return 'ComputeBloomNode'
	}

	constructor( inputNode, strength = 1, radius = 0, threshold = 0 ) {
		super( 'vec4' )
		this.inputNode = inputNode
		this.strength = uniform( strength )
		this.radius = uniform( radius )
		this.threshold = uniform( threshold )
		this.smoothWidth = uniform( 0.01 )
		this.bloomTintColors = FACTORS.map( () => new Vector3( 1, 1, 1 ) )
		this._resolutionScale = 0.5
		this._levels = RADII.map( ( radius, i ) => ( { radius, kernel: bloomKernel( radius ), output: storageTarget( `ComputeBloom.level${i}` ), size: uniform( new Vector2( 1, 1 ) ), dispatch: null } ) )
		this._tints = this.bloomTintColors.map( color => uniform( color ) )
		this._output = null
		this._composite = null
		this._textureOutput = null
		this.updateBeforeType = NodeUpdateType.FRAME
	}

	/** The bloom as a texture: adds the composite dispatch three's node runs as a pass. */
	getTextureNode() {
		if ( !this._textureOutput ) {
			this._output = storageTarget( 'ComputeBloom.composite' )
			this._composite = this._compositeKernel()
			this._textureOutput = passTexture( this, this._output )
		}
		return this._textureOutput
	}

	setResolutionScale( resolutionScale ) {
		this._resolutionScale = resolutionScale
		return this
	}

	getResolutionScale() {
		return this._resolutionScale
	}

	/** Sizes the levels as three does: the first at the resolution scale, each next one half the last. */
	setSize( width, height ) {
		let w = Math.floor( width * this._resolutionScale )
		let h = Math.floor( height * this._resolutionScale )
		for ( const level of this._levels ) {
			const levelWidth = Math.max( 1, w )
			const levelHeight = Math.max( 1, h )
			level.output.setSize( levelWidth, levelHeight )
			level.size.value.set( levelWidth, levelHeight )
			if ( level.dispatch ) level.dispatch.dispatchSize = [Math.ceil( levelWidth / TILE_X ), Math.ceil( levelHeight / TILE_Y ), 1]
			w = Math.floor( w / 2 )
			h = Math.floor( h / 2 )
		}
		if ( this._composite ) {
			const { value } = this._levels[0].size
			this._output.setSize( value.x, value.y )
			this._composite.dispatchSize = [Math.ceil( value.x / 8 ), Math.ceil( value.y / 8 ), 1]
		}
	}

	updateBefore( frame ) {
		const { renderer } = frame
		renderer.getDrawingBufferSize( _size )
		this.setSize( _size.width, _size.height )
		const dispatches = this._levels.map( level => level.dispatch )
		if ( this._composite ) dispatches.push( this._composite )
		renderer.compute( dispatches )
	}

	setup() {
		if ( !this._levels[0].dispatch ) {
			let horizontal = this._brightRow()
			for ( const level of this._levels ) {
				level.dispatch = this._levelKernel( level, horizontal )
				horizontal = mergedTaps( texture( level.output ) )
			}
		}
		return this._compositeOf( level => texture( level.output ) )
	}

	dispose() {
		super.dispose()
		for ( const level of this._levels ) {
			level.output.dispose()
			level.dispatch?.dispose()
		}
		this._output?.dispose()
		this._composite?.dispose()
	}

	// three's composite: each level weighed by `radius`, tinted, summed and scaled by `strength`.
	_compositeOf( sample ) {
		let sum = vec4( 0 )
		this._levels.forEach( ( level, i ) => {
			const weight = mix( float( FACTORS[i] ), float( 1.2 - FACTORS[i] ), this.radius )
			sum = sum.add( weight.mul( vec4( this._tints[i], 1 ) ).mul( sample( level ) ) )
		} )
		return sum.mul( this.strength )
	}

	// The first level's horizontal pass straight from the picture: three's luminosity high pass on each
	// texel its merged taps reach, at the level's texel centres, weighed by the coefficients they merge.
	_brightRow() {
		const bright = uv => {
			const color = this.inputNode.sample( uv ).level( 0 ).rgb.toConst()
			return color.mul( smoothstep( this.threshold, this.threshold.add( this.smoothWidth ), luminance( color ) ) )
		}
		return ( { kernel: { coefficients }, at, texel, column, lastColumn } ) => {
			const sum = vec3( 0 ).toVar()
			for ( let j = 1 - coefficients.length; j < coefficients.length; j++ ) {
				const x = float( clamp( column.add( j ), int( 0 ), lastColumn ) ).add( 0.5 ).mul( texel.x )
				sum.addAssign( bright( vec2( x, at.y ) ).mul( coefficients[Math.abs( j )] ) )
			}
			return sum
		}
	}

	// A level: `horizontal` filters each row of the tile, and `radius` rows more above and below, at
	// this level's texel centres into workgroup memory; the vertical pass reads them there.
	_levelKernel( level, horizontal ) {
		const { radius, kernel, size, output } = level
		const { center, offsets, weights } = kernel
		const rows = TILE_Y + 2 * radius
		const shared = workgroupArray( 'vec4', TILE_X * rows )

		return Fn( () => {
			const lx = int( localId.x ).toConst()
			const ly = int( localId.y ).toConst()
			const texel = vec2( 1 ).div( size ).toConst()
			const column = int( workgroupId.x ).mul( TILE_X ).add( lx ).toConst()
			const top = int( workgroupId.y ).mul( TILE_Y ).sub( radius ).toConst()
			const lastColumn = int( size.x ).sub( 1 ).toConst()
			const lastRow = int( size.y ).sub( 1 ).toConst()
			const x = float( column ).add( 0.5 ).mul( texel.x ).toConst()
			const read = row => shared.element( row.mul( TILE_X ).add( lx ) )

			for ( let pass = 0; pass * TILE_Y < rows; pass++ ) {
				const row = ly.add( pass * TILE_Y ).toConst()
				const fill = () => {
					const at = vec2( x, float( clamp( top.add( row ), int( 0 ), lastRow ) ).add( 0.5 ).mul( texel.y ) ).toConst()
					read( row ).assign( vec4( horizontal( { kernel, at, texel, column, lastColumn } ), 1 ) )
				}
				if ( ( pass + 1 ) * TILE_Y <= rows ) fill()
				else If( row.lessThan( rows ), () => {
					fill()
				} )
			}
			workgroupBarrier()

			const base = ly.add( radius ).toConst()
			const sum = read( base ).rgb.mul( center ).toVar()
			offsets.forEach( ( offset, k ) => {
				sum.addAssign( between( read, base, offset ).rgb.add( between( read, base, -offset ).rgb ).mul( weights[k] ) )
			} )
			const y = top.add( base ).toConst()
			If( column.lessThan( int( size.x ) ).and( y.lessThan( int( size.y ) ) ), () => {
				textureStore( output, uvec2( uint( column ), uint( y ) ), vec4( sum, 1 ) )
			} )
		} )().computeKernel( [TILE_X, TILE_Y, 1] )
	}

	// The composite into a texture, for `getTextureNode()`.
	_compositeKernel() {
		const { size } = this._levels[0]
		return Fn( () => {
			If( globalId.x.lessThan( uint( size.x ) ).and( globalId.y.lessThan( uint( size.y ) ) ), () => {
				const at = vec2( globalId.xy ).add( 0.5 ).div( size ).toConst()
				textureStore( this._output, globalId.xy, this._compositeOf( level => texture( level.output ).sample( at ).level( 0 ) ) )
			} )
		} )().computeKernel( [8, 8, 1] )
	}
}
