<template>
	<div class="ExampleView view">
		<section v-if="failure" class="DemoFailure" role="alert" aria-live="assertive">
			<div class="DemoFailure__card">
				<span class="DemoFailure__eyebrow">{{ failure.eyebrow }}</span>
				<h1>{{ failure.title }}</h1>
				<p v-if="demo" class="DemoFailure__about"><strong>{{ demo.title }}</strong> ({{ demo.subtitle }}) — {{ demo.blurb }}</p>
				<p class="DemoFailure__summary">{{ failure.summary }}</p>
				<ul>
					<li v-for="guidance in failure.guidance" :key="guidance">{{ guidance }}</li>
				</ul>
				<details>
					<summary>Technical details</summary>
					<code>{{ failure.detail }}</code>
				</details>
				<div class="DemoFailure__actions">
					<button type="button" @click="reloadDemo">Reload demo</button>
					<button type="button" class="secondary" @click="openExamples">Browse examples</button>
					<a v-if="docsUrl && !hideChrome" class="secondary" :href="docsUrl">Read documentation</a>
				</div>
			</div>
		</section>
		<template v-else>
			<header v-if="demo" class="ExampleMeta">
				<h1>{{ isHomeRoute ? 'Makio MeshLine Interactive Demos' : demo.title }}</h1>
				<p>{{ demo.blurb }}</p>
			</header>
			<div v-if="text" class="instruction" v-html="text" />
			<component :is="example && example.uiComponent" v-if="example && example.uiComponent" :api="example" />
		</template>
		<CodeButton v-if="codeUrl && !hideChrome" :href="codeUrl" />
	</div></template>

<script>
import { markRaw } from 'vue'

import { resolveDemoMeta } from '@/demoMeta'
import stage from '@/makio/core/stage'
import stage3d from '@/makio/three/stage3d'
import { contentLoaded, menuOpen } from '@/store'
import { describeDemoFailure } from '@/utils/demoFailure'

import { DEMO_DOCS } from './demoCatalog'

// Every demo draws into the one stage3d. A demo left while its init() still awaits finishes that
// init later, so the next demo waits for it to settle and for its late additions to be cleared.
// Kept in hot.data, so a view re-mounted by a hot update also waits for the one it replaced.
let previousInit = import.meta.hot?.data.previousInit ?? Promise.resolve()

const SITE_URL = 'https://meshline-demo.makio.io'
const DOCS_URL = 'https://meshline.makio.io'
const HOME_META = {
	title: 'Makio MeshLine Demos | Three.js WebGPU & TSL',
	description: 'Interactive Three.js WebGPU & WebGL2 examples for Makio MeshLine: wide lines, 3D road surfaces, contour isobars, GPU instancing, compute trails, and TSL shaders.',
	url: `${SITE_URL}/`,
	schemaName: 'Makio MeshLine Interactive Demos',
	schemaDescription: 'Interactive Three.js WebGPU and WebGL2 examples for Makio MeshLine covering wide lines, 3D road surfaces, synoptic isobar transitions, GPU instancing, compute trails, and TSL hooks.',
}

export default {
	name: 'ExampleView',
	data: function() {
		return {
			demo: null,
			text: '',
			example: null,
			codeUrl: '',
			failure: null,
			isUnmounting: false,
			isInitialized: false,
			hasDisposed: false,
			watchedCanvas: null,
			watchedDevice: null,
			deviceWatchToken: null,
		}
	},
	computed: {
		hideChrome() {
			return new URL( window.location.href ).searchParams.has( 'noUI' )
		},
		isHomeRoute() {
			const pathname = this.$router?.path ?? ( typeof window !== 'undefined' ? window.location?.pathname : '' )
			return pathname === '/'
		},
		docsUrl() {
			return this.demo && DEMO_DOCS[this.demo.id] ? `${DOCS_URL}${DEMO_DOCS[this.demo.id]}` : ''
		},
	},
	async mounted() {
		const id = this.$router.params.id
		const demo = resolveDemoMeta( id )
		if ( !demo?.load ) {
			this.markNotFoundMeta()
			const detail = id ? `No demo module registered for "${id}"` : 'No demo module registered for this route.'
			this.presentFailure( 'load', new Error( detail ) )
			return
		}

		if ( !this.isHomeRoute && demo.id !== id && this.$router?.replace ) {
			const search = typeof window !== 'undefined' ? window.location?.search || '' : ''
			const hash = typeof window !== 'undefined' ? window.location?.hash || '' : ''
			this.$router.replace( `/examples/${demo.id}${search}${hash}` )
			return
		}

		this.demo = demo
		const sourcePath = demo.sourcePath || `demo/src/demos/${demo.sourceFile}`
		this.codeUrl = `https://github.com/Makio64/makio-meshline/blob/main/${sourcePath}`
		this.updateDocumentMeta( demo )

		let module
		try {
			module = await demo.load()
		} catch ( error ) {
			this.presentFailure( 'load', error )
			return
		}
		if ( this.isUnmounting ) return

		const previous = previousInit
		let settled
		previousInit = new Promise( resolve => { settled = resolve } )
		if ( import.meta.hot ) import.meta.hot.data.previousInit = previousInit
		try {
			await previous
			if ( this.isUnmounting ) return
			// Opt out of Vue reactivity: Three.js caches geometries/materials in internal
			// WeakMaps, and a deep-reactive demo would double-insert raw+proxy versions.
			const Demo = module.default
			if ( typeof Demo !== 'function' ) throw new Error( `Demo "${demo.id}" must export a class` )
			this.example = markRaw( new Demo() )
			// Only from here is a global error this demo's: before, it most likely came from the demo being left.
			this.installGlobalFailureSignals()
			stage3d.initializing = true
			try {
				await this.example.init()
			} finally {
				stage3d.initializing = false
			}
			if ( this.hasDisposed ) return
			this.isInitialized = true
			this.bindRendererFailureSignals()
			const { update, onResize } = this.example
			if ( update ) stage3d.listen( stage.onUpdate, update )
			if ( onResize ) stage3d.listen( stage.onResize, onResize )
		} catch ( error ) {
			this.presentFailure( 'init', error )
			return
		} finally {
			// Left or failed while init() awaited: clear what it added since, before the next demo starts.
			if ( this.hasDisposed ) this.clearStage()
			settled()
		}

		this.text = this.example.text || ''
		contentLoaded.value = true
		this.transitionIn()
	},
	beforeUnmount() {
		this.isUnmounting = true
		this.removeGlobalFailureSignals()
		this.removeRendererFailureSignals()
		this.disposeExample()
	},
	methods: {
		markNotFoundMeta() {
			if ( typeof document === 'undefined' ) return
			document.title = 'Page Not Found — Makio MeshLine Demos'
			let robots = document.querySelector( 'meta[name="robots"]' )
			if ( !robots && document.head ) {
				robots = document.createElement( 'meta' )
				robots.setAttribute( 'name', 'robots' )
				document.head.appendChild( robots )
			}
			robots?.setAttribute( 'content', 'noindex, nofollow' )
			document.querySelector( 'link[rel="canonical"]' )?.remove()
			document.querySelector( 'meta[property="og:url"]' )?.remove()
		},
		updateDocumentMeta( demo ) {
			if ( typeof document === 'undefined' || !demo ) return
			const isHome = this.isHomeRoute
			const pageTitle = isHome ? HOME_META.title : `${demo.title} — Makio MeshLine (${demo.subtitle})`
			const description = isHome ? HOME_META.description : `${demo.blurb} Interactive Three.js WebGPU & TSL example built with Makio MeshLine.`
			const canonicalUrl = isHome ? HOME_META.url : `${SITE_URL}/examples/${demo.id}`
			document.title = pageTitle
			const ensureMeta = ( selector, keyAttr, keyValue, attr, value ) => {
				let el = document.querySelector( selector )
				if ( !el && document.head ) {
					el = document.createElement( 'meta' )
					el.setAttribute( keyAttr, keyValue )
					document.head.appendChild( el )
				}
				el?.setAttribute( attr, value )
			}
			ensureMeta( 'meta[name="robots"]', 'name', 'robots', 'content', 'index, follow, max-image-preview:large' )
			ensureMeta( 'meta[name="description"]', 'name', 'description', 'content', description )
			ensureMeta( 'meta[property="og:title"]', 'property', 'og:title', 'content', pageTitle )
			ensureMeta( 'meta[property="og:description"]', 'property', 'og:description', 'content', description )
			ensureMeta( 'meta[property="og:url"]', 'property', 'og:url', 'content', canonicalUrl )
			ensureMeta( 'meta[name="twitter:title"]', 'name', 'twitter:title', 'content', pageTitle )
			ensureMeta( 'meta[name="twitter:description"]', 'name', 'twitter:description', 'content', description )
			let canonical = document.querySelector( 'link[rel="canonical"]' )
			if ( !canonical && document.head ) {
				canonical = document.createElement( 'link' )
				canonical.setAttribute( 'rel', 'canonical' )
				document.head.appendChild( canonical )
			}
			canonical?.setAttribute( 'href', canonicalUrl )
			const schemaElement = document.querySelector( '#demo-structured-data' )
			if ( schemaElement ) {
				const schema = JSON.parse( schemaElement.textContent )
				const application = schema['@graph'].find( node => node['@type'] === 'WebApplication' )
				Object.assign( application, {
					name: isHome ? HOME_META.schemaName : pageTitle,
					description: isHome ? HOME_META.schemaDescription : description,
					url: canonicalUrl,
				} )
				schemaElement.textContent = JSON.stringify( schema ).replace( /</g, '\\u003c' )
			}
		},
		installGlobalFailureSignals() {
			window.addEventListener( 'error', this.onWindowError )
			window.addEventListener( 'unhandledrejection', this.onUnhandledRejection )
		},
		removeGlobalFailureSignals() {
			window.removeEventListener( 'error', this.onWindowError )
			window.removeEventListener( 'unhandledrejection', this.onUnhandledRejection )
		},
		bindRendererFailureSignals() {
			this.removeRendererFailureSignals()

			this.watchedCanvas = stage3d.renderer?.domElement || null
			this.watchedCanvas?.addEventListener( 'webglcontextlost', this.onWebGLContextLost )

			this.watchedDevice = stage3d.renderer?.backend?.device || null
			this.watchedDevice?.addEventListener?.( 'uncapturederror', this.onGPUUncapturedError )

			if ( this.watchedDevice?.lost ) {
				const token = {}
				this.deviceWatchToken = token
				this.watchedDevice.lost.then( info => {
					if ( this.deviceWatchToken !== token || this.isUnmounting || info?.reason === 'destroyed' ) return
					const reason = info?.message || info?.reason || 'The GPU device was lost.'
					this.presentFailure( 'render', new Error( reason ) )
				} )
			}
		},
		removeRendererFailureSignals() {
			this.watchedCanvas?.removeEventListener( 'webglcontextlost', this.onWebGLContextLost )
			this.watchedDevice?.removeEventListener?.( 'uncapturederror', this.onGPUUncapturedError )
			this.watchedCanvas = null
			this.watchedDevice = null
			this.deviceWatchToken = null
		},
		onWindowError( event ) {
			const error = event.error || event.message || 'A required demo asset failed to load.'
			this.presentFailure( this.isInitialized ? 'render' : 'init', error )
		},
		onUnhandledRejection( event ) {
			this.presentFailure( this.isInitialized ? 'render' : 'init', event.reason || 'An asynchronous demo task failed.' )
		},
		onWebGLContextLost( event ) {
			event.preventDefault()
			this.presentFailure( 'render', new Error( 'The WebGL rendering context was lost.' ) )
		},
		onGPUUncapturedError( event ) {
			this.presentFailure( 'render', event.error || new Error( 'The GPU reported an uncaptured validation error.' ) )
		},
		presentFailure( phase, error ) {
			if ( this.isUnmounting || this.failure ) return

			console.error( `[meshline demo] ${phase} failure`, error )
			this.failure = describeDemoFailure( phase, error, stage3d.backend )
			this.text = ''
			contentLoaded.value = true
			this.removeRendererFailureSignals()
			this.disposeExample()
		},
		disposeExample() {
			if ( !this.example || this.hasDisposed ) return
			this.hasDisposed = true
			this.isInitialized = false
			try {
				this.example.dispose?.()
			} catch ( error ) {
				console.error( '[meshline demo] Failed to dispose the demo:', error )
			}
			this.clearStage()
		},
		// Logs instead of throwing, so the finally in mounted() still lets the next demo start.
		clearStage() {
			try {
				stage3d.clearDemo()
			} catch ( error ) {
				console.error( '[meshline demo] Failed to clear the demo:', error )
			}
		},
		reloadDemo() {
			window.location.reload()
		},
		openExamples() {
			if ( this.hideChrome ) {
				window.location.assign( '/examples/basic' )
				return
			}
			menuOpen.value = true
		},
		transitionIn() {
			this.example?.show?.()
		},
		transitionOut( cb ) {
			if ( this.example?.hide ) this.example.hide( cb )
			else cb?.()
		},
	},
}
</script>

<style lang="stylus" scoped>
.ExampleView
	.title
		font-size 3rem
	.subtitle
		font-size 1.5rem
	.instruction
		user-select none
		pointer-events none

.ExampleMeta
	position fixed
	width 1px
	height 1px
	padding 0
	margin -1px
	overflow hidden
	clip-path inset(50%)
	white-space nowrap
	border 0
	pointer-events none

.DemoFailure
	position fixed
	inset 0
	z-index 2000
	box-sizing border-box
	display grid
	place-items center
	padding calc(72px + var(--sait, 0px)) calc(18px + var(--sair, 0px)) calc(72px + var(--saib, 0px)) calc(18px + var(--sail, 0px))
	overflow auto
	background radial-gradient(circle at 50% 35%, rgba(24, 38, 58, 0.96), rgba(3, 6, 12, 0.98) 72%)
	color #f8fafc
	text-align left

.DemoFailure__card
	box-sizing border-box
	width unquote('min(100%, 620px)')
	padding clamp(22px, 5vw, 38px)
	border 1px solid rgba(148, 163, 184, 0.22)
	border-radius 20px
	background rgba(7, 12, 22, 0.82)
	box-shadow 0 28px 90px rgba(0, 0, 0, 0.42)
	backdrop-filter blur(16px)

	h1
		margin 8px 0 12px
		font-size clamp(26px, 5vw, 42px)
		line-height 1.05
		letter-spacing -0.035em

	ul
		margin 18px 0
		padding-left 20px
		color rgba(226, 232, 240, 0.78)
		font-size 14px
		line-height 1.55

	li + li
		margin-top 7px

	details
		margin-top 18px
		padding 11px 13px
		border 1px solid rgba(148, 163, 184, 0.15)
		border-radius 10px
		background rgba(15, 23, 42, 0.58)
		color rgba(226, 232, 240, 0.7)
		font-size 12px

	summary
		cursor pointer
		font-weight 650

	code
		display block
		margin-top 10px
		font-family 'Roboto Mono', monospace
		line-height 1.5
		overflow-wrap anywhere

.DemoFailure__eyebrow
	display block
	color #7dd3fc
	font-size 11px
	font-weight 750
	letter-spacing 0.13em
	text-transform uppercase

.DemoFailure__summary
	margin 0
	color rgba(241, 245, 249, 0.84)
	font-size clamp(15px, 2vw, 17px)
	line-height 1.5

.DemoFailure__about
	margin 0 0 10px
	color rgba(226, 232, 240, 0.72)
	font-size 13px
	line-height 1.5

.DemoFailure__actions
	display flex
	flex-wrap wrap
	gap 10px
	margin-top 22px

	button,
	a
		display inline-flex
		align-items center
		min-height 42px
		padding 0 17px
		border 1px solid rgba(125, 211, 252, 0.45)
		border-radius 11px
		background #e0f2fe
		color #082f49
		font 700 13px/1 system-ui, sans-serif
		text-decoration none
		cursor pointer

		&.secondary
			background rgba(30, 41, 59, 0.65)
			color #e2e8f0
			border-color rgba(148, 163, 184, 0.28)

		&:focus-visible
			outline 2px solid #38bdf8
			outline-offset 3px
</style>
