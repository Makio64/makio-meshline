---
description: "Get started with Makio MeshLine for Three.js, from installation to your first wide, dashed, gradient, or textured line in WebGPU."
---

# Getting Started

This guide will walk you through the basics of installing and using Makio MeshLine in your Three.js project.

<svg viewBox="0 0 820 220" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="THREE.Line versus makio-meshline" style="max-width:100%;height:auto;display:block;margin:1.5em auto;">
  <text x="40" y="32" class="ml-label">THREE.Line</text>
  <text x="40" y="195" class="ml-sub">1 device pixel · GPU line primitive</text>
  <path d="M 40 130 C 140 70, 280 190, 380 130" class="ml-thin ml-draw"/>
  <line x1="410" y1="25" x2="410" y2="200" class="ml-divider"/>
  <text x="440" y="32" class="ml-label">makio-meshline</text>
  <text x="440" y="195" class="ml-sub">triangle strip · real projected thickness · styleable</text>
  <path d="M 440 130 C 540 70, 680 190, 780 130" class="ml-ribbon ml-draw"/>
  <path d="M 440 130 C 540 70, 680 190, 780 130" class="ml-center"/>
</svg>

A **MeshLine** is not a native GPU line — it's a triangle-strip ribbon that mirrors your polyline on both sides, so every line has real projected thickness, supports gradients, dashes, textures, and plugs into any TSL shader hook.

## Installation

First, install the package:

```bash
pnpm add makio-meshline # or npm/yarn
```

::: tip Upgrading from V1
Version 2 is the current package line. Existing users should review [Migrating from v1 to V2](./v2-migration.md) before upgrading.
:::

## Basic Setup

Here's a minimal example of how to create a simple circular `MeshLine` and add it to your scene:

```javascript
import * as THREE from 'three/webgpu'
import { MeshLine, circlePositions } from 'makio-meshline'

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera( 55, innerWidth / innerHeight, 0.1, 1000 )
camera.position.z = 20

const renderer = new THREE.WebGPURenderer( { antialias: true } )
renderer.setSize( innerWidth, innerHeight )
document.body.append( renderer.domElement )
await renderer.init()

const line = new MeshLine()
	.lines( circlePositions( 64, 10 ), true ) // 64-segment closed circle, radius 10
	.lineWidth( 1 )                           // scene-space width with sizeAttenuation enabled
	.color( 0xff8800 )                        // base color
	.gradientColor( 0xffffff )                // gradient to white along arc length
	.autoResize()                             // keep screen resolution synced on window resize

scene.add( line )

renderer.setAnimationLoop( () => renderer.render( scene, camera ) )
```

That's it! You should now see a vibrant orange circle in your scene.


## Using a Framework?

If you're building with React or Vue, jump to a ready-to-run example with a declarative `<MeshLine>` wrapper component:

- [React Three Fiber](./react-three-fiber.md) — open the [R3F StackBlitz template](https://stackblitz.com/github/Makio64/makio-meshline/tree/main/examples/react-three-fiber)
- [Vue](./vue.md) — open the [Vue StackBlitz template](https://stackblitz.com/github/Makio64/makio-meshline/tree/main/examples/vue)

## AI Agents

- [llms.txt](https://meshline.makio.io/llms.txt) and [llms-full.txt](https://meshline.makio.io/llms-full.txt) give coding agents the rules, the full API and tested recipes. The npm package ships the same file as `node_modules/makio-meshline/llms-full.txt`.
- In a browser with [WebMCP](https://webmachinelearning.github.io/webmcp/), this site registers tools for the agent in the tab: `search_docs`, `get_doc_page` (a page or one section, as Markdown), `list_doc_pages`, `get_agent_reference` (llms-full.txt or one section) and `open_doc_page` (shows the user a page). The [live demos](https://meshline-demo.makio.io) register `list_demos`, `get_current_demo`, `open_demo`, `use_demo_control` (presses buttons and sets sliders of the demo on screen), `get_demo_source` and `get_agent_reference` (llms-full.txt or one section, served by the demo site).

## Next Steps

- Start with the [Style Gallery (Basic Example)](./examples/basic.md) to compare common options and open the vanilla starter
- Build a camera-independent road with the [Road Surface Editor](./examples/road.md)
- Inspect the [Joins & Caps gallery](https://meshline-demo.makio.io/examples/variable-topology) for wireframed joins, caps, reversals, and native-WebGPU clipping
- Check [Draw & Trail](./examples/drawlines.md) for dynamic updates and spring-driven trails
- Use the [Sandbox](./examples/sandbox.md) to tune parameters and copy the generated line
- Move to [Instancing](./examples/instancing.md) and [GPU Position & Ring Tunnel](./examples/gpucircle.md) once the basics are clear
- Explore the [V2 Benchmarks](./benchmarks.md) to see interactive performance diagrams rendered with `MeshLine`
- Check other examples in the [Live Demos](https://meshline-demo.makio.io) to see the more advanced scenes in action
- Check out the [API Reference](./api.md) to explore all the available customization options.
