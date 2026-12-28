import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import config, { getCanonicalUrl, getRobotsValue } from '../docs/.vitepress/config.js'

const root = new URL( '../', import.meta.url ).pathname
const read = path => readFile( join( root, path ), 'utf8' )

test( 'docs config enables cleanUrls and generates extensionless canonical URLs', () => {
	assert.equal( config.cleanUrls, true )
	assert.equal( getCanonicalUrl( 'index.md' ), 'https://meshline.makio.io/' )
	assert.equal( getCanonicalUrl( 'guide.md' ), 'https://meshline.makio.io/guide' )
	assert.equal( getCanonicalUrl( 'examples/basic.md' ), 'https://meshline.makio.io/examples/basic' )
	assert.equal( getCanonicalUrl( 'examples/index.md' ), 'https://meshline.makio.io/examples/' )
} )

test( 'docs transformHead emits canonical, og:url, and JSON-LD only on indexable pages', () => {
	const indexHead = config.transformHead( {
		title: 'Makio MeshLine',
		pageData: { relativePath: 'guide.md', frontmatter: {}, isNotFound: false },
	} )
	assert.equal( getRobotsValue( { frontmatter: {}, isNotFound: false } ), 'index, follow, max-image-preview:large' )
	assert.ok( indexHead.some( ( [tag, attrs] ) => tag === 'link' && attrs.rel === 'canonical' && attrs.href === 'https://meshline.makio.io/guide' ) )
	assert.ok( indexHead.some( ( [tag, attrs] ) => tag === 'meta' && attrs.property === 'og:url' && attrs.content === 'https://meshline.makio.io/guide' ) )
	assert.ok( indexHead.some( ( [tag, attrs] ) => tag === 'script' && attrs.type === 'application/ld+json' ) )

	for ( const pageData of [
		{ relativePath: '404.md', frontmatter: {}, isNotFound: true },
		{ relativePath: 'drafts/threejs-wide-lines.md', frontmatter: { noindex: true }, isNotFound: false },
	] ) {
		const excludedHead = config.transformHead( { title: 'Excluded', pageData } )
		assert.ok( excludedHead.some( ( [tag, attrs] ) => tag === 'meta' && attrs.name === 'robots' && attrs.content === 'noindex, nofollow' ) )
		assert.equal( excludedHead.some( ( [tag, attrs] ) => tag === 'link' && attrs.rel === 'canonical' ), false )
		assert.equal( excludedHead.some( ( [tag, attrs] ) => tag === 'meta' && attrs.property === 'og:url' ), false )
		assert.equal( excludedHead.some( ( [tag, attrs] ) => tag === 'script' && attrs.type === 'application/ld+json' ), false )
	}
} )

test( 'no docs links across READMEs, llms files, docs markdown, or demo sources keep .html suffixes', async () => {
	const files = [
		'README.md',
		'src/README.md',
		'src/llms-full.txt',
		'docs/public/llms-full.txt',
		'docs/public/llms.txt',
		'demo/public/llms-full.txt',
		'demo/public/llms.txt',
	]
	for ( const entry of await readdir( join( root, 'docs' ), { recursive: true } ) ) {
		if ( !entry.endsWith( '.md' ) || entry.startsWith( 'node_modules' ) ) continue
		files.push( `docs/${entry}` )
	}
	for ( const entry of await readdir( join( root, 'demo/src' ), { recursive: true } ) ) {
		if ( !/\.(js|vue)$/.test( entry ) ) continue
		files.push( `demo/src/${entry}` )
	}

	const htmlDocLink = /https:\/\/meshline\.makio\.io\/[^\s)"'`>#]*\.html\b/
	for ( const file of files ) {
		const content = await read( file )
		assert.doesNotMatch( content, htmlDocLink, `${file} must use clean meshline.makio.io URLs without .html` )
	}
} )
