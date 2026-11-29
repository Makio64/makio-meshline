import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import test from 'node:test'

import { parseDocPage } from '../docs/.vitepress/theme/webmcp/markdown.js'

const root = new URL( '../', import.meta.url ).pathname

// VitePress puts "_" before a slug that starts with a digit: "## 9. Dynamic Updates" is #_9-dynamic-updates.
test( 'docs: every link to a docs heading finds that heading', async () => {
	const files = []
	for ( const dir of ['', 'examples'] ) {
		for ( const name of await readdir( join( root, 'docs', dir ) ) ) if ( name.endsWith( '.md' ) ) files.push( posix.join( dir, name ) )
	}
	const sources = new Map()
	for ( const file of files ) sources.set( file, await readFile( join( root, 'docs', file ), 'utf8' ) )
	const slugs = new Map( files.map( file => [file, new Set( parseDocPage( sources.get( file ), { relativePath: file } ).headings.map( heading => heading.slug ) )] ) )

	const broken = []
	for ( const file of files ) {
		let inCode = false
		sources.get( file ).split( '\n' ).forEach( ( line, index ) => {
			if ( /^\s*(`{3,}|~{3,})/.test( line ) ) inCode = !inCode
			if ( inCode ) return
			for ( const match of line.matchAll( /\]\(([^)\s]*#[^)\s]+)\)|href="([^"]*#[^"]+)"/g ) ) {
				const link = match[1] || match[2]
				if ( /^[a-z]+:/i.test( link ) ) continue // other sites, the demo site included
				const [path, anchor] = link.split( '#' )
				const page = !path ? file : path.startsWith( '/' )
					? `${path.slice( 1 ).replace( /\.(md|html)$/, '' )}.md`
					: `${posix.normalize( posix.join( posix.dirname( file ), path ) ).replace( /\.(md|html)$/, '' )}.md`
				if ( !slugs.get( page )?.has( decodeURIComponent( anchor ) ) ) broken.push( `docs/${file}:${index + 1} ${link}` )
			}
		} )
	}
	assert.deepEqual( broken, [], 'each anchor must match a heading slug on its page' )
} )
