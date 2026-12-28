---
description: "Morph one instanced MeshLine layout between sampled sculpture positions using TSL attributes and a single interpolation uniform."
outline: false
pageClass: example-page
---

# Venus & David

This example morphs one instanced line layout between two sampled sculptures. The minimal pattern is just two position sets and one uniform.

<iframe loading="lazy" title="Makio MeshLine Venus and David demo" src="https://meshline-demo.makio.io/examples/venus-and-david?noUI" width="100%" height="600" style="border: 1px solid #ddd; border-radius: 8px;"></iframe>

[Open the full Venus and David demo](https://meshline-demo.makio.io/examples/venus-and-david)

## Minimal Pattern

```javascript
import { MeshLine, circlePositions } from 'makio-meshline'
import { attribute, Fn, mix, uniform } from 'three/tsl'

const morph = uniform( 0 )
const ringCount = 800

const line = new MeshLine()
	.lines( circlePositions( 24, 0.03 ), true )
	.instances( ringCount )
	.lineWidth( 0.01 )
	.color( 0xffffff )
	.positionFn( Fn( ( [position] ) => {
		const fromPosition = attribute( 'fromPosition', 'vec3' )
		const toPosition = attribute( 'toPosition', 'vec3' )
		return mix( fromPosition, toPosition, morph ).add( position )
	} ) )
	.build()

line.addInstanceAttributes( {
	fromPosition: 3,
	toPosition: 3
} )

for ( let i = 0; i < ringCount; i++ ) {
	line.setInstanceValue( 'fromPosition', i, venusSamples[i] )
	line.setInstanceValue( 'toPosition', i, davidSamples[i] )
}

scene.add( line )

morph.value = 0.5
```

In the live demo every line is an outline of the statue, cut from its mesh by a horizontal plane. The points sit in two `DataTexture`s read by `gpuPositionNode()`, each with the normal of the marble under it, so `widthFn()` and `colorFn()` can light the line: it swells and brightens where the lamp hits. The morph itself is still one `mix()` between two position sets.
