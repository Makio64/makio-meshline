/** Pressure map of the Wind Tunnel demo: the car's skin coloured by the air that slides over it. None of it is MeshLine API. */
import './windTunnelCaption.styl'

import { color, Fn, fwidth, If, materialColor, mix, normalWorld, positionWorld, smoothstep, uniform, vec4 } from 'three/tsl'
import { MathUtils } from 'three/webgpu'

import stage3d from '@/makio/three/stage3d'
import { noUI } from '@/makio/utils/detect'

// Colour by pressure coefficient, as `[Cp, colour]`: suction in blues, the tunnel's own pressure in green, up to red where the air stops.
const RAMP = [[-1.6, 0x3a1fb8], [-1.05, 0x1f55ff], [-0.55, 0x10b4ff], [-0.1, 0x22dba0], [0.35, 0xe9e04a], [0.7, 0xff8222], [1, 0xf5252d]]
// Pressure coefficient between two isobars.
const ISOBAR = 0.2
// Where the car's nose and tail are along the tunnel, and how soft the edge of the map is as it washes down the body.
const NOSE_Z = 2.31
const TAIL_Z = -2.45
const WASH_EDGE = 0.7
// Seconds the map takes to wash from the nose to the tail.
const WASH_SECONDS = 1.1
// kg/m³ of air, and the km/h of the tunnel at `wind` 1.
const AIR_DENSITY = 1.225
const BASE_KMH = 200

const ramp = cp => RAMP.slice( 1 ).reduce( ( tint, [at, hex], index ) => mix( tint, color( hex ), smoothstep( RAMP[index][0], at, cp ) ), color( RAMP[0][1] ) )

/**
 * Paint `carRoot` with `skinPressure( position, normal )`, the pressure coefficient of the air on its skin.
 * Returns `{ amount, set( on ), update( seconds, wind ) }`: the map washes down the body with the wind, and back
 * up it, and `amount` is the uniform of how far it has got, from 0 to 1.
 */
export function createPressureMap( carRoot, skinPressure ) {
	const amount = uniform( 0 )

	// rgb is the colour of the pressure on this fragment, a how much of it shows.
	const skin = Fn( () => {
		// Read before the branch, where everything else that shades the car can find them too.
		const position = positionWorld.toVar()
		const normal = normalWorld.normalize().toVar()
		const result = vec4( 0 ).toVar()

		// A uniform branch: the map costs nothing while it is off, and derivatives stay legal inside it.
		If( amount.greaterThan( 0 ), () => {
			const cp = skinPressure( position, normal ).toVar()

			// An isobar wherever the pressure crosses a multiple of ISOBAR, a pixel wide, faded out where they crowd.
			const level = cp.div( ISOBAR ).toVar()
			const perPixel = fwidth( level ).toVar()
			const toLine = level.sub( 0.5 ).fract().sub( 0.5 ).abs()
			const isobar = toLine.div( perPixel ).smoothstep( 0.35, 1.25 ).oneMinus().mul( perPixel.smoothstep( 0.12, 0.45 ).oneMinus() )

			const edge = mix( NOSE_Z + WASH_EDGE, TAIL_Z - WASH_EDGE, amount )
			result.assign( vec4( ramp( cp ).mul( isobar.mul( 0.5 ).oneMinus() ), smoothstep( edge.sub( WASH_EDGE ), edge.add( WASH_EDGE ), position.z ) ) )
		} )
		return result
	} )().toVar()

	// Attach the pressure shader nodes lazily on first activation so Smoke view compiles faster at startup.
	const targets = []
	carRoot.traverse( ( { material } ) => {
		if ( !material?.isMeshPhysicalNodeMaterial ) return
		targets.push( { material, baseColor: material.colorNode ?? materialColor, baseEmissive: material.emissiveNode } )
	} )

	const legend = createLegend()
	let attached = false
	let on = false
	let progress = 0

	return {
		amount,
		set( value ) {
			if ( value && !attached ) {
				attached = true
				for ( const { material, baseColor, baseEmissive } of targets ) {
					material.colorNode = mix( baseColor.rgb, skin.rgb.mul( 0.55 ), skin.a )
					material.emissiveNode = mix( baseEmissive, baseEmissive.mul( 0.3 ).add( skin.rgb.mul( 0.42 ) ), skin.a )
					material.needsUpdate = true
				}
			}
			on = value
			legend?.element.classList.toggle( 'is-hidden', !on )
		},
		/** Advance the wash by `seconds`, and show what the scale is worth with the tunnel at `wind` times its base speed. */
		update( seconds, wind ) {
			progress = MathUtils.clamp( progress + ( on ? seconds : -seconds ) / WASH_SECONDS, 0, 1 )
			amount.value = MathUtils.smootherstep( progress, 0, 1 )
			if ( on ) legend?.read( 0.5 * AIR_DENSITY * ( wind * BASE_KMH / 3.6 ) ** 2 )
		},
	}
}

/** The scale of the map, and the pressure in kPa that its red end stands for at this wind. */
function createLegend() {
	if ( noUI ) return null

	const element = stage3d.own( document.createElement( 'div' ) )
	element.className = 'TunnelCaption is-hidden'
	element.setAttribute( 'role', 'img' )
	element.setAttribute( 'aria-label', 'Pressure on the bodywork: blue is suction, green the pressure of the tunnel, red where the air stops' )

	const [low] = RAMP[0]
	const [high] = RAMP.at( -1 )
	const stops = RAMP.map( ( [cp, hex] ) => `#${hex.toString( 16 ).padStart( 6, '0' )} ${( ( cp - low ) / ( high - low ) * 100 ).toFixed( 1 )}%` )
	const scale = document.createElement( 'i' )
	scale.style.background = `linear-gradient(90deg, ${stops.join( ', ' )})`

	const label = text => Object.assign( document.createElement( 'span' ), { textContent: text } )
	const reading = document.createElement( 'strong' )
	element.append( label( 'Suction' ), scale, label( 'Pressure' ), reading )
	document.body.appendChild( element )

	let shown = ''
	return {
		element,
		read( pascals ) {
			const text = `+${( pascals / 1000 ).toFixed( 1 )} kPa at the nose`
			if ( text === shown ) return
			shown = text
			reading.textContent = text
		},
	}
}
