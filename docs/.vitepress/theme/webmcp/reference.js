// llms-full.txt as a tool result: the whole reference, or one of its sections.
// Pure and dependency-free, so the docs site and the demo site share one reader;
// `demo/src/webmcp/reference.js` is a copy of this file (test/demo-webmcp.test.js
// keeps the two identical).

export function readReference( source, { url, section } = {} ) {
	const text = String( source )
	const lines = text.split( '\n' )
	const headings = []
	let inCode = false
	lines.forEach( ( line, index ) => {
		if ( /^\s*(`{3,}|~{3,})/.test( line ) ) inCode = !inCode
		const match = !inCode && line.match( /^(#{2,3})\s+(.+)$/ )
		if ( match ) headings.push( { level: match[1].length, text: match[2].trim(), line: index } )
	} )
	const sections = headings.filter( heading => heading.level === 2 ).map( heading => heading.text )
	const trimmed = String( section ?? '' ).trim()
	if ( !trimmed ) return { url, sections, text }

	// "7", "7. Recipes", "recipes" and "Picking" all name a heading.
	const plain = value => value.toLowerCase().replace( /^\d+(?:\.\d+)*\.?\s+/, '' ).trim()
	const lower = trimmed.toLowerCase()
	const number = lower.match( /^\d+(?:\.\d+)*/ )?.[0]
	const heading = headings.find( item => plain( item.text ) === plain( lower ) )
		|| ( number && headings.find( item => item.text.match( /^\d+(?:\.\d+)*/ )?.[0] === number ) )
		|| headings.find( item => plain( item.text ).includes( plain( lower ) ) )
	// Not found: list the recipes too, so the agent can pick one by name.
	if ( !heading ) return { url, error: `No section "${section}" in llms-full.txt.`, sections: headings.map( item => `${'  '.repeat( item.level - 2 )}${item.text}` ) }
	const next = headings.find( item => item.line > heading.line && item.level <= heading.level )
	return { url, section: heading.text, text: lines.slice( heading.line, next ? next.line : lines.length ).join( '\n' ).trim() }
}
