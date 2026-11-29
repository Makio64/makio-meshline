import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import demoSeo from '../demo/seo.js'
import { demoCatalog } from '../demo/src/demoCatalog.js'

const SITE_URL = 'https://meshline-demo.makio.io'
const template = await readFile( new URL( '../demo/index.html', import.meta.url ), 'utf8' )
const rootHtml = template.replace( '/src/main.js', '/assets/app-test.js' )
const jsonLd = html => JSON.parse( html.match( /<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/ )[1] )
const applicationScripts = html => [...html.matchAll( /<script\b[^>]*>[\s\S]*?<\/script>/g )].map( match => match[0] ).filter( script => !script.includes( 'application/ld+json' ) )

function generatePages( catalog = demoCatalog ) {
	const assets = new Map()
	const bundle = { 'index.html': { source: rootHtml } }
	demoSeo( catalog ).generateBundle.handler.call( {
		emitFile: asset => {
			assert.equal( asset.type, 'asset' )
			assert.ok( !assets.has( asset.fileName ), `duplicate output ${asset.fileName}` )
			assets.set( asset.fileName, asset.source )
		},
		error: message => { throw new Error( message ) },
	}, {}, bundle )
	return { assets, indexHtml: bundle['index.html'].source }
}

test( 'homepage retains canonical metadata and includes crawlable links to every visible demo', () => {
	const { indexHtml } = generatePages()
	assert.ok( indexHtml.includes( `<link rel="canonical" href="${SITE_URL}/">` ) )
	assert.ok( indexHtml.includes( `<meta property="og:url" content="${SITE_URL}/">` ) )
	assert.ok( indexHtml.includes( '<main class="SeoFallback"><h1>Makio MeshLine Interactive Demos</h1>' ) )
	assert.equal( jsonLd( indexHtml )['@graph'].find( node => node['@type'] === 'WebApplication' ).url, `${SITE_URL}/` )

	for ( const demo of demoCatalog.filter( item => !item.hidden ) ) {
		assert.ok( indexHtml.includes( `href="/examples/${demo.id}"` ), `homepage links to ${demo.id}` )
	}
} )

test( 'every canonical demo has static metadata and fallback HTML under _pages without duplicate html/alias pages', () => {
	const { assets } = generatePages()
	// 1 static HTML under _pages/ per demo + 404.html + _redirects + sitemap.xml
	assert.equal( assets.size, demoCatalog.length + 3 )

	for ( const demo of demoCatalog ) {
		const html = assets.get( `_pages/examples/${demo.id}.html` )
		assert.ok( html, `missing _pages/examples/${demo.id}.html` )
		assert.equal( assets.has( `examples/${demo.id}.html` ), false, `unexpected duplicate examples/${demo.id}.html` )
		assert.equal( assets.has( `examples/${demo.id}/index.html` ), false, `unexpected directory index examples/${demo.id}/index.html` )

		const url = `${SITE_URL}/examples/${demo.id}`
		assert.ok( html.includes( `<link rel="canonical" href="${url}">` ), demo.id )
		assert.ok( html.includes( `<meta property="og:url" content="${url}">` ), demo.id )
		assert.ok( html.includes( '<main class="SeoFallback">' ), demo.id )
		assert.ok( html.includes( `<h1>${demo.title.replace( /&/g, '&amp;' )}</h1>` ), demo.id )
		assert.ok( html.includes( 'Read documentation' ), demo.id )
		assert.ok( html.includes( 'View source on GitHub' ), demo.id )
		assert.ok( html.includes( 'aria-label="More Makio MeshLine demos"' ), demo.id )

		const graph = jsonLd( html )['@graph']
		const application = graph.find( node => node['@type'] === 'WebApplication' )
		assert.equal( application.url, url )
		assert.equal( application.name, `${demo.title} — Makio MeshLine (${demo.subtitle})` )
		assert.equal( application.description, `${demo.blurb} Interactive Three.js WebGPU & TSL example built with Makio MeshLine.` )
		assert.equal( graph.find( node => node['@type'] === 'WebSite' ).url, `${SITE_URL}/` )

		for ( const alias of demo.aliases || [] ) {
			assert.equal( assets.has( `examples/${alias}.html` ), false )
			assert.equal( assets.has( `examples/${alias}/index.html` ), false )
		}
	}
} )

test( 'the demo sitemap includes each visible canonical route and excludes aliases and hidden demos', () => {
	const sitemap = generatePages().assets.get( 'sitemap.xml' )
	const urls = [...sitemap.matchAll( /<loc>(.*?)<\/loc>/g )].map( match => match[1] )
	assert.deepEqual( urls, [`${SITE_URL}/`, ...demoCatalog.filter( demo => !demo.hidden ).map( demo => `${SITE_URL}/examples/${demo.id}` )] )
	assert.equal( new Set( urls ).size, urls.length )
	for ( const demo of demoCatalog ) {
		if ( demo.hidden ) assert.ok( !urls.includes( `${SITE_URL}/examples/${demo.id}` ) )
		for ( const alias of demo.aliases || [] ) assert.ok( !urls.includes( `${SITE_URL}/examples/${alias}` ) )
	}
} )

test( '404.html is noindex without canonical or structured data, and _redirects 301s aliases and .html routes without a 200 catch-all', () => {
	const { assets } = generatePages()
	const notFound = assets.get( '404.html' )
	assert.ok( notFound.includes( '<meta name="robots" content="noindex, nofollow">' ) )
	assert.equal( notFound.includes( 'rel="canonical"' ), false )
	assert.equal( notFound.includes( 'og:url' ), false )
	assert.equal( notFound.includes( 'application/ld+json' ), false )
	assert.ok( notFound.includes( '<h1>Page not found</h1>' ) )

	const redirects = assets.get( '_redirects' )
	const lines = redirects.trim().split( '\n' )
	assert.ok( lines.includes( '/sandbox /examples/sandbox 301' ) )
	assert.ok( lines.includes( '/sandbox.html /examples/sandbox 301' ) )
	assert.ok( !lines.some( line => line.includes( '*' ) ), 'no wildcard SPA catch-all allowed in _redirects' )
	for ( const demo of demoCatalog ) {
		assert.ok( lines.includes( `/examples/${demo.id} /_pages/examples/${demo.id}.html 200!` ), `${demo.id} 200! rewrite` )
		assert.ok( lines.includes( `/examples/${demo.id}/ /examples/${demo.id} 301` ), `${demo.id} trailing-slash 301` )
		assert.ok( lines.includes( `/examples/${demo.id}.html /examples/${demo.id} 301` ), demo.id )
		for ( const alias of demo.aliases || [] ) {
			assert.ok( lines.includes( `/examples/${alias} /examples/${demo.id} 301` ), alias )
			assert.ok( lines.includes( `/examples/${alias}/ /examples/${demo.id} 301` ), `${alias}/` )
			assert.ok( lines.includes( `/examples/${alias}.html /examples/${demo.id} 301` ), `${alias}.html` )
		}
	}
} )

test( 'demo metadata escapes HTML and JSON-LD without changing application scripts', () => {
	const demo = {
		id: 'escape-fixture',
		title: 'A & "B" <C> \'$&\' </script>',
		subtitle: 'escaped <title>',
		blurb: 'A "quoted" & <tag> description.',
	}
	const html = generatePages( [demo] ).assets.get( `_pages/examples/${demo.id}.html` )
	assert.ok( html.includes( '<title>A &amp; &quot;B&quot; &lt;C&gt; &#39;$&amp;&#39; &lt;/script&gt;' ) )
	assert.ok( html.includes( 'content="A &quot;quoted&quot; &amp; &lt;tag&gt; description.' ) )
	assert.ok( html.includes( '<h1>A &amp; &quot;B&quot; &lt;C&gt; &#39;$&amp;&#39; &lt;/script&gt;</h1>' ) )
	assert.equal( jsonLd( html )['@graph'].find( node => node['@type'] === 'WebApplication' ).name, `${demo.title} — Makio MeshLine (${demo.subtitle})` )
	assert.deepEqual( applicationScripts( html ), applicationScripts( rootHtml ) )
	assert.equal( ( html.match( /<script\b/g ) || [] ).length, ( rootHtml.match( /<script\b/g ) || [] ).length )
	assert.ok( html.includes( 'https://meshline.makio.io/og-image.png' ) )
} )

test( 'ExampleView preserves homepage canonical on / and marks unknown routes noindex instead of falling back to basic', async () => {
	const source = await readFile( new URL( '../demo/src/ExampleView.vue', import.meta.url ), 'utf8' )
	assert.match( source, /const demo = resolveDemoMeta\( id \)\n/ )
	assert.doesNotMatch( source, /resolveDemoMeta\( id \) \|\| resolveDemoMeta\( 'basic' \)/ )
	assert.match( source, /markNotFoundMeta\(\)/ )
	assert.match( source, /noindex, nofollow/ )
	assert.match( source, /isHomeRoute/ )
	assert.match( source, /HOME_META/ )
} )
