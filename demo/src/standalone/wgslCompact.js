/**
 * WGSL rewrites that keep every instruction and shorten the native compile on Metal and Windows
 * D3D12 (Tint -> HLSL -> DXC), extended from ultra-msdf-threejs.
 *
 * - Unused subgroup boilerplate: Three.js adds `enable subgroups;` + `@builtin( subgroup_size )`
 *   to every TSL compute shader when the device supports `subgroups`, even when unused. Stripping
 *   unused subgroup declarations avoids DXC SM 6.0 WaveGetLaneCount() setup and keeps recorded
 *   compute shaders portable across GPUs with or without `subgroups`.
 * - Entry-only privates: Three.js declares generated variables as module-scope `var<private>`.
 *   Tint emits module-scope `static` globals in HLSL (and a per-invocation struct in MSL), forcing
 *   DXC's `always_inline` + global SROA passes to analyze cross-helper alias sets. Moving variables
 *   only the entry point uses (accounting for `.swizzle` members and shadowed helper parameters or
 *   locals) turns them into plain entry-point locals.
 * - Stable helper names & canonical helper order: anonymous `fn<N>` helpers are numbered per stage
 *   and pure helper blocks in `// codes` are sorted deterministically so shared TSL helper order
 *   jitter (such as `GTAONode` across passes) never compiles duplicate shaders or misses recordings.
 * - Stable stage identifiers: `nodeUniform` and `nodeConst` counters are numbered per stage.
 */
import { WebGPUBackend } from 'three/webgpu'

//---------------------------------------------------------- TOKENIZER
// Token kinds. BAD: an unterminated block comment or a non-ASCII token, and the code stays as it is.
const END = 0
const IDENT = 1
const PUNCT = 2
const BAD = 3

// ASCII character classes: 1 whitespace, 2 identifier start, 4 identifier part.
const CLASS = new Uint8Array( 128 )
for ( const c of [9, 10, 11, 12, 13, 32] ) CLASS[c] = 1
for ( let c = 0; c < 128; c++ ) {
	if ( ( c >= 65 && c <= 90 ) || ( c >= 97 && c <= 122 ) || c === 95 ) CLASS[c] = 2 | 4
	else if ( c >= 48 && c <= 57 ) CLASS[c] = 4
}
const UNICODE_SPACE = /\s/

let code = ''
let length = 0
let pos = 0
let start = 0
let end = 0

/** Advances to the next token: comments (nested block ones too) and whitespace are skipped. */
function next() {
	let i = pos
	for ( ;; ) {
		let c = 0
		while ( i < length ) {
			c = code.charCodeAt( i )
			if ( c < 128 ? CLASS[c] !== 1 : !UNICODE_SPACE.test( code[i] ) ) break
			i++
		}
		if ( i >= length ) {
			pos = i
			return END
		}
		if ( c === 47 ) {
			const d = code.charCodeAt( i + 1 )
			if ( d === 47 ) {
				i += 2
				while ( i < length ) {
					const e = code.charCodeAt( i )
					if ( e === 10 || e === 13 ) break
					i++
				}
				continue
			}
			if ( d === 42 ) {
				i += 2
				let depth = 1
				while ( depth > 0 ) {
					const open = code.indexOf( '/*', i )
					const close = code.indexOf( '*/', i )
					if ( close < 0 && open < 0 ) break
					if ( open >= 0 && ( close < 0 || open < close ) ) {
						depth++
						i = open + 2
					} else {
						depth--
						i = close + 2
					}
				}
				if ( depth > 0 ) {
					pos = length
					return BAD
				}
				continue
			}
		}
		start = i
		if ( c < 128 ) {
			if ( ( CLASS[c] & 2 ) !== 0 ) {
				i++
				while ( i < length ) {
					const e = code.charCodeAt( i )
					if ( e >= 128 || ( CLASS[e] & 4 ) === 0 ) break
					i++
				}
				end = pos = i
				return IDENT
			}
			end = pos = i + 1
			return PUNCT
		}
		pos = length
		return BAD
	}
}

//---------------------------------------------------------- UNUSED SUBGROUPS
const SUBGROUP_DIRECTIVE = /^[ \t]*enable\s+subgroups\s*;[ \t]*\r?\n?/m
const SUBGROUP_TRAILING_PARAM = /,\s*@builtin\(\s*subgroup_size\s*\)\s*(\w+)\s*:\s*u32\b/
const SUBGROUP_ONLY_PARAM = /@builtin\(\s*subgroup_size\s*\)\s*(\w+)\s*:\s*u32\s*,?/
const SUBGROUP_BUILTINS = /\b(?:subgroup\w*|quadBroadcast|quadSwap\w*)\b/

/** Strips Three.js's automatic `enable subgroups;` + `@builtin( subgroup_size )` when unused. */
export function stripUnusedSubgroups( source ) {
	if ( !source.includes( 'enable subgroups' ) ) return source
	if ( !SUBGROUP_DIRECTIVE.test( source ) ) return source
	let stripped = source.replace( SUBGROUP_DIRECTIVE, '' )
	let paramName = null
	const trailing = SUBGROUP_TRAILING_PARAM.exec( stripped )
	if ( trailing ) {
		paramName = trailing[1]
		stripped = stripped.replace( SUBGROUP_TRAILING_PARAM, '' )
	} else {
		const single = SUBGROUP_ONLY_PARAM.exec( stripped )
		if ( single ) {
			paramName = single[1]
			stripped = stripped.replace( SUBGROUP_ONLY_PARAM, '' )
		}
	}
	if ( SUBGROUP_BUILTINS.test( stripped ) ) return source
	if ( paramName && new RegExp( `\\b${paramName}\\b` ).test( stripped ) ) return source
	return stripped
}

//---------------------------------------------------------- ENTRY-ONLY PRIVATES
const FUNCTION_HEADER = /(^|\n)\s*fn\s+(\w+)\s*\(/g
const PRIVATE_DECLARATION = /^var<private>\s+(\w+)\s*:([^;=]*);[ \t]*\r?\n?/gm
const PARAM_NAME = /\b([A-Za-z_]\w*)\s*:/g

function functionSpans( source ) {
	const spans = []
	FUNCTION_HEADER.lastIndex = 0
	let header
	while ( ( header = FUNCTION_HEADER.exec( source ) ) ) {
		const open = source.indexOf( '{', FUNCTION_HEADER.lastIndex )
		if ( open < 0 ) break
		let depth = 0
		let index = open
		for ( ; index < source.length; index++ ) {
			const char = source[index]
			if ( char === '{' ) depth++
			else if ( char === '}' && --depth === 0 ) break
		}
		if ( depth !== 0 ) return []
		const fnStart = source.indexOf( 'fn', header.index )
		spans.push( { name: header[2], start: fnStart, open, end: index + 1 } )
		FUNCTION_HEADER.lastIndex = index + 1
	}
	return spans
}

function parameterNames( headerText ) {
	const parenOpen = headerText.indexOf( '(' )
	if ( parenOpen < 0 ) return []
	const arrow = headerText.lastIndexOf( '->' )
	const slice = headerText.slice( parenOpen + 1, arrow >= 0 ? arrow : headerText.length )
	const names = []
	PARAM_NAME.lastIndex = 0
	let match
	while ( ( match = PARAM_NAME.exec( slice ) ) ) names.push( match[1] )
	return names
}

/** Reads declared name after `var`, `let` or `const` (including `var<function> name`). */
function readDeclaredName() {
	const save = pos
	let kind = next()
	if ( kind === PUNCT && code.charCodeAt( start ) === 60 ) {
		let angle = 1
		while ( angle > 0 ) {
			kind = next()
			if ( kind === END || kind === BAD ) { pos = save; return null }
			if ( kind === PUNCT ) {
				const ch = code.charCodeAt( start )
				if ( ch === 60 ) angle++
				else if ( ch === 62 ) angle--
			}
		}
		kind = next()
	}
	if ( kind === IDENT ) {
		return code.slice( start, end )
	}
	pos = save
	return null
}

/**
 * Collects unshadowed variable references inside a helper body (`isMain === false`),
 * or top-level declared names inside the entry body (`isMain === true`), into `excluded`.
 * Returns `false` if tokenization encounters malformed input.
 */
function scanFunctionBody( source, span, isMain, excluded ) {
	const shadowed = isMain ? null : new Set( parameterNames( source.slice( span.start, span.open ) ) )
	code = source
	length = span.end - 1
	pos = span.open + 1
	let depth = 1
	let previousDot = false
	let pendingShadow = null
	try {
		for ( let kind = next(); kind !== END; kind = next() ) {
			if ( kind === BAD ) return false
			const s = start
			const e = end
			if ( kind === PUNCT ) {
				const ch = code.charCodeAt( s )
				if ( ch === 123 ) depth++
				else if ( ch === 125 ) {
					depth--
					if ( depth <= 0 ) break
				} else if ( ch === 59 && depth === 1 && pendingShadow !== null ) {
					shadowed?.add( pendingShadow )
					pendingShadow = null
				}
				previousDot = ch === 46
				continue
			}
			const word = code.slice( s, e )
			if ( !previousDot && depth === 1 && ( word === 'var' || word === 'let' || word === 'const' ) ) {
				const decl = readDeclaredName()
				if ( decl ) {
					if ( isMain ) excluded.add( decl )
					else pendingShadow = decl
				}
				previousDot = false
				continue
			}
			if ( !isMain && !previousDot && !shadowed.has( word ) ) {
				excluded.add( word )
			}
			previousDot = false
		}
		return true
	} finally {
		code = ''
	}
}

/** Moves the `var<private>` declarations only the entry function uses into it. */
export function localizeEntryPrivates( source, entry = 'main' ) {
	if ( !source.includes( 'var<private>' ) ) return source
	const declarations = [...source.matchAll( PRIVATE_DECLARATION )]
	if ( declarations.length === 0 ) return source
	const spans = functionSpans( source )
	const main = spans.find( span => span.name === entry )
	if ( !main ) return source

	const excluded = new Set( parameterNames( source.slice( main.start, main.open ) ) )
	for ( const span of spans ) {
		if ( !scanFunctionBody( source, span, span === main, excluded ) ) return source
	}

	const moved = new Map()
	for ( const [, name, type] of declarations ) {
		if ( !excluded.has( name ) ) moved.set( name, type.trim() )
	}
	if ( moved.size === 0 ) return source
	const locals = [...moved].map( ( [name, type] ) => `\tvar ${name} : ${type};\n` ).join( '' )
	// Insert first, at the recorded brace: removing declarations only shortens earlier text.
	const withLocals = `${source.slice( 0, main.open + 1 )}\n${locals}${source.slice( main.open + 1 )}`
	return withLocals.replace( PRIVATE_DECLARATION, ( line, name ) => moved.has( name ) ? '' : line )
}

//---------------------------------------------------------- STABLE HELPER NAMES
/** `fn<digits>` exactly. */
function isFnName( s, e ) {
	if ( e - s < 3 || code.charCodeAt( s ) !== 102 || code.charCodeAt( s + 1 ) !== 110 ) return false
	for ( let i = s + 2; i < e; i++ ) {
		const c = code.charCodeAt( i )
		if ( c < 48 || c > 57 ) return false
	}
	return true
}
const ENTRY = /^(vertex|fragment|compute)$/
const PREFIX = 'stable_fn'

/**
 * Renames module-level `fn<number>` declarations and their calls by declaration order. Entry
 * points, explicit names, members and locals stay; an ambiguous use, a duplicate declaration or a
 * name clash leaves the code as it is.
 */
export function stabilizeFunctionNames( source ) {
	if ( !/\bfn\s+fn\d+\s*\(/.test( source ) ) return source
	code = source
	length = source.length
	pos = 0
	const names = new Map()
	const uses = [] // start, end, renamable (1 or 0), for every fn<number> identifier
	let clashes = null
	let braces = 0
	let entryPoint = false
	let previousDot = false
	try {
		for ( let kind = next(); kind !== END; kind = next() ) {
			if ( kind === BAD ) return source
			const s = start
			const e = end
			const c = code.charCodeAt( s )
			if ( kind === PUNCT ) {
				if ( braces === 0 && c === 64 ) {
					const save = pos
					if ( next() === IDENT && ENTRY.test( code.slice( start, end ) ) ) entryPoint = true
					pos = save
				}
				if ( c === 123 ) braces++
				else if ( c === 125 ) braces--
				if ( braces < 0 ) return source
				if ( braces === 0 && ( c === 59 || c === 125 ) ) entryPoint = false
				previousDot = c === 46
				continue
			}
			if ( c === 102 ) {
				if ( e - s === 2 && code.charCodeAt( s + 1 ) === 110 ) {
					if ( braces === 0 ) {
						// `fn <name> (`: a declaration when <name> is fn<digits>.
						const save = pos
						const k1 = next()
						if ( k1 === BAD ) return source
						if ( k1 === IDENT && isFnName( start, end ) ) {
							const name = code.slice( start, end )
							const k2 = next()
							if ( k2 === BAD ) return source
							if ( k2 === PUNCT && code.charCodeAt( start ) === 40 ) {
								if ( entryPoint || names.has( name ) ) return source
								names.set( name, `${PREFIX}${names.size}` )
							}
						}
						pos = save
					}
				} else if ( isFnName( s, e ) ) {
					// A use, or the declared name itself: renamed only when `(` follows and no `.` precedes.
					const save = pos
					const k = next()
					if ( k === BAD ) return source
					const paren = k === PUNCT && code.charCodeAt( start ) === 40
					pos = save
					uses.push( s, e, !previousDot && paren ? 1 : 0 )
				}
			} else if ( c === 115 && e - s > PREFIX.length && code.startsWith( PREFIX, s ) ) {
				( clashes ??= [] ).push( code.slice( s, e ) )
			}
			previousDot = false
		}
		if ( braces !== 0 || names.size === 0 ) return source
		if ( clashes ) {
			const destinations = new Set( names.values() )
			for ( const text of clashes ) if ( destinations.has( text ) ) return source
		}
		const parts = []
		let previous = 0
		for ( let i = 0; i < uses.length; i += 3 ) {
			const name = names.get( code.slice( uses[i], uses[i + 1] ) )
			if ( name === undefined ) continue
			if ( uses[i + 2] === 0 ) return source
			parts.push( code.slice( previous, uses[i] ), name )
			previous = uses[i + 1]
		}
		parts.push( code.slice( previous ) )
		return parts.join( '' )
	} finally {
		code = ''
	}
}

//---------------------------------------------------------- CANONICAL HELPER ORDER
const CODES_MARKER = '// codes\n'
const STAGE_ENTRY = /@(?:vertex|fragment|compute)\b/

/**
 * Sorts pure helper `fn` declarations in Three.js's `// codes` section by name. WGSL module-scope
 * functions are order-independent, so canonicalizing their order prevents duplicate shader compiles
 * when shared TSL helpers (e.g. `tsl_mod_float` vs `tsl_clampWrapping_float` in GTAO) register in
 * different orders across passes.
 */
export function canonicalizeHelperOrder( source ) {
	const codesIndex = source.indexOf( CODES_MARKER )
	if ( codesIndex < 0 ) return source
	const bodyStart = codesIndex + CODES_MARKER.length
	const entryIndex = source.search( STAGE_ENTRY )
	if ( entryIndex <= bodyStart ) return source

	const region = source.slice( bodyStart, entryIndex )
	const spans = functionSpans( region )
	if ( spans.length < 2 ) return source

	let cursor = 0
	for ( const span of spans ) {
		if ( region.slice( cursor, span.start ).trim() !== '' ) return source
		cursor = span.end
	}
	if ( region.slice( cursor ).trim() !== '' ) return source

	let alreadySorted = true
	for ( let i = 1; i < spans.length; i++ ) {
		if ( spans[i - 1].name > spans[i].name ) {
			alreadySorted = false
			break
		}
	}
	if ( alreadySorted ) return source

	const leading = region.slice( 0, spans[0].start )
	const trailing = region.slice( cursor )
	const sorted = [...spans].sort( ( a, b ) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0 )
	const joined = sorted.map( span => region.slice( span.start, span.end ).trim() ).join( '\n\n' )
	return `${source.slice( 0, bodyStart )}${leading}${joined}${trailing}${source.slice( entryIndex )}`
}

//---------------------------------------------------------- STABLE STAGE IDENTIFIERS
function renumber( text, pattern, name ) {
	const ids = new Map()
	return text.replace( pattern, ( _, id, ...rest ) => {
		if ( !ids.has( id ) ) ids.set( id, ids.size )
		// A pattern without a suffix group passes the match offset here instead.
		const suffix = typeof rest[0] === 'string' ? rest[0] : ''
		return `${name}${ids.get( id )}${suffix}`
	} )
}

/** Numbers `nodeUniform`, `VERTEX_nodeConst` and the entry's `nodeConst` by first appearance in this stage. */
export function stabilizeStageIdentifiers( source ) {
	let result = source
	if ( result.includes( 'nodeUniform' ) ) result = renumber( result, /\bnodeUniform(\d+)(_sampler|Struct)?\b/g, 'nodeUniform' )
	if ( result.includes( 'VERTEX_nodeConst' ) ) result = renumber( result, /\bVERTEX_nodeConst(\d+)\b/g, 'VERTEX_nodeConst' )
	const main = result.search( /@(?:vertex|fragment|compute)\s+(?:@\w+\([^)]*\)\s*)*fn\s+main\b/ )
	if ( main >= 0 && result.includes( 'nodeConst', main ) ) result = result.slice( 0, main ) + renumber( result.slice( main ), /\bnodeConst(\d+)\b/g, 'nodeConst' )
	return result
}

//---------------------------------------------------------- BUILDER
// Startup builds about two stages per distinct source: a repeat costs a lookup. Bounded for long visits.
const compacted = new Map()
const COMPACTED_LIMIT = 256

export function compactWGSL( source ) {
	let result = compacted.get( source )
	if ( result === undefined ) {
		result = stabilizeStageIdentifiers(
			canonicalizeHelperOrder(
				stabilizeFunctionNames(
					localizeEntryPrivates(
						stripUnusedSubgroups( source )
					)
				)
			)
		)
		if ( compacted.size >= COMPACTED_LIMIT ) compacted.clear()
		compacted.set( source, result )
	}
	return result
}

/**
 * Makes every WebGPU backend compact the vertex, fragment and compute stages it builds.
 * Install before the first material is built. Returns the undo.
 */
export function compactShaders() {
	const prototype = WebGPUBackend.prototype
	const createNodeBuilder = prototype.createNodeBuilder
	prototype.createNodeBuilder = function ( object, renderer ) {
		const builder = createNodeBuilder.call( this, object, renderer )
		const buildCode = builder.buildCode.bind( builder )
		builder.buildCode = () => {
			buildCode()
			if ( builder.vertexShader ) builder.vertexShader = compactWGSL( builder.vertexShader )
			if ( builder.fragmentShader ) builder.fragmentShader = compactWGSL( builder.fragmentShader )
			if ( builder.computeShader ) builder.computeShader = compactWGSL( builder.computeShader )
		}
		return builder
	}
	return () => { prototype.createNodeBuilder = createNodeBuilder }
}
