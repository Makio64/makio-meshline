---
description: "Fur on a dancing skeleton with MeshLineCompute: 32,000 simulated strands smoothed on the GPU via cubic Catmull-Rom splines."
outline: false
pageClass: example-page
---

# Fur Dance

A tall, slender creature of long hair, with no face, dances in 32,000 GPU-simulated strands smoothed along cubic Catmull-Rom curves in a lit cyclorama studio of bright colours. Its nine dances were performed by real dancers and motion captured (house, waack, lock, krump, hip-hop, pop, jazz and ballet jazz), and they follow one another, each in its own colours. Every strand is rooted on a bone. The roots follow the dance, and the rest of each hair swings, whips and blows on the GPU.

<iframe loading="lazy" title="Makio MeshLine Fur Dance demo" src="https://meshline-demo.makio.io/examples/fur-dance?noUI" width="100%" height="600" style="border: 1px solid #ddd; border-radius: 8px;"></iframe>

[Open the full Fur Dance demo](https://meshline-demo.makio.io/examples/fur-dance) · [Source](https://github.com/Makio64/makio-meshline/blob/main/demo/src/demos/furDance.js)

Each dance plays to its end and blends into the next. The dance's name at the top (or N) moves on to the next one, keys 1 to 9 pick one, and Pause (P) freezes the dance while leaving the camera, lights and fur sliders live. Click for a gust of wind, and drag to walk around the dancer. Clip (C) films it like a music video. Sound (M) listens to the microphone, and a song dropped on the page plays: the fur puffs and ripples to the volume, gamma, contrast, brightness and bloom surge with the music, and kicks and hard kicks whip the coat and send concentric rings of light across the floor. A small display under the Sound panel shows what the detector feels (its × or D hides it).

The Style panel also picks a dance and sets its playback Speed (25% to 200%). Its Fur group grows or trims every strand from its root (Length), trims or grows the hair on the head on its own (Face), and shows the coat's colours: each hair's gradient from its root through its middle to its tip, and the accent colour a few locks turn to. Each dance brings its own colours, and the panel and the controls take them too; a colour picked there stays until the next dance. Its Light group turns on ambient occlusion, bounced light and soft shadows, and its Lens group turns on highlight bloom, motion blur (B) and a vignette, each with its strength. Its Anti-aliasing group (A) picks how the edges are smoothed: the renderer's MSAA, the default, TAA, or TAAU, which draws the picture at half its size; `?aa=taa` or `?aa=taau` opens the demo with one of them. The frame rate shows in the bottom left corner.

## Minimal Pattern

`MeshLineCompute` keeps each point's home in `baseBuffer`: xyz is where it rests, w is its progress along the curve. Rewrite it from the bones before each `step()`, and the whole rest pose moves with the body.

```javascript
import { MeshLineCompute } from 'makio-meshline'
import { dot, Fn, instanceIndex, storage, uint, vec3, vec4 } from 'three/tsl'
import { Matrix4, StorageBufferAttribute } from 'three/webgpu'

// restPositions: x, y, z per point, planted in the rest pose. restBones: x, y, z and the bone's index.
const rests = storage( new StorageBufferAttribute( restBones, 4 ), 'vec4', COUNT * POINTS ).toReadOnly()
const boneRows = new StorageBufferAttribute( new Float32Array( bones.length * 12 ), 4 ) // three rows per bone
const rows = storage( boneRows, 'vec4', bones.length * 3 ).toReadOnly()
const restInverse = bones.map( bone => bone.matrixWorld.clone().invert() ) // taken in the rest pose

const fur = new MeshLineCompute( { pointsPerCurve: POINTS, bounds: 5, lineWidth: 0.03 } )
	.homes( restPositions )
	.pinRoots() // roots stay on their homes, which now move
	.forceFn( ( force, position, velocity, home, progress ) =>
		home.sub( position ).mul( progress.oneMinus().pow( 3 ).mul( 600 ).add( 20 ) ).add( vec3( 0, -12, 0 ).mul( progress ) ) )
	.build()

// One thread per point: its rest position, carried by its bone, becomes its home.
const bases = storage( fur.baseBuffer, 'vec4', COUNT * POINTS )
const skin = Fn( () => {
	const rest = rests.element( instanceIndex )
	const first = rest.w.toUint().mul( uint( 3 ) )
	const at = vec4( rest.xyz, 1 )
	const moved = vec3( dot( rows.element( first ), at ), dot( rows.element( first.add( uint( 1 ) ) ), at ), dot( rows.element( first.add( uint( 2 ) ) ), at ) )
	const progress = instanceIndex.toUint().mod( uint( POINTS ) ).toFloat().div( POINTS - 1 )
	bases.element( instanceIndex ).assign( vec4( moved, progress ) )
} )().compute( COUNT * POINTS )

const delta = new Matrix4()
function frame( deltaSeconds ) {
	mixer.update( deltaSeconds )
	scene.updateMatrixWorld()
	bones.forEach( ( bone, i ) => {
		const e = delta.multiplyMatrices( bone.matrixWorld, restInverse[i] ).elements
		for ( let r = 0; r < 3; r++ ) boneRows.array.set( [e[r], e[r + 4], e[r + 8], e[r + 12]], ( i * 3 + r ) * 4 )
	} )
	boneRows.needsUpdate = true
	renderer.compute( skin )
	fur.step( renderer, deltaSeconds )
	renderer.render( scene, camera )
}
```

## How the Demo Uses It

- **Skeleton.** No model is loaded: the dancer is an invisible rig of 27 soft collision ellipsoids: the pelvis, the waist, the ribs and the chest, the neck, the head, and each limb in two or three parts. No body meshes are drawn under the fur, so each hair tapers cleanly from a point at the skin and hands and feet wear long fine fur that stands off the limbs.
- **Dances.** Nine solos from the [AIST++](https://google.github.io/aistplusplus_dataset/) dataset, 28 to 48 seconds each, danced to music of a known tempo. A script converts each one to a clip of about 180 KB: the world rotation of twenty joints at 30 fps, the path of the hips on the floor, and how high the feet leave it. Each bone of the mannequin turns the way the dancer's matching joint turned but keeps its own length, and the whole figure rises or sinks so its lowest foot is as high above the floor as the dancer's was. As a dance nears its end, the next one blends in over 0.8 s, on the same beat of the bar and from where the dancer stands, and each dance drifts back toward the middle of the floor.
- **Planting.** Roots are spread over the ellipsoids by area, never inside another one. Hair leaves the skin at a slant and falls: the head has no face, only long hair falling all round it, and the hair of the arms and legs grows long and stands off the limb. Nearby strands gather into wavy locks that share a tone, with subtle lock-core shading baked per strand.
- **Smooth coat.** `fur.line` simulates 32,000 8-point strands in `MeshLineCompute` and shows in the floor's reflection (`MIRROR_ONLY`), which is sharp at the feet. What reads the fur through a blur, the 512×512 VSM shadow map (`blurSamples: 8`) and the half-size prepass (`STAND_IN_LAYER`), draws `fur.far` instead: a second `MeshLine` on the same GPU points (`storagePositions( fur.line.positionBuffer, … )`) with half of the strands, twice as wide. The strands were planted in no order, so any half covers the body, and the picture is the same at half the vertices in those two passes. Each frame, a compute pass (`coatPass`, batched with `shadePass`) resamples each simulated strand along a 13-point cubic Catmull-Rom spline into a storage buffer read via `storagePositions( ..., { snap: true } )`, drawn only in the main camera view (`VIEW_ONLY`).
- **Colours.** Each dance has a palette: the coat, a gradient each hair runs along from its root through its middle to its tip, with a few locks turning to an accent colour toward their tips; and the studio's walls, arcs and floor. The colours are uniforms that fade to the next dance's palette as it starts, so the shader never changes, and the Style panel writes the same uniforms.
- **Skin pass.** Each frame the CPU writes one rigid matrix per bone (and exact rigid-transpose collider inverses without 4×4 matrix inversion). One compute thread per point carries its rest position by its bone's matrix into `baseBuffer` while recording the previous point position (`before` `vec3`) when temporal effects or motion blur are active. Each strand rides one bone and moves rigidly, so its rest length is kept.
- **Force.** Skips pinned roots, then applies a spring to the moving rest pose (stiff at the root and tuned softer toward long tips, loosened dynamically on kicks), weight, wind, volume puff, alternating swirl, hard-kick blast, beat shivers, smooth aerodynamic velocity drag, and squared-distance early-out ellipsoid pushes (height-pruned for core torso volumes without duplicating self-collision).
- **Studio.** `collideFn` lays the long hair of the legs on the floor when the dancer lands, and local floor tracking in `decodeMove()` cancels AIST++ foot height drift so planted feet stay firmly grounded. The floor is a pale glossy one that mirrors the guide strands (`MIRROR_ONLY`) via a `reflector()` with depth (softly blended across five taps, and left undithered via `dither: false` until the final pipeline output), sharp where a foot touches it and blurring and fading with height, and mirroring the walls toward the horizon. Dual concentric beat rings run out from the dancer's feet on kicks and strong hits, brighter the louder the music. The round cyclorama wall is painted with big flat shapes laid out anew for each dance (quarter discs, domes, arches, rings, pillars, a crescent, a rising sun), under an overhead studio spotlight pool, soft dancer penumbra, and coat-tinted lower cove spill that pulse with the audio. Every shape is a rounded box measured by its signed distance (centre, half size, corner radius, and a band width when it is hollow), held in a `uniformArray`, so one shape becomes another by moving a few numbers. When the dance changes, or on T, the wall passes to the next layout in one of two ways, picked in the Wall row: **Morph** springs each shape to its new place, size and roundness with a staggered overshoot, a shape the next layout lacks shrinking to nothing and a new one growing where it will stand, and it turns to yet another layout from wherever it is; **Flip** turns the wall over tile by tile, in a wave from behind the dancer, each card foreshortened as it turns. **Both** takes them in turn.
- **Soft shadows.** One softness sets both shadows. On the fur, a single fused compute pass (`shadePass`) after each step loads each ellipsoid's transform once to shade both the root and the tip of every strand in parallel using Pythagorean offsets and fast algebraic `asin`/`atan` approximations: the light is a disc as wide as the softness, each ellipsoid is a sphere in its own space, and the share of the disc it covers fades in and out with how far apart the two look. On the floor, the guide fur casts its own shadow with `.shadow( true )`, into a VSM shadow map blurred as wide, wrapped in `OpaqueShadowNode` so shadow rendering skips material `colorNode` graphs and received through a `ShadowNodeMaterial` in the coat's darkest tone. The map is drawn once a frame, on demand (`autoUpdate = false`): left to itself it is drawn again for every view that shows the shadow, and the floor's reflection is a second one.
- **Occlusion and bounce.** Temporally rotated SSGI at a quarter size (and GTAO at the same quarter size with 12 samples when bounce is disabled, reusing `giPass.getAONode()` when both are active to avoid a redundant pass), from three's TSL add-ons, read a second, plain drawing of the dancer (`standIn`): the far strands on a flat floor, drawn at half size and without multisampling (both gather depth samples, which a multisampled depth texture cannot give) and without the mirror floor, which would render its reflection once more. It writes `packNormalToRGB( normalView )` into an `UnsignedByteType` target (decoded via `unpackRGBToNormal`), depth, and a `HalfFloatType` `velocity` MRT packing camera-included NDC velocity in `.xy` (`curNDC - prevNDC`, using `look.prevViewProj` on the fur and `velocity` on the floor) for temporal reprojection alongside camera-free UV motion in `.zw` for artistic motion blur. A quarter-size `rawLight` pass, the size the light is gathered at, applies a sky depth guard and a 5-tap Karis inverse-luminance outlier clamp over quarter-res GI before feeding GI and AO into Three.js 188's SVGF + ReLAX `temporalDenoise` (`quality: 'fast'`, `alpha: withAO && withGI`, `iterations = 2`, `maxFrames = 14`, `luminancePhi = 5`, `planePhi = 0.14`, `normalPhi = 48`), with history reset on `Clip` camera cuts. The denoiser works at that quarter size too: at half size its three passes cost four times as much to sharpen what the picture then reads through one bilinear tap, with no difference to see at 1:1. Every material is unlit, so the occlusion darkens the picture and the bounce adds the colours it gathers, weighted toward the pale floor. Phones start without the bounce, and a device that cannot render its texture format never shows it.
- **Lens (Bloom, VJ Grade, Motion blur, Vignette).** On every simulated step, `skinPass` saves each point's previous world position (`before` `vec3`) right before `fur.line.step()`, letting the `standIn` vertex stage emit both camera-included NDC velocity (`.xy`) and camera-free screen motion (`.zw`). Pausing preserves `before` so 3D motion blur stays live (even when toggled on after pausing) while `look.moving` switches temporal denoiser velocity (`furVelocity`) to the frozen hair positions, allowing free 360° camera orbiting around the motion-blurred pose even out of `Clip` mode. When motion blur is enabled, each pixel samples along the fastest `.zw` motion near it (found in 8-pixel tiles, then among each tile's neighbours), no farther than a twentieth of the picture, and weighs its eight samples by how far each one is and how far it moved, after McGuire et al.'s reconstruction filter (2012): a fast arm smears past its own outline over what is behind it, while slower fur and the studio stay sharp, and a pixel with nothing moving near it skips the samples. A streak spans a usual frame's motion, from a smoothed frame time, so a hitch does not lengthen it, and the longest frame the stage steps by (100 ms, after a stall or on a return to the tab) blurs nothing. Audio-reactive gamma, contrast and brightness grading (`vjGrade`) modulates picture punch from live volume and bass, followed by highlight compression, a 9-pass Jimenez mip-chain `KarisBloomNode` (5 downsamples + 4 tent upsamples) with a 13-tap Karis inverse-luminance prefilter on the first downsample so 1-px bright tips, specular glints and floor rings never shimmer, a vignette, and a single final 8-bit sRGB dither. With every effect and sound off the scene renders straight, at no cost.
- **Anti-aliasing.** MSAA, the default, is the scene pass's four samples a pixel. TAA and TAAU draw the picture with one sample a pixel from a camera jittered a little differently each frame, at its size (TAA) or at half of it (TAAU), along with each pixel's velocity (the coat's from its smoothed points a frame apart), and gather it with the frames before (`TAAUNode`, see Credits). On an Apple GPU, which resolves multisampling in tile memory, MSAA stayed the fastest and the sharpest in motion: 4.8 ms a frame with every effect on at 2880×1800, against 6.0 ms for TAA and 5.3 ms for TAAU.
- **Clip and sound.** The clip camera cuts smoothly between eight slow handheld shots (wide, low, close, the feet, a crane, tilted, from behind, a push in) with gentle breathing on the lens. Sound computes overall RMS volume, an adaptive low-end `bass` envelope, and two adaptive rise detectors (`kick` and `kickHard`): hits whip the fur cleanly, surge gamma/brightness/bloom, and fire concentric floor shockwaves without altering playback speed or jerking the orbit camera. Enabling Sound opens a live **Sound** panel on the right with sliders for detector gain, soft/hard kick sensitivity, cooldown hold (`kickHold`), envelope release (`kickTime`), and independent effect ranges for fur puff, kick whip, coat glow, floor rings, ring speed, bloom surge, VJ color grading, and clip camera zoom/hold.
- **Shading.** Vertex `colorFn` reads tangents from the smoothed coat buffer (`coatPass` evaluating cubic Catmull-Rom positions only) along with bone-rotated skin normals and lock-core exposure; fragment `fragmentColorFn` (`coatFiber`) renders `fwidth`-antialiased cylindrical strand ridges alongside Kaplanyan–Tokuyoshi derivative-antialiased dual-lobe R (white cuticle) and TRT (coat-tinted) anisotropic specular shine that broadens sub-pixel glints with 1D energy preservation.

## Credits

The dances come from AIST++, whose annotations are licensed by Google LLC under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The demo's clips are converted from them (resampled to 30 fps, twenty joints in world space, 16-bit) by `scripts/fur-dance/convert_aist.py`, whose README lists each sequence.

- Ruilong Li, Shan Yang, David A. Ross, Angjoo Kanazawa. *AI Choreographer: Music Conditioned 3D Dance Generation with AIST++.* ICCV 2021.
- Shuhei Tsuchida, Satoru Fukayama, Masahiro Hamasaki, Masataka Goto. *AIST Dance Video Database: Multi-genre, Multi-dancer, and Multi-camera Database for Dance Information Processing.* ISMIR 2019.

TAA and TAAU are `TAAUNode` from Marco Fugaro's [three-advanced-techniques](https://github.com/marcofugaro/three-advanced-techniques), under the MIT licence, vendored with it at commit `97c1e27` in `demo/src/vendor/three-advanced-techniques`.
