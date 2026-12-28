<template>
	<div class="view">
		<TinyRouter v-if="basicLoaded" :routes="routes" :redirects="redirects" />
		<BurgerButton v-if="!hideMenu" color="white" spacing="10" />
		<AsyncMenuFullscreen v-if="( menuReady || menuOpen ) && !hideMenu" />
	</div>
</template>

<script>
import { engine } from 'animejs'
import { defineAsyncComponent, markRaw } from 'vue'
import { TinyRouter } from 'vue-tiny-router'
import { loadTranslations } from 'vue-tiny-translation'

import { resolveDemoMeta } from '@/demoMeta'
import stage3d from '@/makio/three/stage3d'
import { finishFastStart, firstCompleteFrame, installFastStart } from '@/standalone/fastStart'
import { adoptLoader } from '@/standalone/loader'
import { contentLoaded, menuOpen } from '@/store'

import { detectLang } from './makio/utils/detect'
engine.timeUnit = 's'

// Kick off device warm-up, translations, ExampleView chunk and the initial demo chunk in parallel at boot.
let loader = { set() {}, leave() {} }
let translationsPromise = null
if ( typeof window !== 'undefined' ) {
	const loaderElement = document.getElementById( 'standalone-loader' )
	if ( new URL( location.href ).searchParams.has( 'noUI' ) ) {
		loaderElement?.remove()
	} else {
		loader = adoptLoader( loaderElement )
	}
	installFastStart( { onProgress: loader.set } )
	stage3d.warm().catch( () => {} )

	translationsPromise = loadTranslations( '/translations/' + detectLang( ['en', 'fr'] ) + '.json' )
	const pathname = window.location.pathname
	let initialId = null
	if ( pathname === '/' ) initialId = 'basic'
	else if ( pathname === '/sandbox' ) initialId = 'sandbox'
	else if ( pathname.startsWith( '/examples/' ) ) initialId = pathname.slice( '/examples/'.length ).split( '/' )[0]
	if ( initialId ) {
		resolveDemoMeta( initialId )?.load?.()?.catch( () => {} )
	}
}

const exampleViewPromise = import( '@/ExampleView' )
// A first import or fetch that fails would leave the loader up for good: index.html reloads once, then says so.
exampleViewPromise.catch( () => window.__bootFailed?.() )
const ExampleView = markRaw( defineAsyncComponent( () => exampleViewPromise ) )
const AsyncMenuFullscreen = markRaw( defineAsyncComponent( () => import( '@/components/ui/MenuFullscreen.vue' ) ) )

const VISITED_KEY = 'meshline-demo-visited'

// True only the first time this browser opens the demo site.
const isFirstVisit = () => {
	try {
		if ( localStorage.getItem( VISITED_KEY ) ) return false
		localStorage.setItem( VISITED_KEY, '1' )
		return true
	} catch {
		return false
	}
}

export default {
	name: 'App',
	data() {
		return {
			basicLoaded: false,
			menuReady: false,
			initialBootDone: false,
			// `/` redirects to the first demo; deep links skip the welcome gallery.
			landedOnRoot: window.location.pathname === '/',
		}
	},
	watch: {
		async contentLoaded( loaded ) {
			if ( !loaded ) return
			if ( !this.initialBootDone ) {
				this.initialBootDone = true
				await this.$nextTick()
				if ( stage3d.renderer && !document.querySelector( '.DemoFailure' ) ) {
					await firstCompleteFrame( stage3d.renderer, { render: stage3d.update, scene: stage3d.scene } )
				} else {
					finishFastStart()
				}
				document.documentElement.dataset.ready = ''
				loader.leave()
				this.menuReady = true
			}
			if ( this.landedOnRoot && !this.hideMenu && isFirstVisit() ) menuOpen.value = true
		},
	},
	computed: {
		hideMenu() {
			return new URL( location.href ).searchParams.has( 'noUI' )
		},
		menuOpen() {
			return menuOpen.value
		},
		routes() {
			return [
				{
					path: '/examples/:id',
					component: ExampleView,
				},
			]
		},
		redirects() {
			return {
				'/': '/examples/basic',
				'/sandbox': '/examples/sandbox',
			}
		},
		contentLoaded() {
			return contentLoaded.value
		},
	},
	async mounted() {
		// WebMCP: in-browser AI agents can list, open, read and drive the demos (not in docs embeds)
		if ( window.top === window && ( document.modelContext || navigator.modelContext ) ) {
			const ready = import( '@/webmcp/index.js' ).then( ( { setupWebMcp } ) => setupWebMcp() )
				.catch( error => console.warn( '[WebMCP] the demo tools did not load:', error ) )
			// The tools register once that chunk has loaded: tell the browser to wait for them.
			try {
				Promise.resolve( document.modelContext?.waitForToolsUntil?.( ready ) )
					.catch( error => console.warn( '[WebMCP] waitForToolsUntil failed:', error ) )
			} catch ( error ) {
				console.warn( '[WebMCP] waitForToolsUntil failed:', error )
			}
		}
		try {
			await ( translationsPromise ?? loadTranslations( '/translations/' + detectLang( ['en', 'fr'] ) + '.json' ) )
		} catch {
			window.__bootFailed?.()
			return
		}
		this.basicLoaded = true
	},
	components: {
		AsyncMenuFullscreen,
		TinyRouter,
	},
}
</script>

<style lang="stylus">

:root {
	// Safe Area Inset sent by Webview Custom Code (Android & iOS)
  --webviewt: var(--android-safe-area-inset-top, var(--ios-safe-area-inset-top))
  --webviewb: var(--android-safe-area-inset-bottom, var(--ios-safe-area-inset-bottom))
  --webviewl: var(--android-safe-area-inset-left, var(--ios-safe-area-inset-left))
  --webviewr: var(--android-safe-area-inset-right, var(--ios-safe-area-inset-right))

  --sait: var(--webviewt, env(safe-area-inset-top))
  --saib: var(--webviewb, env(safe-area-inset-bottom))
  --sail: var(--webviewl, env(safe-area-inset-left))
  --sair: var(--webviewr, env(safe-area-inset-right))
}

body, html, #app
	// user-select none
	height 100%
	min-height 100%
	margin 0
	padding 0
	overflow hidden
	scroll-behavior smooth
	@media screen and (prefers-reduced-motion: reduce)
		scroll-behavior: auto

html
	touch-action none // Disable Pinch Zoom
	-webkit-font-smoothing antialiased
	-moz-osx-font-smoothing grayscale
	text-align center
	background #000
	font-family 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif

	.view
		color #fff
		display flex
		min-height 100%
		flex-direction column
		justify-content center
		align-items center

	.loader
		user-select none
		pointer-events none
		position absolute
		z-index 10000
		top calc(50% - 37px)
		left calc(50% - 37px)
		transition all 1.5s ease
		&.hide
			transform scale(1.2)
			opacity 0

	.three
		position absolute
		inset 0
		z-index -1
</style>
