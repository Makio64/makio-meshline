import { ShadowNode } from 'three/webgpu'

/**
 * Three.js `_getShadowNodes()` builds a per-material shadow fragment shader (`colorNode.a`)
 * whenever `material.colorNode` is defined, even on opaque non-cutout materials where alpha is
 * ignored (`!transparent && !( alphaTest > 0 ) && !shadowMap.transmitted`). Temporarily clearing
 * `material.colorNode` during `renderShadow()` lets all opaque shadow casters share one minimal
 * depth-only shadow fragment pipeline without bumping `material.version` or changing beauty shading.
 */
export class OpaqueShadowNode extends ShadowNode {
	renderShadow( frame ) {
		const { renderer, scene } = frame
		if ( renderer.shadowMap.transmitted === true ) {
			super.renderShadow( frame )
			return
		}
		const saved = []
		const cache = renderer._cacheShadowNodes
		scene.traverseVisible( object => {
			if ( !object.castShadow || !object.material ) return
			const materials = Array.isArray( object.material ) ? object.material : [object.material]
			for ( let i = 0; i < materials.length; i++ ) {
				const mat = materials[i]
				if ( !mat || !mat.colorNode?.isNode ) continue
				if ( mat.transparent || mat.alphaTest > 0 || mat.transmission > 0 ) continue
				if ( mat.transmissionNode?.isNode || mat.backdropNode?.isNode ) continue
				if ( mat.castShadowNode?.isNode || mat.maskNode?.isNode || mat.maskShadowNode?.isNode ) continue
				if ( cache?.get( mat )?.version === mat.version ) continue
				saved.push( mat, mat.colorNode )
				mat.colorNode = null
			}
		} )
		try {
			super.renderShadow( frame )
		} finally {
			for ( let i = 0; i < saved.length; i += 2 ) {
				saved[i].colorNode = saved[i + 1]
			}
		}
	}
}

export function useOpaqueShadowPass( light ) {
	if ( light?.shadow ) {
		light.shadow.shadowNode = new OpaqueShadowNode( light )
	}
	return light
}
