import { DEMO_DOCS, demoCatalog, demoSections } from './src/demoCatalog.js'

const SITE_URL = 'https://meshline-demo.makio.io'
const DOCS_URL = 'https://meshline.makio.io'
const REPO_URL = 'https://github.com/Makio64/makio-meshline'

const escapeHtml = value => String( value ).replace( /[&<>"']/g, character => ( {
	'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
} )[character] )

const visibleDemos = catalog => catalog.filter( demo => !demo.hidden )

const injectAppBody = ( html, body ) => html.replace( /<div id="app"><\/div>/, () => `<div id="app">${body}</div>` )

function createHomeBody( catalog ) {
	const visible = visibleDemos( catalog )
	const grouped = demoSections
		.map( section => ( {
			section,
			demos: visible.filter( demo => demo.section === section.id ),
		} ) )
		.filter( group => group.demos.length > 0 )
	const listedIds = new Set( grouped.flatMap( group => group.demos.map( demo => demo.id ) ) )
	const ungrouped = visible.filter( demo => !listedIds.has( demo.id ) )

	const renderList = demos => `<ul>${demos.map( demo => `<li><a href="/examples/${escapeHtml( demo.id )}">${escapeHtml( demo.title )}</a> — ${escapeHtml( demo.subtitle )}: ${escapeHtml( demo.blurb )}</li>` ).join( '' )}</ul>`

	const sectionsHtml = grouped.map( ( { section, demos } ) => `<section aria-labelledby="section-${escapeHtml( section.id )}"><h2 id="section-${escapeHtml( section.id )}">${escapeHtml( section.title )}</h2>${renderList( demos )}</section>` ).join( '' )
	const extraHtml = ungrouped.length ? `<section aria-label="More demos">${renderList( ungrouped )}</section>` : ''

	return `<main class="SeoFallback"><h1>Makio MeshLine Interactive Demos</h1><p>Interactive Three.js WebGPU and WebGL2 examples for Makio MeshLine: wide lines, 3D road surfaces, synoptic isobar contours, GPU instancing, compute fur and trails, and TSL shaders.</p><p class="SeoFallback__links"><a href="${DOCS_URL}/">Documentation</a> <a href="${REPO_URL}">GitHub</a></p>${sectionsHtml}${extraHtml}</main>`
}

function createDemoBody( demo, catalog ) {
	const docPath = DEMO_DOCS[demo.id]
	const docUrl = docPath ? `${DOCS_URL}${docPath}` : `${DOCS_URL}/`
	const sourcePath = demo.sourcePath || ( demo.sourceFile ? `demo/src/demos/${demo.sourceFile}` : '' )
	const sourceUrl = sourcePath ? `${REPO_URL}/blob/main/${sourcePath}` : REPO_URL
	const apisHtml = demo.apis?.length
		? `<p>APIs: ${demo.apis.map( api => `<code>${escapeHtml( api )}</code>` ).join( ', ' )}</p>`
		: ''
	const navLinks = [
		`<li><a href="/">All Demos</a></li>`,
		...visibleDemos( catalog )
			.filter( item => item.id !== demo.id )
			.map( item => `<li><a href="/examples/${escapeHtml( item.id )}">${escapeHtml( item.title )}</a></li>` ),
	].join( '' )

	return `<main class="SeoFallback"><article><h1>${escapeHtml( demo.title )}</h1><p class="SeoFallback__meta">${escapeHtml( demo.subtitle )} — Makio MeshLine interactive Three.js example</p><p>${escapeHtml( demo.blurb )}</p>${apisHtml}<p class="SeoFallback__links"><a href="${escapeHtml( docUrl )}">Read documentation</a> <a href="${escapeHtml( sourceUrl )}">View source on GitHub</a> <a href="${DOCS_URL}/">All docs</a></p></article><nav class="SeoFallback__nav" aria-label="More Makio MeshLine demos"><h2>More Demos</h2><ul>${navLinks}</ul></nav></main>`
}

function createDemoPage( html, demo, catalog ) {
	const title = `${demo.title} — Makio MeshLine (${demo.subtitle})`
	const description = `${demo.blurb} Interactive Three.js WebGPU & TSL example built with Makio MeshLine.`
	const url = `${SITE_URL}/examples/${demo.id}`
	const metadata = {
		description,
		'og:title': title,
		'og:description': description,
		'og:url': url,
		'twitter:title': title,
		'twitter:description': description,
	}

	const pageHtml = html
		.replace( /<title>[\s\S]*?<\/title>/, () => `<title>${escapeHtml( title )}</title>` )
		.replace( /<meta\b[^>]*>/g, tag => {
			const key = tag.match( /\b(?:name|property)="([^"]+)"/ )?.[1]
			return key && metadata[key]
				? tag.replace( /\bcontent="[^"]*"/, () => `content="${escapeHtml( metadata[key] )}"` )
				: tag
		} )
		.replace( /<link\b[^>]*rel="canonical"[^>]*>/, tag => tag.replace( /\bhref="[^"]*"/, () => `href="${url}"` ) )
		.replace( /(<script\b[^>]*type="application\/ld\+json"[^>]*>)([\s\S]*?)(<\/script>)/g, ( _, open, json, close ) => {
			const schema = JSON.parse( json )
			const application = schema['@graph'].find( node => node['@type'] === 'WebApplication' )
			Object.assign( application, { name: title, description, url } )
			return `${open}${JSON.stringify( schema ).replace( /</g, '\\u003c' )}${close}`
		} )

	return injectAppBody( pageHtml, createDemoBody( demo, catalog ) )
}

function create404Page() {
	return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="robots" content="noindex, nofollow">
    <title>Page Not Found — Makio MeshLine Demos</title>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0e0d0b; color: #f1efe9; font: 400 16px/1.6 system-ui, sans-serif; }
      main { max-width: 520px; padding: 32px 24px; }
      h1 { margin: 0 0 12px; font-size: 32px; line-height: 1.15; }
      p { margin: 0 0 18px; color: #9c9589; }
      nav { display: flex; gap: 16px; }
      a { color: #c6a876; }
    </style>
  </head>
  <body>
    <main>
      <h1>Page not found</h1>
      <p>The Makio MeshLine demo route you requested does not exist.</p>
      <nav aria-label="Recovery links">
        <a href="/">Browse all demos</a>
        <a href="${DOCS_URL}/">Documentation</a>
      </nav>
    </main>
  </body>
</html>
`
}

function createRedirects( catalog ) {
	const rules = [
		'/sandbox /examples/sandbox 301',
		'/sandbox.html /examples/sandbox 301',
	]
	for ( const demo of catalog ) {
		rules.push( `/examples/${demo.id} /_pages/examples/${demo.id}.html 200!` )
		rules.push( `/examples/${demo.id}/ /examples/${demo.id} 301` )
		rules.push( `/examples/${demo.id}.html /examples/${demo.id} 301` )
		for ( const alias of demo.aliases || [] ) {
			rules.push( `/examples/${alias} /examples/${demo.id} 301` )
			rules.push( `/examples/${alias}/ /examples/${demo.id} 301` )
			rules.push( `/examples/${alias}.html /examples/${demo.id} 301` )
		}
	}
	return `${rules.join( '\n' )}\n`
}

// Social crawlers and search engines receive each demo's metadata and crawlable HTML without running WebGPU or JavaScript.
export default function demoSeo( catalog = demoCatalog ) {
	return {
		name: 'meshline-demo-seo',
		apply: 'build',
		enforce: 'post',
		generateBundle: {
			order: 'post',
			handler( _, bundle ) {
				const html = bundle['index.html']?.source
				if ( typeof html !== 'string' ) this.error( 'Demo SEO requires the built index.html' )

				bundle['index.html'].source = injectAppBody( html, createHomeBody( catalog ) )

				for ( const demo of catalog ) {
					const source = createDemoPage( html, demo, catalog )
					this.emitFile( { type: 'asset', fileName: `_pages/examples/${demo.id}.html`, source } )
				}

				this.emitFile( { type: 'asset', fileName: '404.html', source: create404Page() } )
				this.emitFile( { type: 'asset', fileName: '_redirects', source: createRedirects( catalog ) } )

				const urls = [`${SITE_URL}/`, ...visibleDemos( catalog ).map( demo => `${SITE_URL}/examples/${demo.id}` )]
				this.emitFile( {
					type: 'asset',
					fileName: 'sitemap.xml',
					source: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map( url => `\t<url><loc>${escapeHtml( url )}</loc></url>` ).join( '\n' )}\n</urlset>\n`,
				} )
			},
		},
	}
}
