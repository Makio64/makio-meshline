// WebMCP tools for the demo site. Pure: the entry module passes in the catalog,
// the router, the screen reader, the source loader and the reference loader; the
// Node tests pass fakes.
import { DEMO_DOCS } from '../demoCatalog.js'
import { readReference } from './reference.js'

export { DEMO_DOCS }

const DOCS_URL = 'https://meshline.makio.io'
const SOURCE_URL = 'https://github.com/Makio64/makio-meshline/blob/main/'

const readOnly = { readOnlyHint: true }

const demoInput = {
	type: 'string',
	description: 'Demo id from list_demos (e.g. "surface-road", "gpu-path"); an old alias or the demo title also works.'
}

// "willowPhysics", "willowPhysics.js" or "demo/src/utils/willowPhysics.js" as "utils/willowPhysics.js".
const helperPath = file => {
	const name = String( file ).trim().replace( /^(?:\.?\/)?(?:demo\/src\/)?(?:@\/)?(?:utils\/)?/, '' ).replace( /\.js$/, '' )
	return /^[\w-]+$/.test( name ) ? `utils/${name}.js` : null
}

// The demo's own modules a source imports: `@/utils/…` from a demo, `./…` too from a helper.
const helperFiles = ( source, isHelper ) => {
	const pattern = isHelper ? /from\s+['"](?:@\/utils\/|\.\/)([\w-]+?)(?:\.js)?['"]/g : /from\s+['"]@\/utils\/([\w-]+?)(?:\.js)?['"]/g
	return [...new Set( [...source.matchAll( pattern )].map( match => `demo/src/utils/${match[1]}.js` ) )]
}

export function createDemoTools( {
	catalog,
	sections,
	getCurrentId,
	navigate,
	screen,
	loadSource,
	loadReference,
	getBackend = async () => 'unknown',
	getTitle = () => '',
	sleep = ms => new Promise( resolve => setTimeout( resolve, ms ) ),
	origin = 'https://meshline-demo.makio.io',
	referencePath = '/llms-full.txt',
	openTimeout = 6000
} ) {
	const resolveDemo = wanted => {
		const value = String( wanted ?? '' ).trim().toLowerCase().replace( /^\/?examples\//, '' )
		if ( !value ) return null
		return catalog.find( demo => demo.id === value || demo.aliases?.includes( value ) )
			|| catalog.find( demo => demo.title.toLowerCase() === value )
			|| null
	}

	const describe = demo => ( {
		id: demo.id,
		title: demo.title,
		subtitle: demo.subtitle,
		description: demo.blurb,
		apis: demo.apis,
		url: new URL( `/examples/${demo.id}`, origin ).href,
		...( DEMO_DOCS[demo.id] ? { docs: DOCS_URL + DEMO_DOCS[demo.id] } : {} ),
		source: SOURCE_URL + ( demo.sourcePath || `demo/src/demos/${demo.sourceFile}` ),
		...( demo.status ? { status: demo.status } : {} ),
		...( demo.requires ? { requires: demo.requires } : {} ),
		...( demo.hidden ? { hidden: true } : {} )
	} )

	const notFound = wanted => ( {
		error: `No demo "${wanted}".`,
		demos: catalog.filter( demo => !demo.hidden ).map( demo => demo.id ),
		hint: 'Call list_demos for titles and descriptions.'
	} )

	const strip = ( { element, ...control } ) => control

	async function current() {
		const demo = resolveDemo( getCurrentId() )
		if ( !demo ) return { error: 'No demo is open.', hint: 'Call open_demo.' }
		const view = screen.read()
		return {
			...describe( demo ),
			renderer: await getBackend(),
			...( view.failure ? { failed: view.failure } : {} ),
			...( view.instruction ? { instruction: view.instruction } : {} ),
			...( view.hint ? { hint: view.hint } : {} ),
			controls: view.controls.map( strip ),
			...( view.controls.length ? {} : { note: view.hint || view.instruction
				? 'No on-screen controls: interact with the canvas (see hint).'
				: 'No on-screen controls and no hint on screen: the demo may still be loading, or it only responds to the canvas.' } )
		}
	}

	async function listDemos( { section, includeHidden = false } = {} ) {
		const wanted = section ? String( section ).toLowerCase() : null
		const groups = sections
			.filter( group => !wanted || group.id === wanted || group.title.toLowerCase().includes( wanted ) )
			.map( group => ( {
				section: group.title,
				id: group.id,
				demos: catalog.filter( demo => demo.section === group.id && ( includeHidden || !demo.hidden ) ).map( describe )
			} ) )
			.filter( group => group.demos.length )
		if ( !groups.length ) return { error: `No section "${section}".`, sections: sections.map( group => group.id ) }
		return {
			site: 'Makio MeshLine live demos (Three.js WebGPU / WebGL2)',
			current: getCurrentId() || null,
			docs: DOCS_URL,
			agentReference: new URL( referencePath, origin ).href,
			sections: groups
		}
	}

	async function openDemo( { id } = {} ) {
		const demo = resolveDemo( id )
		if ( !demo ) return notFound( id )
		const before = resolveDemo( getCurrentId() )
		if ( before === demo ) return { alreadyOpen: true, ...( await current() ) }
		await navigate( `/examples/${demo.id}` )

		// The demo builds asynchronously and has no ready event: wait for its title,
		// then for its failure card, or for its controls, hint and scene to stop changing.
		let stable = 0
		let last = ''
		for ( let waited = 0; waited < openTimeout; waited += 150 ) {
			await sleep( 150 )
			if ( resolveDemo( getCurrentId() ) !== demo || !getTitle().startsWith( demo.title ) ) continue
			const view = screen.read()
			if ( view.failure ) break
			const shown = view.controls.length || view.hint || view.instruction || view.objects
			const signature = shown ? [view.controls.map( control => control.id ).join(), !!view.hint, !!view.instruction, view.objects || 0].join( '|' ) : ''
			stable = signature && signature === last ? stable + 150 : 0
			last = signature
			if ( stable >= 450 ) break
		}
		const state = await current()
		return { opened: state.url, ...( before ? { from: before.id } : {} ), ...state }
	}

	async function useDemoControl( { control, value } = {} ) {
		const view = screen.read()
		if ( view.failure ) return { error: `The demo failed: ${view.failure.title}`, failed: view.failure }
		const target = screen.find( view.controls, control )
		if ( !target ) {
			return {
				error: `No control "${control}" on screen.`,
				controls: view.controls.map( strip ),
				...( view.controls.length ? {} : { hint: view.hint || 'This demo has no on-screen controls.' } )
			}
		}
		const result = screen.use( target, value )
		if ( result.error ) return { ...result, control: strip( target ) }
		await sleep( 50 )
		return { ...result, controls: screen.read().controls.map( strip ) }
	}

	async function getDemoSource( { id, file } = {} ) {
		const demo = id ? resolveDemo( id ) : resolveDemo( getCurrentId() )
		if ( !demo ) return id ? notFound( id ) : { error: 'No demo is open: pass id.' }
		const path = file ? helperPath( file ) : `demos/${demo.sourceFile}`
		if ( !path ) return { error: `"${file}" is not a module of demo/src/utils: pass one of the helpers listed with the demo source.` }
		const source = await loadSource( path )
		if ( source == null ) return file ? { error: `No helper ${path} in demo/src.` } : { error: `No bundled source for ${demo.id}.`, source: describe( demo ).source }
		const helpers = helperFiles( source, !!file )
		return {
			id: demo.id,
			file: `demo/src/${path}`,
			url: file ? SOURCE_URL + `demo/src/${path}` : describe( demo ).source,
			...( helpers.length ? { helpers } : {} ),
			note: `Demo conventions: \`@/\` is demo/src; stage3d, createDemoControls and createDemoHint are demo helpers, everything from makio-meshline is the library.${helpers.length ? ' Pass one of helpers as file to read that module.' : ''}`,
			source
		}
	}

	async function getAgentReference( { section } = {}, { signal } = {} ) {
		return readReference( await loadReference( { signal } ), { url: new URL( referencePath, origin ).href, section } )
	}

	return [
		{
			name: 'list_demos',
			title: 'List the MeshLine demos',
			description: 'List the Makio MeshLine live demos by menu section, with what each one shows, the MeshLine APIs it uses, its docs page and source file. Experimental demos are marked, and some require WebGPU.',
			inputSchema: {
				type: 'object',
				properties: {
					section: { type: 'string', description: `Optional section id or title: ${sections.map( group => `"${group.id}"` ).join( ', ' )}.` },
					includeHidden: { type: 'boolean', default: false, description: 'Also list demos kept off the menu.' }
				},
				additionalProperties: false
			},
			annotations: readOnly,
			execute: listDemos
		},
		{
			name: 'get_current_demo',
			title: 'Describe the open demo',
			description: 'Describe the demo on screen: what it shows, its APIs and docs, the renderer in use (webgpu or webgl2), how to interact with it, its on-screen controls with their current values, and the error if it failed to run.',
			inputSchema: { type: 'object', properties: {}, additionalProperties: false },
			annotations: readOnly,
			execute: current
		},
		{
			name: 'open_demo',
			title: 'Open a demo',
			description: 'Open a Makio MeshLine demo in this tab and wait for it to start, then describe it like get_current_demo.',
			inputSchema: {
				type: 'object',
				properties: { id: demoInput },
				required: ['id'],
				additionalProperties: false
			},
			execute: openDemo
		},
		{
			name: 'use_demo_control',
			title: 'Use a demo control',
			description: 'Press a button or toggle, set a slider, select, checkbox or color, among the on-screen controls of the open demo (its control pill and HUD panel, see get_current_demo). Returns the controls afterwards.',
			inputSchema: {
				type: 'object',
				properties: {
					control: { type: 'string', description: 'Control id or label from get_current_demo, e.g. "clear" or "Points".' },
					value: { type: ['number', 'string', 'boolean'], description: 'A slider takes a number (clamped to its range, snapped to its step), a select an option value or label, a checkbox true or false, a color a hex string such as "#ff8800". Buttons and toggles take none.' }
				},
				required: ['control'],
				additionalProperties: false
			},
			execute: useDemoControl
		},
		{
			name: 'get_demo_source',
			title: 'Read a demo source',
			description: 'Get the JavaScript source of a demo as deployed, to see how it uses makio-meshline. Omit id for the demo on screen. The result lists the demo modules it imports (helpers): pass one as file to read it, e.g. a simulation or a scene builder.',
			inputSchema: {
				type: 'object',
				properties: {
					id: demoInput,
					file: { type: 'string', description: 'Optional module of demo/src/utils from the helpers list, e.g. "demo/src/utils/willowPhysics.js" or "willowPhysics".' }
				},
				additionalProperties: false
			},
			annotations: readOnly,
			execute: getDemoSource
		},
		{
			name: 'get_agent_reference',
			title: 'Get the coding-agent reference',
			description: 'Get llms-full.txt, the makio-meshline reference for coding agents, as this site serves it: setup, rules, the full API, TSL hooks, tested recipes and troubleshooting, kept true to the source by tests. Read it before writing makio-meshline code. Pass section to get one part, e.g. "Rules", "Recipes", "Troubleshooting" or a recipe name.',
			inputSchema: {
				type: 'object',
				properties: {
					section: { type: 'string', description: 'Optional section or recipe heading (case-insensitive, partial match), e.g. "Setup", "MeshLine API", "Troubleshooting".' }
				},
				additionalProperties: false
			},
			annotations: readOnly,
			execute: getAgentReference
		}
	]
}
