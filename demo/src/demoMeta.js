import { demoCatalog, demoSections } from './demoCatalog.js'

const demoModules = import.meta.glob( './demos/*.js' )

export const demoMeta = demoCatalog.map( demo => {
	const loader = demoModules[`./demos/${demo.sourceFile}`]
	let pending = null
	return {
		...demo,
		load: loader ? () => ( pending ??= loader().catch( error => {
			pending = null
			throw error
		} ) ) : undefined,
	}
} )

// Menu order, which is also the previous / next order inside a demo.
export const menuDemoMeta = demoSections.flatMap( section => demoMeta.filter( demo => demo.section === section.id && !demo.hidden ) )

export const menuSections = demoSections.map( section => ( {
	...section,
	demos: menuDemoMeta.filter( demo => demo.section === section.id ),
} ) )

export const resolveDemoMeta = ( id ) => {
	return demoMeta.find( demo => demo.id === id || demo.aliases?.includes( id ) )
}
