import './demoHud.styl'

import stage3d from '@/makio/three/stage3d'
import { noUI } from '@/makio/utils/detect'

/**
 * Small pill in the top-left corner that tells the visitor how to interact.
 * Hidden with `?noUI` so embedded demos stay clean.
 */
export function createDemoHint( text, { accent = '#7dd3fc', hideAfter = 9000, attributes = {} } = {} ) {
	if ( noUI ) return { hide() {}, show() {}, setText() {}, setAccent() {} }

	const element = stage3d.own( document.createElement( 'div' ) )
	element.className = 'DemoHint'
	element.textContent = text
	element.style.setProperty( '--demo-accent', accent )
	for ( const [name, value] of Object.entries( attributes ) ) element.setAttribute( name, value )
	document.body.appendChild( element )

	const hint = {
		hide() {
			element.classList.add( 'is-hidden' )
		},
		/** Shows it again, with `text` if given. */
		show( text ) {
			if ( text ) element.textContent = text
			element.classList.remove( 'is-hidden' )
		},
		setText( value ) {
			element.textContent = value
		},
		setAccent( value ) {
			element.style.setProperty( '--demo-accent', value )
		},
	}
	if ( hideAfter > 0 ) setTimeout( hint.hide, hideAfter )
	keepHintsClearOf( element )
	return hint
}

// A wide control pill reaches the top-left corner on laptop screens: the hint then drops under it.
const overlaps = ( a, b, gap = 12 ) => a.right + gap > b.left && a.left < b.right + gap && a.bottom > b.top && a.top < b.bottom

function placeHints() {
	const pills = [...document.querySelectorAll( '.DemoControls' )].map( pill => pill.getBoundingClientRect() )
	for ( const hint of document.querySelectorAll( '.DemoHint' ) ) {
		// Measured where it would sit, so a hint already moved below the pill stays there.
		hint.classList.remove( 'is-below' )
		const box = hint.getBoundingClientRect()
		if ( pills.some( pill => overlaps( box, pill ) ) ) hint.classList.add( 'is-below' )
	}
}

// One observer for hints and pills. It must not observe from its own callback: the browser
// then reports "ResizeObserver loop completed", which the demo view shows as a failure.
const hud = new ResizeObserver( placeHints )
const watched = new Set()

/**
 * Places the hints again whenever `element` (a hint or a control pill) is laid out or resized,
 * and when the window is. A component that draws its own `.DemoHint` or `.DemoControls` calls it.
 */
export function keepHintsClearOf( element ) {
	if ( !element || watched.has( element ) ) return
	// The first one of a demo listens to the window for all of them.
	if ( !watched.size ) stage3d.listen( window, 'resize', placeHints )
	watched.add( element )
	hud.observe( element )
	stage3d.own( () => {
		hud.unobserve( element )
		watched.delete( element )
	} )
}
