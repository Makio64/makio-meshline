/**
 * A small display of what a BeatListener feels, after the AnalyzerDebug of the Gobelins VJ
 * workshop: the spectrum on top, then four meters (the volume, its smoothed value, and the
 * rise of the volume held against each threshold, drawn as a white tick, with "Hit" on a hit).
 * Under them run the last seconds of that rise with both thresholds and every hit, to judge by
 * ear and by eye whether the hits fall on the music.
 *
 * `update( dt )` each frame, `show( on )` or `toggle()`, `setColors( { middle, tip } )` to paint
 * it like the rest of the page; its close button hides it. Hidden with `?noUI`.
 */
import './beatDebug.styl'

import stage3d from '@/makio/three/stage3d'
import { noUI } from '@/makio/utils/detect'

// The same grid as the demo panels' rows: a label, a bar, a value.
const WIDTH = 252
const LABEL = 86
const VALUE = 38
const GAP = 10
const BARS = 21
const SPECTRUM = 28 // the height of the spectrum
const ROW = 20 // of a meter
const PAST = 48 // the height of the last seconds
const HEIGHT = SPECTRUM + 6 + ROW * 4 + 6 + PAST
const FULL = 6 // the rise that fills a meter: six times the usual one
const FONT = '500 11px Inter, system-ui, -apple-system, sans-serif'

const rgb = hex => [1, 3, 5].map( at => parseInt( hex.slice( at, at + 2 ), 16 ) )
const rgba = ( [r, g, b], alpha = 1 ) => `rgba(${r}, ${g}, ${b}, ${alpha})`
const mixed = ( a, b, t ) => a.map( ( value, i ) => Math.round( value + ( b[i] - value ) * t ) )

export function createBeatDebug( listener, { seconds = 6, attributes = {}, onVisibilityChange } = {} ) {
	if ( noUI ) return { update() {}, show() {}, toggle() {}, redraw() {}, setColors() {}, visible: false }

	const card = stage3d.own( document.createElement( 'section' ) )
	card.className = 'BeatDebug'
	card.setAttribute( 'aria-label', 'What the music detector hears' )
	card.innerHTML = `
		<header class="BeatDebug__head">
			<span class="BeatDebug__mark" aria-hidden="true"></span>
			<span class="BeatDebug__title">Detector</span>
			<span class="BeatDebug__note">last ${seconds} s</span>
			<button type="button" class="BeatDebug__close" aria-label="Hide the detector (D)" title="Hide the detector (D)">
				<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M3 3L9 9M9 3L3 9" /></svg>
			</button>
		</header>`
	const canvas = document.createElement( 'canvas' )
	const ratio = Math.min( 2, window.devicePixelRatio || 1 )
	canvas.width = WIDTH * ratio
	canvas.height = HEIGHT * ratio
	canvas.style.width = `${WIDTH}px`
	canvas.style.height = `${HEIGHT}px`
	canvas.setAttribute( 'role', 'img' )
	canvas.setAttribute( 'aria-label', 'Spectrum, volume and the rise of the volume against the kick and hard kick thresholds, with every hit' )
	card.appendChild( canvas )
	for ( const [name, value] of Object.entries( attributes ) ) card.setAttribute( name, value )
	card.addEventListener( 'pointerdown', event => event.stopPropagation() )
	document.body.appendChild( card )
	const mark = card.querySelector( '.BeatDebug__mark' )
	const context = canvas.getContext( '2d' )
	context.scale( ratio, ratio )

	// The page's colours: a hit in the middle one, a hard hit in the tip one.
	let middle = rgb( '#ff6a2b' )
	let tip = rgb( '#ffd56e' )
	let bars = []
	const paint = () => {
		bars = Array.from( { length: BARS }, ( _, i ) => mixed( middle, tip, i / ( BARS - 1 ) ) )
		card.style.setProperty( '--beat-middle', rgba( middle ) )
		card.style.setProperty( '--beat-tip', rgba( tip ) )
	}
	paint()

	// The last seconds, a column a pixel: the strongest rise in it, the thresholds, and its hits.
	const columns = WIDTH
	const past = { rise: new Float32Array( columns ), soft: new Float32Array( columns ), hard: new Float32Array( columns ), hit: new Uint8Array( columns ) }
	let head = 0
	let filled = 0
	const forward = () => {
		head = ( head + 1 ) % columns
		past.rise[head] = past.hit[head] = 0
	}

	const bar = LABEL + GAP
	const barWidth = WIDTH - LABEL - VALUE - GAP * 2
	const meter = ( row, label, value, color, { threshold, hit, text } = {} ) => {
		const y = SPECTRUM + 6 + row * ROW + ROW / 2
		context.fillStyle = 'rgba(244, 245, 247, .62)'
		context.textAlign = 'left'
		context.fillText( label, 0, y + 4 )
		context.fillStyle = 'rgba(255, 255, 255, .14)'
		context.fillRect( bar, y - 1.5, barWidth, 3 )
		context.fillStyle = color
		context.fillRect( bar, y - 1.5, barWidth * Math.min( 1, value ), 3 )
		if ( threshold !== undefined ) {
			context.fillStyle = '#fff'
			context.fillRect( bar + barWidth * Math.min( 1, threshold ) - 1, y - 5, 2, 10 )
		}
		context.textAlign = 'right'
		context.fillStyle = hit ? color : 'rgba(244, 245, 247, .5)'
		context.fillText( hit ? 'Hit' : text ?? '', WIDTH, y + 4 )
	}

	const draw = () => {
		context.clearRect( 0, 0, WIDTH, HEIGHT )
		context.font = FONT
		// The lower half of the spectrum, where the music is.
		const step = WIDTH / BARS
		for ( let i = 0; i < BARS; i++ ) {
			const level = listener.frequencies[Math.floor( i / BARS * 0.5 * listener.frequencies.length )] / 255
			const height = Math.max( 2, SPECTRUM * level )
			context.fillStyle = rgba( bars[i], 0.35 + level * 0.65 )
			context.beginPath()
			context.roundRect( i * step + 1, SPECTRUM - height, step - 3, height, 2 )
			context.fill()
		}

		meter( 0, 'Volume', listener.volume, rgba( middle ), { text: `${Math.round( listener.volume * 100 )}%` } )
		meter( 1, 'Smooth', listener.volumeSmooth, rgba( middle ), { text: `${Math.round( listener.volumeSmooth * 100 )}%` } )
		meter( 2, 'Kick', listener.kickEnergy / FULL, rgba( middle ), { threshold: listener.kickThreshold / FULL, hit: listener.kick > 0.05 } )
		meter( 3, 'Hard kick', listener.kickEnergy / FULL, rgba( tip ), { threshold: listener.kickHardThreshold / FULL, hit: listener.kickHard > 0.05 } )

		// The last seconds: the rise, the two thresholds over it, and a tick at every hit.
		const top = HEIGHT - PAST
		const y = value => top + PAST * ( 1 - Math.min( 1, value / FULL ) )
		context.save()
		context.beginPath()
		context.roundRect( 0, top, WIDTH, PAST, 8 )
		context.clip()
		context.fillStyle = 'rgba(255, 255, 255, .05)'
		context.fillRect( 0, top, WIDTH, PAST )
		const start = columns - filled
		context.fillStyle = rgba( middle, 0.45 )
		for ( let i = 0; i < filled; i++ ) {
			const rise = y( past.rise[( head - filled + 1 + i + columns ) % columns] )
			context.fillRect( start + i, rise, 1, top + PAST - rise )
		}
		for ( let i = 0; i < filled; i++ ) {
			const hit = past.hit[( head - filled + 1 + i + columns ) % columns]
			if ( !hit ) continue
			context.fillStyle = hit > 1 ? rgba( tip, 0.9 ) : rgba( middle )
			context.fillRect( start + i, top, hit > 1 ? 2 : 1, hit > 1 ? PAST : 7 )
		}
		const trace = ( values, color ) => {
			context.strokeStyle = color
			context.beginPath()
			for ( let i = 0; i < filled; i++ ) context.lineTo( start + i + 0.5, y( values[( head - filled + 1 + i + columns ) % columns] ) )
			context.stroke()
		}
		context.lineWidth = 1
		trace( past.soft, 'rgba(255, 255, 255, .75)' )
		trace( past.hard, rgba( tip, 0.85 ) )
		context.restore()
		mark.style.transform = `scale(${1 + Math.min( 1, listener.kick ) * 0.5})`
	}

	let clock = 0
	let wasKick = 0
	let wasHard = 0
	const debug = {
		visible: false,
		update( dt ) {
			// A hit shows as its spike starting again.
			const hit = listener.kickHard > wasHard ? 2 : listener.kick > wasKick ? 1 : 0
			wasKick = listener.kick
			wasHard = listener.kickHard
			clock += dt
			for ( const step = seconds / columns; clock >= step; clock -= step ) {
				forward()
				filled = Math.min( columns, filled + 1 )
			}
			past.rise[head] = Math.max( past.rise[head], listener.kickEnergy )
			past.soft[head] = listener.kickThreshold
			past.hard[head] = listener.kickHardThreshold
			past.hit[head] = Math.max( past.hit[head], hit )
			if ( debug.visible ) draw()
		},
		show( on ) {
			debug.visible = on
			card.classList.toggle( 'is-visible', on )
			if ( on ) draw()
			onVisibilityChange?.( on )
		},
		toggle() {
			debug.show( !debug.visible )
		},
		redraw() {
			if ( debug.visible ) draw()
		},
		/** Paints it in two of the page's colours, as `#rrggbb`. */
		setColors( colors ) {
			middle = rgb( colors.middle )
			tip = rgb( colors.tip )
			paint()
			debug.redraw()
		},
	}
	stage3d.listen( card.querySelector( '.BeatDebug__close' ), 'click', () => debug.show( false ) )
	return debug
}
