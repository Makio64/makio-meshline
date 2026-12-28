/**
 * The willow's shade: the tree drawn once more as the sun sees it, which tells how far the
 * sun's light gets along each of its rays. The mist reads it to find the beams of light
 * (see willowPipeline.js), the grass and the lake to find where the tree's shadow falls.
 */
import { dot, float, Fn, log2, max, mx_noise_float, orthographicDepthToViewZ, pass, rtt, screenSize, screenUV, smoothstep, step, texture, time, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { LinearMipmapLinearFilter, OrthographicCamera, Vector2, Vector3 } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { isMobile } from '@/makio/utils/detect'
import { SUN } from '@/utils/willowScenery'
import { MOUND } from '@/utils/willowTree'

// What the sun's view draws: the tree, and nothing else.
const SHADE_LAYER = 7
// The sun looks at the middle of the tree from this far, and sees this much around it:
// half the height, and at least this half-width.
const SHADE_CENTRE = new Vector3( 0, MOUND + 4.9, 0 )
export const SUN_STANDOFF = 20
const SHADE_HEIGHT = 6.9
const SHADE_WIDTH = 8.6
/** The shade is looked for from this far in front of the tree to this far behind it. */
export const SHADE_FRONT = 9
export const SHADE_BACK = 34
// A shadow takes this long, in world units, to settle in behind what casts it, and its edges
// blur as it gets farther behind the tree: the sun is a disc, not a point.
const SHADE_SOFT = 0.7
const SHADE_BLUR = 0.45
// The tree is drawn leaf by leaf, but not gap by gap: the small openings a real crown is full
// of are added to its shade. They are this wide, in world units, taller than wide as the
// withes hang, and drift as the foliage sways.
const GAP_WIDTHS = [0.6, 0.27]
const GAP_TALL = 1.3
const GAP_DRIFT = 0.12

/** Marks `object` as part of the tree: what stands between the sun and everything else. */
export const castsShade = object => {
	object.layers.enable( SHADE_LAYER )
	return object
}

/**
 * Returns the shade and how to read it. A `spot` is a point as the sun sees it: across, up,
 * and how far down its light. `map` is the picture of the shade to read: `cast`, which
 * keeps the shade up to date when it is read, or `drawn`, the picture as it stands,
 * which is what the scene's own materials read while the scene is being drawn.
 */
export function createShade() {
	const { camera } = stage3d
	const sun = new OrthographicCamera( -SHADE_WIDTH, SHADE_WIDTH, SHADE_HEIGHT, -SHADE_HEIGHT, 1, SUN_STANDOFF + SHADE_BACK + 1 )
	sun.position.copy( SUN ).multiplyScalar( SUN_STANDOFF ).add( SHADE_CENTRE )
	sun.lookAt( SHADE_CENTRE )
	sun.updateMatrixWorld()
	sun.layers.set( SHADE_LAYER )
	// The two directions square to the sun's light.
	const across = new Vector3().setFromMatrixColumn( sun.matrixWorld, 0 )
	const upward = new Vector3().setFromMatrixColumn( sun.matrixWorld, 1 )

	// How much the sun sees on each side of the tree. Lines keep their width only in a view
	// as wide for its height as the canvas, so the sun's view takes the canvas's shape.
	const spread = uniform( new Vector2( SHADE_WIDTH, SHADE_HEIGHT ) ).onRenderUpdate( ( frame, self ) => {
		const halfWidth = Math.max( SHADE_WIDTH, SHADE_HEIGHT * camera.aspect )
		if ( sun.right !== halfWidth ) {
			sun.left = -halfWidth
			sun.right = halfWidth
			sun.top = halfWidth / camera.aspect
			sun.bottom = -sun.top
			sun.updateProjectionMatrix()
		}
		self.value.set( sun.right, sun.top )
	} )

	// Only the depth of the sun's view is read: how far the light gets before a leaf.
	// The sun's view has little to resolve but leaves: it is drawn at this share of the resolution.
	const shadeScale = isMobile ? ( stage3d.isWebGPU ? 0.22 : 0.16 ) : 0.35
	const view = pass( stage3d.scene, sun, { samples: 0 } )
	view.name = 'Willow shade'
	view.setResolutionScale( shadeScale )
	const depth = view.getTextureNode( 'depth' )

	// The sun's view, softened into something a shader can read: around each of the sun's rays,
	// how much of its light the tree stops, and how far along the ray it does. Coarser copies
	// are kept too, for the blur of a shadow far from what casts it.
	const softened = Fn( () => {
		const texel = vec2( 1 ).div( screenSize )
		// Where this ray of the sun passes, across and up from the middle of the tree.
		const at = vec2( screenUV.x.sub( 0.5 ), screenUV.y.oneMinus().sub( 0.5 ) ).mul( 2 ).mul( spread ).toVar()
		const drift = time.mul( GAP_DRIFT )
		const grain = at.div( vec2( 1, GAP_TALL ) )
		const gaps = mx_noise_float( vec3( grain.div( GAP_WIDTHS[0] ), drift ) ).mul( 0.65 ).add( mx_noise_float( vec3( grain.div( GAP_WIDTHS[1] ).add( 7.3 ), drift.mul( 1.7 ) ) ).mul( 0.5 ) )
		// No light comes through the trunk.
		const kept = smoothstep( 0.05, 0.3, gaps ).mul( smoothstep( 0.5, 1.1, at.x.abs() ) ).oneMinus().toVar()
		let stopped = float( 0 )
		let where = float( 0 )
		for ( const corner of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] ) {
			const reach = orthographicDepthToViewZ( depth.sample( screenUV.add( texel.mul( vec2( ...corner ) ) ) ).r, float( sun.near ), float( sun.far ) ).negate().div( sun.far )
			const hit = step( reach, 0.99 )
			stopped = stopped.add( hit )
			where = where.add( hit.mul( reach ) )
		}
		return vec4( stopped.mul( kept ).div( 5 ), where.mul( kept ).div( 5 ), 0, 1 )
	} )()
	const castOptions = isMobile
		? { resolutionScale: shadeScale, depthBuffer: false, generateMipmaps: false }
		: { resolutionScale: shadeScale, depthBuffer: false, generateMipmaps: true, minFilter: LinearMipmapLinearFilter }
	const cast = rtt( softened, null, null, castOptions )
	// The wind is slow: the sun looks at the tree every other frame.
	const redraw = cast.updateBefore.bind( cast )
	let evenFrame = false
	cast.updateBefore = frame => {
		evenFrame = !evenFrame
		if ( evenFrame ) redraw( frame )
	}
	const crown = isMobile ? rtt( Fn( () => {
		const texel = vec2( 1 ).div( screenSize )
		let sum = float( 0 )
		for ( const corner of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] ) {
			sum = sum.add( cast.sample( screenUV.add( texel.mul( vec2( ...corner ) ) ) ).r )
		}
		return vec4( vec3( sum.div( 5 ) ), 1 )
	} )(), null, null, { resolutionScale: shadeScale * 0.125, depthBuffer: false, generateMipmaps: false } ) : null
	const drawn = texture( cast.renderTarget.texture )

	/** Where the sun's view shows a spot, as the place to read in a picture of the shade. */
	const seenAt = spot => vec2( spot.x.div( spread.x ).mul( 0.5 ).add( 0.5 ), spot.y.div( spread.y ).mul( -0.5 ).add( 0.5 ) )
	/** How much of the sun's light the tree keeps from a spot, 0 to 1. */
	const shadedAt = ( map, spot ) => {
		const sampled = map.sample( seenAt( spot ) )
		const tree = ( isMobile
			? sampled
			: sampled.level( log2( max( spot.z.sub( SUN_STANDOFF ), 0 ).mul( SHADE_BLUR ).add( 1 ) ) )
		).toVar()
		const blocked = tree.g.div( max( tree.r, 0.001 ) ).mul( sun.far )
		return tree.r.mul( smoothstep( 0, SHADE_SOFT, spot.z.sub( blocked ) ) )
	}
	/** How much of the sun's light reaches a point of the scene, 0 to 1. */
	const litAt = point => {
		const offset = point.sub( vec3( sun.position ) ).toVar()
		return shadedAt( drawn, vec3( dot( offset, vec3( across ) ), dot( offset, vec3( upward ) ), dot( offset, vec3( SUN ) ).negate() ) ).oneMinus()
	}

	return stage3d.own( {
		place: sun.position,
		across,
		upward,
		spread,
		cast,
		crown,
		seenAt,
		shadedAt,
		litAt,
		dispose() {
			crown?.dispose()
			cast.dispose()
			view.dispose()
		},
	} )
}
