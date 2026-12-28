import { defineConfig } from 'vitepress'

const SITE_URL = 'https://meshline.makio.io'
const REPO_URL = 'https://github.com/Makio64/makio-meshline'
const DEMO_URL = 'https://meshline-demo.makio.io/'
const SITE_TITLE = 'Makio MeshLine'
const DEFAULT_DESCRIPTION = 'Draw thick lines in Three.js with Makio MeshLine: TSL shaders, gradients, dashes, instancing, and road surfaces for WebGPU and WebGL2.'
const SITE_IMAGE = `${SITE_URL}/og-image.png`
const X_HANDLE = '@makio64'
export const PAGE_DESCRIPTIONS = {
  'index.md': 'Makio MeshLine is a TSL-powered MeshLine library for Three.js with wide lines, gradients, dashes, textures, shadows, GPU positions, and instancing.',
  'guide.md': 'Get started with Makio MeshLine for Three.js, from installation to your first wide, dashed, gradient, or textured line in WebGPU.',
  'api.md': 'Browse the Makio MeshLine API reference for MeshLine, MeshLineCompute, MeshLineGeometry, MeshLineNodeMaterial, hooks, helpers, and rendering options.',
  'why-makio-meshline.md': 'Learn why Makio MeshLine is a modern THREE.MeshLine alternative for Three.js with TSL, WebGPU, instancing, and GPU-driven workflows.',
  'common-patterns.md': 'Copy practical Makio MeshLine recipes for circles, dashed lines, gradients, textures, dynamic updates, and sharp-corner handling in Three.js.',
  'advanced-patterns.md': 'Explore advanced Makio MeshLine patterns for GPU positions, instancing, batching, animated dashes, and custom TSL material hooks.',
  'performance.md': 'Performance tips for Makio MeshLine covering instancing, batching, dynamic position updates, GPU positioning, and sharp-corner rendering.',
  'benchmarks.md': 'Interactive V2 benchmarks diagram rendered with MeshLine, comparing partial range uploads, O(lines) bounds refreshes, adaptive surface topology, and 200K-point GPU paths.',
  'v2-migration.md': 'Migrate Makio MeshLine v1 applications to V2, including changed defaults, arc-length progress, stricter validation, surfaces, and optional WebGPU entry points.',
  'v2-design.md': 'Makio MeshLine V2 engineering contract for robust screen strokes, road surfaces, compute acceleration, and backend parity.',
  'v2-api-coverage.md': 'Map every Makio MeshLine V2 public export and update API to its canonical reference, runnable demo, optional WebGPU entry point, and framework integration.',
  'surface.md': 'Build camera-independent world-space ribbons, roads, and tracks with MeshLine surface frames, true joins and caps, banking, distance UVs, and PBR materials.',
  'gpu-culling.md': 'Use optional native-WebGPU chunk culling and indirect index compaction for very large Makio MeshLine paths and road surfaces.',
  'gpu-path.md': 'Use the experimental native-WebGPU point-centric MeshLine path with true screen joins, caps, homogeneous clipping, and local-space simplification.',
  'helpers.md': 'Reference helper functions like circlePositions, squarePositions, sineWavePositions, and straightLine for building Three.js MeshLine paths.',
  'meshline.md': 'Reference the MeshLine facade for camera-facing strokes and world-space road surfaces, including styling, hooks, instancing, and GPU positions.',
  'meshline-compute.md': 'Reference MeshLineCompute, the experimental WebGPU storage-buffer curve engine: autonomous ribbons, and fur or grass that springs back to its rest curves.',
  'meshline-geometry.md': 'Reference MeshLineGeometry for efficient line mesh generation, attribute control, batching, and fast position updates in Makio MeshLine.',
  'meshline-material.md': 'Reference MeshLineNodeMaterial for Makio MeshLine, including gradients, dashes, textures, opacity, hooks, and miter join settings.',
  'changelog-roadmap.md': 'Track Makio MeshLine releases, rendering improvements, roadmap items, and upcoming work across WebGPU, joins, and geometry workflows.',
  'classes.md': 'Overview of the MeshLine facade, its cross-backend screen and surface profiles, and the experimental WebGPU-only MeshLineCompute facade.',
  'examples/basic.md': 'Start with one shape and change one option at a time to learn MeshLine width, dashes, gradients, textures, opacity, and size attenuation.',
  'examples/follow.md': 'Build a responsive cursor trail in Three.js with Makio MeshLine by updating a short point array and reusing one dynamic line.',
  'examples/drawlines.md': 'Turn pointer input into painted strokes in Three.js with Makio MeshLine, dynamic positions, and replayable follower lines.',
  'examples/sandbox.md': 'Use the Makio MeshLine interactive sandbox to tune line shapes, joins, dashes, gradients, and exported Three.js code snippets.',
  'examples/instancing.md': 'Render many repeated lines with one draw call using Makio MeshLine instancing, per-instance attributes, and custom TSL hooks.',
  'examples/gpucircle.md': 'Use GPU-driven positions with Makio MeshLine and Three.js TSL to animate parametric circles and curves without CPU vertex uploads.',
  'examples/compute-curves.md': 'Simulate 36,000 strands of fur on the GPU with MeshLineCompute: rest curves from homes(), pinned roots, a custom force hook, and per-strand shading.',
  'examples/fur-dance.md': 'Fur on a dancing skeleton with MeshLineCompute: 32,000 strands whose rest pose a compute pass moves with the bones each frame, so the roots ride the dance.',
  'examples/vertex-colors.md': 'Color each point in a Makio MeshLine with per-vertex RGB values for gradients, data-driven color ramps, and stylized trails.',
  'examples/shadow.md': 'See how Makio MeshLine lines cast shadows in Three.js, including dashed shadow behavior, colored lights, and custom shadow appearance.',
  'examples/road.md': 'Explore an adaptive 3D road planner with authored XYZ controls, elevation, per-point banking, strict tessellation budgets, transport frames, and distance UVs.',
  'examples/bamboo.md': 'Build a procedural bamboo grove with Makio MeshLine instancing, custom TSL transforms, and shadow-casting line templates.',
  'examples/ricefield.md': 'Use Makio MeshLine instancing to render thousands of stylized grass or rice blades with small line templates and per-instance transforms.',
  'examples/venus-and-david.md': 'Morph one instanced MeshLine layout between sampled sculpture positions using TSL attributes and a single interpolation uniform.',
  'hooks.md': 'Complete guide to the 14 TSL hooks in Makio MeshLine for customizing vertex positions, line width, colors, opacity, dashes, UVs, and fragment output.',
  'picking.md': 'Pick GPU-positioned and instanced Makio MeshLines under the cursor with MeshLinePicker, an offscreen ID-render picker that works where raycasting cannot.',
  'react-three-fiber.md': 'Use Makio MeshLine with React Three Fiber (R3F) for wide lines, gradients, dashes, textures, and GPU-driven effects in React and Three.js WebGPU.',
  'vue.md': 'Use Makio MeshLine with Vue for wide lines, gradients, dashes, textures, and GPU-driven effects in Vue 3 and Three.js WebGPU.'
}

function stripMarkup( value = '' ) {
  return value
    .replace( /<[^>]+>/g, ' ' )
    .replace( /[`*_#[\]]/g, '' )
    .replace( /\s+/g, ' ' )
    .trim()
}

function normalizeDescription( value = '' ) {
  const clean = stripMarkup( value )

  if ( !clean ) {
    return DEFAULT_DESCRIPTION
  }

  return clean.length > 180 ? `${clean.slice( 0, 177 ).trimEnd()}...` : clean
}

function getPageDescription( pageData ) {
  return normalizeDescription(
    pageData.frontmatter.description ||
    pageData.description ||
    PAGE_DESCRIPTIONS[pageData.relativePath] ||
    DEFAULT_DESCRIPTION
  )
}

export function getCanonicalPath( relativePath = '' ) {
  if ( !relativePath || relativePath === 'index.md' ) {
    return '/'
  }

  return `/${relativePath
    .replace( /(^|\/)index\.md$/, '$1' )
    .replace( /\.md$/, '' )}`
    .replace( /\/+/g, '/' )
}

export function getCanonicalUrl( relativePath ) {
  return `${SITE_URL}${getCanonicalPath( relativePath )}`
}

export function getRobotsValue( pageData ) {
  return pageData.isNotFound || pageData.frontmatter?.noindex
    ? 'noindex, nofollow'
    : 'index, follow, max-image-preview:large'
}

function createHomeSchema( description ) {
	return JSON.stringify( {
		'@context': 'https://schema.org',
		'@graph': [
			{
				'@type': 'WebSite',
				'@id': `${SITE_URL}/#website`,
				name: SITE_TITLE,
				alternateName: 'makio-meshline',
				url: `${SITE_URL}/`,
				description,
				inLanguage: 'en',
				about: { '@id': `${SITE_URL}/#software` }
			},
			{
				'@type': 'SoftwareSourceCode',
				'@id': `${SITE_URL}/#software`,
				name: SITE_TITLE,
				description,
				url: `${SITE_URL}/`,
				codeRepository: REPO_URL,
				downloadUrl: 'https://www.npmjs.com/package/makio-meshline',
				programmingLanguage: ['JavaScript', 'TypeScript'],
				runtimePlatform: 'Three.js WebGPU, WebGL2',
				license: `${REPO_URL}/blob/main/LICENSE`,
				image: SITE_IMAGE,
				author: {
					'@type': 'Person',
					name: 'David Ronai',
					alternateName: 'Makio64',
					url: 'https://github.com/Makio64'
				}
			}
		]
	} )
}

function createArticleSchema( title, description, canonicalUrl ) {
  return JSON.stringify( {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    headline: title,
    description,
    url: canonicalUrl,
    image: SITE_IMAGE,
    author: {
      '@type': 'Person',
      name: 'David Ronai',
      url: 'https://github.com/Makio64'
    },
    isPartOf: {
      '@type': 'WebSite',
      '@id': `${SITE_URL}/#website`,
      name: SITE_TITLE,
      url: `${SITE_URL}/`
    }
  } )
}

export default defineConfig( {
  title: SITE_TITLE,
  lang: 'en',
  description: DEFAULT_DESCRIPTION,
  appearance: 'dark',
  cleanUrls: true,
  srcExclude: ['drafts/**'],
  sitemap: {
    hostname: SITE_URL,
    transformItems( items ) {
      return items.filter( item => !/^\/?404(?:\.html)?$/.test( item.url ) )
    }
  },
  head: [
    ['link', { rel: 'icon', type: 'image/png', sizes: '96x96', href: '/favicon.png' }],
    ['link', { rel: 'icon', href: '/favicon.ico', sizes: 'any' }],
    ['link', { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' }],
    ['meta', { name: 'author', content: 'David Ronai (Makio64)' }],
    ['meta', { name: 'keywords', content: 'three.js meshline, wide lines, thick lines, webgpu, webgl2, tsl, instancing, dashed lines, gradient lines, road surface, ribbon, isobars, contour lines, gpu culling, react-three-fiber, vue' }],
    ['meta', { name: 'theme-color', content: '#101216' }],
    ['meta', { name: 'twitter:site', content: X_HANDLE }],
    ['meta', { property: 'og:site_name', content: SITE_TITLE }],
    ['meta', { property: 'og:locale', content: 'en_US' }],
    ['link', { rel: 'alternate', type: 'text/plain', href: `${SITE_URL}/llms.txt`, title: 'LLM Context Summary' }],
    ['link', { rel: 'alternate', type: 'text/plain', href: `${SITE_URL}/llms-full.txt`, title: 'LLM Complete Reference' }]
  ],
  transformPageData( pageData ) {
    return {
      description: getPageDescription( pageData )
    }
  },
  transformHead( context ) {
    const { pageData, title } = context
    const description = getPageDescription( pageData )
    const canonicalUrl = getCanonicalUrl( pageData.relativePath )
    const isHomePage = pageData.relativePath === 'index.md'
    const isExcluded = Boolean( pageData.isNotFound || pageData.frontmatter?.noindex )
    const robots = getRobotsValue( pageData )
    const head = [
      ['meta', { name: 'robots', content: robots }],
      ['meta', { property: 'og:type', content: isHomePage ? 'website' : 'article' }],
      ['meta', { property: 'og:title', content: title }],
      ['meta', { property: 'og:description', content: description }],
      ['meta', { property: 'og:image', content: SITE_IMAGE }],
      ['meta', { property: 'og:image:alt', content: `${SITE_TITLE} — a hover car surrounded by glowing airflow lines in the Wind Tunnel WebGPU demo` }],
      ['meta', { property: 'og:image:type', content: 'image/png' }],
      ['meta', { property: 'og:image:width', content: '1200' }],
      ['meta', { property: 'og:image:height', content: '630' }],
      ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
      ['meta', { name: 'twitter:creator', content: X_HANDLE }],
      ['meta', { name: 'twitter:title', content: title }],
      ['meta', { name: 'twitter:description', content: description }],
      ['meta', { name: 'twitter:image', content: SITE_IMAGE }],
      ['meta', { name: 'twitter:image:alt', content: `${SITE_TITLE} — a hover car surrounded by glowing airflow lines in the Wind Tunnel WebGPU demo` }]
    ]

    if ( !isExcluded ) {
      head.unshift(
        ['link', { rel: 'canonical', href: canonicalUrl }],
        ['meta', { property: 'og:url', content: canonicalUrl }]
      )
      if ( isHomePage ) {
        head.push( ['script', { type: 'application/ld+json' }, createHomeSchema( description )] )
      } else {
        head.push( ['script', { type: 'application/ld+json' }, createArticleSchema( title, description, canonicalUrl )] )
      }
    }

    return head
  },
  themeConfig: {
    logo: { src: '/favicon.png', alt: 'Makio MeshLine' },
    nav: [
      { text: 'Guides', link: '/guide' },
      { text: 'Examples', link: '/examples/basic' },
      { text: 'API', link: '/api' },
      { text: 'Benchmarks', link: '/benchmarks' },
      { text: 'V2 API Map', link: '/v2-api-coverage' },
      { text: 'Demos', link: DEMO_URL },
    ],

    sidebar: [
      {
        text: 'Introduction',
        items: [
          { text: 'Makio MeshLine', link: '/why-makio-meshline' },
          { text: 'Getting Started', link: '/guide' },
          { text: 'Migrate to V2', link: '/v2-migration' },
          { text: 'V2 Benchmarks', link: '/benchmarks' }
        ]
      },
      {
        text: 'Examples',
        items: [
          { text: 'Interactive Sandbox', link: '/examples/sandbox' },
          { text: 'Style Gallery (Basic)', link: '/examples/basic' },
          { text: 'Waves & Vertex Colors', link: '/examples/vertex-colors' },
          { text: 'Draw & Trail', link: '/examples/drawlines' },
          { text: 'GPU Position & Ring Tunnel', link: '/examples/gpucircle' },
          { text: 'Instancing', link: '/examples/instancing' },
          { text: 'Groom (Compute Fur)', link: '/examples/compute-curves' },
          { text: 'Fur Dance (Skinned Fur)', link: '/examples/fur-dance' },
          { text: 'Shadows (Cast & Receive)', link: '/examples/shadow' },
          { text: 'Road Surface Editor', link: '/examples/road' },
          { text: 'Bamboo Grove', link: '/examples/bamboo' },
          { text: 'Advanced : Rice Field', link: '/examples/ricefield' },
          { text: 'Advanced : Venus & David', link: '/examples/venus-and-david' },
          { text: 'All Live Demos', link: DEMO_URL },
        ]
      },
      {
        text: 'API',
        items: [
          { text: 'Overview', link: '/api' },
          { text: 'V2 API & Demo Coverage', link: '/v2-api-coverage' },
          { text: 'MeshLine', link: '/meshline' },
          { text: 'MeshLineCompute (WebGPU)', link: '/meshline-compute' },
          { text: 'MeshLineGeometry', link: '/meshline-geometry' },
          { text: 'MeshLineNodeMaterial', link: '/meshline-material' },
          { text: 'World-Space Surfaces', link: '/surface' },
          { text: 'GPU Culling (WebGPU)', link: '/gpu-culling' },
          { text: 'GPU Path (experimental)', link: '/gpu-path' },
          { text: 'MeshLinePicker (GPU)', link: '/picking' },
          { text: 'Helpers', link: '/helpers' },
        ]
      },
      {
        text: 'Patterns',
        items: [
          { text: 'Common', link: '/common-patterns' },
          { text: 'Advanced', link: '/advanced-patterns' },
          { text: 'TSL Hooks', link: '/hooks' }
        ]
      },
      {
        text: 'Frameworks',
        items: [
          { text: 'React Three Fiber', link: '/react-three-fiber' },
          { text: 'Vue', link: '/vue' }
        ]
      },
      {
        text: 'Other',
        items: [
          { text: 'Performance', link: '/performance' },
          { text: 'V2 Benchmarks', link: '/benchmarks' },
          { text: 'Changelog & Roadmap', link: '/changelog-roadmap' },
          { text: 'V2 Design Contract', link: '/v2-design' },
        ]
      }

    ],

    socialLinks: [
      { icon: 'github', link: REPO_URL }
    ]
  }
} )
