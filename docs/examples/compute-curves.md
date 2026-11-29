---
description: "Simulate 36,000 strands of fur on the GPU with MeshLineCompute: rest curves from homes(), pinned roots, a custom force hook, and per-strand shading."
outline: false
pageClass: example-page
---

# Groom

This demo uses `MeshLineCompute` as a fur engine. A mascot wears 36,000 strands of ten points each. Compute shaders move every point each frame, and MeshLine draws the strands as tapered ribbons, shaded per point.

<iframe loading="lazy" title="Makio MeshLine Groom demo" src="https://meshline-demo.makio.io/examples/compute-curves?noUI" width="100%" height="600" style="border: 1px solid #ddd; border-radius: 8px;"></iframe>

[Open the full Groom demo](https://meshline-demo.makio.io/examples/compute-curves) · [Source](https://github.com/Makio64/makio-meshline/blob/main/demo/src/demos/meshlineCompute.js)

Stroke the fur to style it: the strands lean the way the pointer slid over them and stay there. Pick another hairstyle and they spring to it. Click the mascot, or press Space, to shake everything back; after a lot of stroking it does so by itself. Click the floor and it trots over on four tiny legs, or rolls there when the way is long. The arrow keys and WASD run it like a platformer hero, relative to the camera: it sets off at once, leans into turns, skids when sent back the way it came, and R rolls it on. The camera swings round behind it as it runs. Its eyes follow the pointer, look up at the hand stroking it, and come back to you when the pointer rests. Stroked, it smiles with furry lids under its eyes; it blinks with them, and squeezes them shut in a shake. Six coats (shiba, black and tan, panda, tuxedo, calico, fox), three pairs of ears and five noses change who it is.

## Minimal Pattern

```javascript
import { MeshLineCompute } from 'makio-meshline'
import { vec3 } from 'three/tsl'

const STRANDS = 2000
const POINTS = 8
const homes = new Float32Array( STRANDS * POINTS * 3 ) // the rest pose: x, y, z per point, strand after strand
// ... fill homes ...

const fur = new MeshLineCompute( { pointsPerCurve: POINTS, bounds: 4, lineWidth: 0.03 } )
	.homes( homes ) // also sets the strand count
	.pinRoots() // the first point of each strand stays on its home
	.forceFn( ( force, position, velocity, home, progress ) =>
		home.sub( position ).mul( 40 ).add( vec3( progress.mul( 6 ), 0, 0 ) ) ) // a spring, and wind on the tips

scene.add( fur )

function frame( deltaSeconds ) {
	fur.step( renderer, deltaSeconds )
	renderer.render( scene, camera )
}
```

`renderer` must be a `WebGPURenderer` backed by native WebGPU. Without `renderer.compute()`, `step()` warns once, returns `false`, and does not advance the simulation.

## How the Demo Uses It

- **Rest pose.** The roots are planted once over the body, ears and tail. Each hairstyle (fluffy, sleek, curly, a mohawk, spikes all over) is one array of rest curves grown from those roots and passed to `homes()`. Changing style calls `homes()` again with the new array: nothing is rebuilt, and the strands spring from one pose to the next. Other ears move the roots too, and the same call replants every strand.
- **Force.** One `forceFn` holds the whole behaviour: a spring to the rest pose that is stiff at the root and loose at the tip, a breeze in gusts, the comb dragging the strands it touches, the drag of the air on every patch of skin as the body turns, hops, trots or rolls, and a push that keeps strands out of the body.
- **Floor.** A `collideFn` lays every hair that would go through the floor on it instead, from the floor's height seen in the body's space, updated each frame: punk spikes bend on the ground when the mascot rolls over them. The floor is glazed in the coat's colour and mirrors the mascot, crisp where it sits and softer above.
- **Lids.** About 1% of the strands grow on the eyes themselves, listed last. Their `widthFn` reads where each root sits on its eye and keeps the strand at zero width until a lid has closed over that spot (a smile, a blink, a squeeze), with the same curves the eye's own shader paints the lids with.
- **Coat.** The markings are not a texture: each strand carries the colour of the coat at its root, in a storage buffer that `colorFn` reads. A new coat rewrites that buffer.
- **Comb memory.** A second, small compute pass over the strands stores how the comb left each one. The force reads it and bends the rest pose that way, which is why a stroke stays.
- **Shading.** `colorFn` reads each strand's points from `positionBuffer` to get its direction, and lights it from the body's normal under the root: two soft tones, dark roots, pale tips, and a sheen that depends on the direction of the hair, so a stroke of the comb shows. `widthFn` tapers each strand to a point, and hides the fur of an open lid.

## Why Compute

`setPositions()` is still the best path for small CPU-owned trails. `MeshLineCompute` is for cases where point state can stay on the GPU across frames: here 360,000 points move every frame while JavaScript only updates a dozen uniforms.
