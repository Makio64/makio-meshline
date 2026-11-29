---
description: "Reference MeshLineCompute, the experimental WebGPU storage-buffer curve engine: autonomous ribbons, and fur or grass that springs back to its rest curves."
---

# MeshLineCompute

`MeshLineCompute` is an experimental WebGPU-only curve engine. It keeps curve point state in storage buffers, updates that state with TSL motion and arc-length compute passes, and renders the result through the same MeshLine ribbon material used by `MeshLine`.

Use it when the curve itself is alive: autonomous trails, flow-field ribbons, mouse-driven energy lines, audio-reactive curves, fur and grass rooted on a surface, or other effects where uploading CPU point arrays every frame would become the bottleneck.

```js
import { MeshLineCompute } from 'makio-meshline'

const curves = new MeshLineCompute( {
	curveCount: 180,
	pointsPerCurve: 42,
	lineWidth: 0.14,
	color: 0x47f7ff,
	gradientColor: 0xff4bd8,
	transparent: true,
	opacity: 0.82,
} ).build()

scene.add( curves )

function animate( delta ) {
	curves.step( renderer, delta )
	renderer.render( scene, camera )
}
```

## WebGPU Only

`MeshLineCompute` requires `WebGPURenderer.compute()`. If `step()` receives a renderer without compute support, it emits one warning and skips the dispatch. The standard `MeshLine` class remains the WebGPU/WebGL2-compatible default.

## How It Works

- A compact storage-buffer point field stores every curve point.
- A velocity buffer, base-position buffer, and seed buffer drive the simulation.
- `step( renderer, delta )` dispatches two passes on the GPU: a per-point motion pass, then a per-curve pass that walks each curve head to tail, restores its home spacing (follow-the-leader, with the correction folded back into velocity), and accumulates arc length.
- Rendering uses an instanced MeshLine template. Its `gpuPositionNode` samples the storage-buffer point field by `instanceIndex` and `progress`.
- The existing MeshLine material still handles thickness, miter joins, gradients, textures, opacity, shadows, and TSL hooks.
- `arcLengthNode( progress )` samples cumulative distance along the current animated curve, which lets fragment hooks place dashes, bands, or pulses by real curve distance.

This first implementation intentionally avoids a custom material fork. The storage-buffer sampling lives behind `gpuPositionNode`, which keeps the v2 compute path additive.

## Constructor Options

`MeshLineCompute` accepts most visual `MeshLine` options plus compute-specific controls:

| Option | Default | Purpose |
| --- | ---: | --- |
| `curveCount` | `128` | Number of autonomous curve instances |
| `pointsPerCurve` | `32` | Simulated points per curve |
| `curveLength` | `4` | Initial home-curve length |
| `bounds` | `12` | Simulation clamp around the origin |
| `damping` | `0.94` | Velocity damping each compute step |
| `curlStrength` | `4` | Flow-field force amount |
| `flowSpeed` | `1` | Time scale for the field |
| `homeStrength` | `1.4` | Spring force back to the generated home curve |
| `mouseStrength` | `8` | Mouse attractor strength |
| `mouseRadius` | `5` | Mouse attractor radius |
| `mouse` / `mouseTarget` | `null` | Initial `Vector3` or `[x, y, z]` attractor position |
| `audioLevel` | `0` | Scalar flow-force boost intended for audio input |
| `depthStrength` | `0` | Placeholder vertical bias; it does not sample scene depth yet |
| `textureStrength` | `0` | Placeholder seeded force variation; it does not sample a texture yet |
| `mode` | `'autonomous'` | `'autonomous'`, `'follow'`, `'field'`, or a numeric blend from `0` to `2` |
| `stiffness` | `1` | Neighbour-spacing constraint: `1` keeps each curve an inextensible streamer led by its head, `0` lets points drift independently |
| `homes` | `null` | Rest curves in place of the generated crown: x, y, z for the `pointsPerCurve` points of every curve, in one flat array. Sets the curve count |
| `pinRoots` | `false` | Keeps the first point of every curve on its home |
| `forceFn` | `null` | TSL hook over the force on every point: `( force, position, velocity, home, progress, seed ) => vec3` |
| `collideFn` | `null` | TSL hook over where every point may be: `( position, home, progress ) => vec3`, its position moved out of a floor or a body |

## Runtime API

```js
curves
	.mode( 'follow' )
	.stiffness( 0.9 )
	.mouseStrength( 14 )
	.mouseRadius( 7 )
	.curlStrength( 5 )
	.damping( 0.95 )

curves.mouse( { x: 0, y: 0, z: 0 } )
curves.step( renderer, deltaSeconds )
curves.clearMouse()
```

Most simulation setters update uniforms live. Changing `curveCount`, `pointsPerCurve`, `curveLength`, or `bounds` marks the object for rebuild and reseeds its storage on the next `build()` or `step()`. Call `reset()` to restore the current generated home curves without changing their dimensions.

After storage has been created, the `positionBuffer`, `velocityBuffer`, `baseBuffer`, `seedBuffer`, and `distanceBuffer` getters expose the owned `StorageBufferAttribute` instances for advanced integrations. `MeshLineCompute` owns their lifecycle; reacquire them after changing the curve or point count.

## Your Own Curves and Forces

By default `MeshLineCompute` generates a crown of curves and moves them with its built-in forces. For curves that grow from a surface (fur, grass, tentacles), give it the rest pose and the force yourself:

```js
import { MeshLineCompute } from 'makio-meshline'
import { vec3 } from 'three/tsl'

const STRANDS = 2000
const POINTS = 8
const homes = new Float32Array( STRANDS * POINTS * 3 ) // x, y, z per point, strand after strand
// ... fill homes with the rest pose of every strand ...

const grass = new MeshLineCompute( { pointsPerCurve: POINTS, bounds: 4, lineWidth: 0.03 } )
	.homes( homes )
	.pinRoots()
	.forceFn( ( force, position, velocity, home, progress ) =>
		home.sub( position ).mul( 40 ).add( vec3( progress.mul( 6 ), 0, 0 ) ) )
	.collideFn( position => vec3( position.x, position.y.max( 0 ), position.z ) )
```

- `homes( positions )` takes one flat array with the `pointsPerCurve` points of every curve, so set `pointsPerCurve` first. The curve count follows the array. Each curve springs back to its home and keeps the spacing of its home's points. Keep the homes inside `bounds`, the box the points are clamped to. Called again with as many values, `homes()` only moves the rest pose: the curves spring to it from where they are, with no rebuild. `reset()` snaps them there, and `homes( null )` restores the crown.
- `pinRoots()` puts the first point of every curve back on its home after each step. It is a uniform: toggling it compiles nothing.
- `forceFn( fn )` runs in the compute pass, once per point per step. `force` is the built-in sum (home spring, flow, mouse): return it changed, or a force of your own. `home` is the point's rest position, `progress` runs from 0 at the root to 1 at the tip, and `seed` holds four numbers in 0..1: two per curve, one per point, and the curve's rank. `instanceIndex` is the point's index there, so the curve's is `instanceIndex / pointsPerCurve`. As with every hook, pass a plain function, or a `Fn` that destructures one array. Setting it on a built line compiles the simulation again and puts the curves back on their homes.
- `collideFn( fn )` returns where a point may be: its position moved out of whatever it went into, a floor or a body, or unchanged. It runs after the point moves, and again as its curve is pulled back to length, so a strand bends on a floor rather than cross it. The move is folded into the velocity, as in position-based dynamics, and a pinned root stays on its home. A force cannot do this when the obstacle sweeps through the curves faster than the velocity cap (`bounds × 0.5` per second): a floor seen from a rolling body, say. Setting it on a built line compiles the simulation again.
- **Homes that move.** On a body that moves, such as fur on a dancing skeleton, move the rest pose on the GPU. `baseBuffer` holds each point's home in xyz and its progress in w (`i / (pointsPerCurve - 1)`). A compute pass of yours that rewrites it before each `step()` carries every home with the body: `pinRoots()` plants the roots on the moving skin, and the force's `home` is the moved one. Rigid moves keep each curve's length. [Fur Dance](/examples/fur-dance) does this with one matrix per bone.

The force is an acceleration: the step adds `force × delta` to the velocity, applies `damping`, and moves the point. The neighbour-spacing pass then restores each curve's length.

Use `arcLengthNode( progress )` inside TSL hooks when an effect must stay distance-stable on animated curves:

```js
import { float, Fn, mod, smoothstep, uniform } from 'three/tsl'

const dashSpacing = uniform( 1.5 )

curves
	.fragmentAlphaFn( Fn( ( [alpha, , progress] ) => {
		const cycle = mod( curves.arcLengthNode( progress ).div( dashSpacing ), 1 )
		const dashIn = smoothstep( 0, 0.08, cycle )
		const dashOut = float( 1 ).sub( smoothstep( 0.55, 0.63, cycle ) )
		return alpha.mul( dashIn ).mul( dashOut )
	} ) )
	.build()
```

## Current Limits

- It is experimental and WebGPU-only.
- Curves keep their own spacing, but do not collide with each other, and they do not see scene meshes: describe obstacles such as a floor or a body in `collideFn()`. Exact compute picking is a planned follow-up.
- It inherits `MeshLine.raycast()`, but the CPU geometry is only an instanced progress template and cannot represent the GPU-updated curve shape. Use `MeshLinePicker` for rendered ID picking.

See the [Groom example](./examples/compute-curves.md) for a full scene: fur planted on a mascot with `homes()`, combed and blown through `forceFn()`, restyled by calling `homes()` again, and shaded per strand in `colorFn()`.
