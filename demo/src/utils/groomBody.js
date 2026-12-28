/**
 * The mascot's shape, on the CPU: where its fur is planted, and the rest pose each hairstyle
 * combs it into. The demo hands that pose to MeshLineCompute as `homes()`.
 */
import { random } from '@/makio/utils/random'

const TAU = Math.PI * 2
const clamp01 = value => Math.min( 1, Math.max( 0, value ) )
export const smoothstep = ( a, b, x ) => {
	const t = clamp01( ( x - a ) / ( b - a ) )
	return t * t * ( 3 - 2 * t )
}
export const mix = ( a, b, t ) => a + ( b - a ) * t
export const distance = ( x, y, z, point ) => {
	const dx = x - point[0]
	const dy = y - point[1]
	const dz = z - point[2]
	return Math.sqrt( dx * dx + dy * dy + dz * dz )
}

export const BODY_CENTER = [0, 0.8, 0]
export const BODY_RADII = [1, 0.86, 0.94]
export const GROUND = 0.015

// A gumdrop: the lower half is squashed onto the ground and a little wider at the hips.
const SQUASH = 0.9

/**
 * Ears, as the right one: where it sits, its size, how far it leans out, and how much of
 * its width is left at the tip (1 is round, near 0 a point). `length` is its fur's.
 */
export const EARS = {
	bear: { label: 'Bear', center: [0.56, 1.55, 0], radii: [0.3, 0.36, 0.13], roll: 0.55, tip: 1, length: 0.36 },
	cat: { label: 'Cat', center: [0.5, 1.68, 0.02], radii: [0.34, 0.5, 0.13], roll: 0.36, tip: 0.1, length: 0.3 },
	fox: { label: 'Fox', center: [0.45, 1.84, 0], radii: [0.44, 0.72, 0.14], roll: 0.24, tip: 0.05, length: 0.3 },
}

/** Ellipsoids, each in its own frame: `roll` leans the up axis sideways. */
const BODY = { name: 'body', center: BODY_CENTER, radii: BODY_RADII, roll: 0, tip: 1, share: 0.82, length: 1 }
const EAR_LEFT = { name: 'earLeft', share: 0.045 }
const EAR_RIGHT = { name: 'earRight', share: 0.045 }
const TAIL = { name: 'tail', center: [0, 0.42, -0.98], radii: [0.22, 0.22, 0.22], roll: 0, tip: 1, share: 0.09, length: 1.05 }
export const PARTS = [BODY, EAR_LEFT, EAR_RIGHT, TAIL]
/** The bare inside of an ear, as a share of the ear's width and height. */
export const INNER_EAR = [0.6, 0.64]

/** Gives the mascot another pair of ears. Fur has to be planted again after it. */
export function setEars( kind ) {
	const ear = EARS[kind]
	for ( const [part, side] of [[EAR_LEFT, -1], [EAR_RIGHT, 1]] ) {
		Object.assign( part, { center: [side * ear.center[0], ear.center[1], ear.center[2]], radii: ear.radii, roll: -side * ear.roll, tip: ear.tip, length: ear.length } )
	}
}
setEars( 'bear' )

const _local = [0, 0, 0]
const _world = [0, 0, 0]

function toLocal( part, x, y, z ) {
	const dx = x - part.center[0]
	const dy = y - part.center[1]
	const cos = Math.cos( part.roll )
	const sin = Math.sin( part.roll )
	_local[0] = dx * cos + dy * sin
	_local[1] = -dx * sin + dy * cos
	_local[2] = z - part.center[2]
	return _local
}

function toWorld( part, x, y, z ) {
	const cos = Math.cos( part.roll )
	const sin = Math.sin( part.roll )
	_world[0] = part.center[0] + x * cos - y * sin
	_world[1] = part.center[1] + x * sin + y * cos
	_world[2] = part.center[2] + z
	return _world
}

// How wide a part is at a height of its own frame: the body's hips, an ear's point.
function wide( part, y ) {
	if ( part === BODY ) return 1 + 0.1 * smoothstep( 0.25, -0.65, y / BODY_RADII[1] )
	if ( part.tip === 1 ) return 1
	// A pointed ear narrows in a straight line from its foot to its tip: a triangle, not a leaf.
	const t = Math.min( 1, Math.max( -1, y / part.radii[1] ) )
	return Math.min( 1.6, mix( 1, part.tip, clamp01( ( t + 0.35 ) / 1.35 ) ) / Math.max( 0.16, Math.sqrt( 1 - t * t ) ) )
}
// An ear thins toward its tip half as fast as it narrows.
const deep = ( part, width ) => part === BODY ? width : mix( 1, width, 0.5 )

/** Below 0 inside the part, 0 on its surface. */
export function inside( part, x, y, z ) {
	const [lx, ly, lz] = toLocal( part, x, y, z )
	const [rx, ry, rz] = part.radii
	const width = wide( part, ly )
	const tall = part === BODY && ly < 0 ? ly / SQUASH : ly
	return ( lx / ( rx * width ) ) ** 2 + ( tall / ry ) ** 2 + ( lz / ( rz * deep( part, width ) ) ) ** 2 - 1
}

/** The point of the part's surface that the unit direction `dx, dy, dz` maps to, as `[x, y, z]`. */
export function surface( part, dx, dy, dz, target = [0, 0, 0] ) {
	const [rx, ry, rz] = part.radii
	let y = ry * dy
	if ( part === BODY && y < 0 ) y *= SQUASH
	const width = wide( part, y )
	const world = toWorld( part, rx * width * dx, y, rz * deep( part, width ) * dz )
	target[0] = world[0]
	target[1] = world[1]
	target[2] = world[2]
	return target
}

/** Outward normal of the part at a point on, or near, its surface. */
export function normalAt( part, x, y, z, target = [0, 0, 0] ) {
	const e = 0.002
	const nx = inside( part, x + e, y, z ) - inside( part, x - e, y, z )
	const ny = inside( part, x, y + e, z ) - inside( part, x, y - e, z )
	const nz = inside( part, x, y, z + e ) - inside( part, x, y, z - e )
	const scale = 1 / ( Math.sqrt( nx * nx + ny * ny + nz * nz ) || 1 )
	target[0] = nx * scale
	target[1] = ny * scale
	target[2] = nz * scale
	return target
}

/**
 * A point of the bare inside of an ear, on its front face: `u` and `v` run from -1 to 1
 * across and up it.
 */
export function innerEar( part, u, v, target = [0, 0, 0] ) {
	const [rx, ry, rz] = part.radii
	const y = v * ry * INNER_EAR[1]
	const width = wide( part, y )
	const x = u * rx * width * INNER_EAR[0]
	const front = rz * deep( part, width ) * Math.sqrt( Math.max( 0, 1 - ( x / ( rx * width ) ) ** 2 - ( y / ry ) ** 2 ) )
	const world = toWorld( part, x, y, front + 0.006 )
	target[0] = world[0]
	target[1] = world[1]
	target[2] = world[2]
	return target
}

const onBody = ( x, y, z ) => {
	const scale = 1 / Math.sqrt( x * x + y * y + z * z )
	return surface( BODY, x * scale, y * scale, z * scale )
}

/** Where the face sits on the body, and the places its markings are measured from. */
export const FACE = {
	nose: onBody( 0, -0.05, 1 ),
	mouth: onBody( 0, -0.15, 1 ),
	eyes: [onBody( -0.43, -0.01, 0.9 ), onBody( 0.43, -0.01, 0.9 )],
	brows: [onBody( -0.37, 0.24, 0.9 ), onBody( 0.37, 0.24, 0.9 )],
	blush: [onBody( -0.62, -0.21, 0.76 ), onBody( 0.62, -0.21, 0.76 )],
	cheeks: [onBody( -0.8, -0.32, 0.5 ), onBody( 0.8, -0.32, 0.5 )],
	belly: onBody( 0, -0.5, 0.86 ),
}
export const EYE_RADIUS = 0.145
/** An eye is an ellipsoid sunk a little into the skin: its radii in eye radii, across, up and out. */
export const EYE_SHAPE = [1, 1.14, 0.55]
const EYE_DEPTH = 0.012

/**
 * Where each eye sits, as the frame it is drawn in: `center`, and the axes `x` across, `y` up
 * and `z` out of the face. It is the frame three.js gives an object that looks along the
 * skin's normal.
 */
export const EYE_FRAMES = FACE.eyes.map( point => {
	const z = normalAt( BODY, ...point )
	const flat = Math.sqrt( z[0] * z[0] + z[2] * z[2] ) || 1
	const x = [z[2] / flat, 0, -z[0] / flat]
	const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]]
	return { center: point.map( ( value, axis ) => value - z[axis] * EYE_DEPTH ), x, y, z }
} )

// The fur of the lids: this share of the strands on each eye, rooted this far out from its
// middle (in eye radii) and this high over it.
const LID_SHARE = 0.009
const LID_REACH = 0.93
const LID_ROOT = 0.003
/** Where the lids meet when the eye is shut, in eye radii up from its middle. */
export const LIDS_MEET = -0.05

// A point of an eye `u` across and `v` up it, in eye radii, `lift` over it; and its normal there.
function eyePoint( { center, x, y, z }, u, v, lift, target ) {
	const across = u * EYE_RADIUS * EYE_SHAPE[0]
	const up = v * EYE_RADIUS * EYE_SHAPE[1]
	const out = Math.sqrt( Math.max( 0, 1 - u * u - v * v ) ) * EYE_RADIUS * EYE_SHAPE[2] + lift
	for ( let axis = 0; axis < 3; axis++ ) target[axis] = center[axis] + x[axis] * across + y[axis] * up + z[axis] * out
	return target
}
function eyeNormal( { x, y, z }, u, v, target ) {
	const across = u / EYE_SHAPE[0]
	const up = v / EYE_SHAPE[1]
	const out = Math.sqrt( Math.max( 0, 1 - u * u - v * v ) ) / EYE_SHAPE[2]
	const scale = 1 / Math.sqrt( across * across + up * up + out * out )
	for ( let axis = 0; axis < 3; axis++ ) target[axis] = ( x[axis] * across + y[axis] * up + z[axis] * out ) * scale
	return target
}

export const nearest = ( x, y, z, [a, b] ) => Math.min( distance( x, y, z, a ), distance( x, y, z, b ) )

// The n-th number of the Halton sequence: points that fill the unit square evenly, in any number.
function halton( index, base ) {
	let result = 0
	let fraction = 1 / base
	for ( let i = index; i > 0; i = Math.floor( i / base ) ) {
		result += fraction * ( i % base )
		fraction /= base
	}
	return result
}

/**
 * Plants `count` hairs over the parts. A root keeps its place whatever the hairstyle, so a
 * new one only moves the homes and the strands spring from one to the next.
 * Returns flat arrays, per hair: `roots` and `normals` (xyz), `parts` (index), `along` (how
 * far up an ear or down the tail, from -1 to 1) and `rolls` (four numbers in 0..1). The
 * hairs of the lids come last, from `lidStart`.
 */
export function plantFur( count ) {
	const lidQuota = Math.round( count * LID_SHARE )
	const fur = {
		count,
		roots: new Float32Array( count * 3 ),
		normals: new Float32Array( count * 3 ),
		parts: new Uint8Array( count ),
		along: new Float32Array( count ),
		rolls: new Float32Array( count * 4 ),
	}
	const point = [0, 0, 0]
	const normal = [0, 0, 0]
	let hair = 0

	PARTS.forEach( ( part, partIndex ) => {
		// The body, listed first, takes what the other parts leave.
		const quota = part === BODY ? count - lidQuota * 2 - PARTS.slice( 1 ).reduce( ( sum, other ) => sum + Math.round( other.share * count ), 0 ) : Math.round( part.share * count )
		const end = hair + quota
		for ( let sample = 1; hair < end && sample < quota * 14; sample++ ) {
			const dy = 1 - 2 * halton( sample, 2 )
			const angle = TAU * halton( sample, 3 ) + partIndex
			const ring = Math.sqrt( 1 - dy * dy )
			const [x, y, z] = surface( part, ring * Math.cos( angle ), dy, ring * Math.sin( angle ), point )

			// Nothing grows inside another part, over an eye, or inside an ear. The underside has
			// its fur too, pressed flat on the floor: it shows when the mascot rolls over.
			if ( PARTS.some( other => other !== part && inside( other, x, y, z ) < 0.02 ) ) continue
			if ( part === BODY && nearest( x, y, z, FACE.eyes ) < EYE_RADIUS * 0.82 ) continue
			if ( part === EAR_LEFT || part === EAR_RIGHT ) {
				const [lx, ly, lz] = toLocal( part, x, y, z )
				const width = part.radii[0] * wide( part, ly ) * INNER_EAR[0]
				if ( lz > 0.02 && ( lx / width ) ** 2 + ( ly / ( part.radii[1] * INNER_EAR[1] ) ) ** 2 < 1 ) continue
			}

			normalAt( part, x, y, z, normal )
			fur.roots.set( point, hair * 3 )
			fur.normals.set( normal, hair * 3 )
			fur.parts[hair] = partIndex
			fur.along[hair] = part === TAIL ? ( part.center[2] - z ) / part.radii[2] : dy
			fur.rolls.set( [random(), random(), random(), random()], hair * 4 )
			hair++
		}
	} )

	// The lids, listed last from `lidStart`: a short fur over the front of each eye. The demo
	// shows it only where a lid has closed over the eye.
	fur.lidStart = hair
	EYE_FRAMES.forEach( ( frame, eye ) => {
		for ( let sample = 1; sample <= lidQuota; sample++ ) {
			const reach = LID_REACH * Math.sqrt( halton( sample, 2 ) )
			const angle = TAU * halton( sample, 3 ) + eye
			const u = reach * Math.cos( angle )
			const v = reach * Math.sin( angle )
			fur.roots.set( eyePoint( frame, u, v, LID_ROOT, point ), hair * 3 )
			fur.normals.set( eyeNormal( frame, u, v, normal ), hair * 3 )
			fur.parts[hair] = 0
			fur.along[hair] = 0
			fur.rolls.set( [random(), random(), random(), random()], hair * 4 )
			hair++
		}
	} )

	fur.count = hair
	return fur
}

/**
 * The rest pose of a hair of a lid: short whatever the style, lying over the eye, away from
 * where the lids meet.
 */
function styleLidHair( fur, hair, points, style, lengthScale, homes, hairs ) {
	const [rx, ry, rz] = fur.roots.subarray( hair * 3, hair * 3 + 3 )
	const [nx, ny, nz] = fur.normals.subarray( hair * 3, hair * 3 + 3 )
	const frame = EYE_FRAMES[rx > 0 ? 1 : 0]
	const dx = rx - frame.center[0]
	const dy = ry - frame.center[1]
	const dz = rz - frame.center[2]
	const u = ( dx * frame.x[0] + dy * frame.x[1] + dz * frame.x[2] ) / ( EYE_RADIUS * EYE_SHAPE[0] )
	const v = ( dx * frame.y[0] + dy * frame.y[1] + dz * frame.y[2] ) / ( EYE_RADIUS * EYE_SHAPE[1] )
	const vm = v - LIDS_MEET
	const away = Math.sqrt( u * u + vm * vm )
	const su = away > 0.1 ? u / away : 0
	const sv = away > 0.1 ? vm / away : -1
	let gx = frame.x[0] * su + frame.y[0] * sv
	let gy = frame.x[1] * su + frame.y[1] * sv
	let gz = frame.x[2] * su + frame.y[2] * sv
	const outward = gx * nx + gy * ny + gz * nz
	gx -= nx * outward
	gy -= ny * outward
	gz -= nz * outward
	const combed = 1 / ( Math.sqrt( gx * gx + gy * gy + gz * gz ) || 1 )

	const length = Math.min( 0.05, Math.max( 0.022, style.length * lengthScale * 0.16 ) ) * ( 0.8 + 0.4 * fur.rolls[hair * 4] )
	const steps = points - 1
	let x = rx
	let y = ry
	let z = rz
	let offset = hair * points * 3
	homes[offset] = x
	homes[offset + 1] = y
	homes[offset + 2] = z
	for ( let i = 1; i < points; i++ ) {
		// It stands up a little from the lid, and lies down on it toward the tip.
		const lift = mix( 0.5, 0.05, i / steps )
		const step = length / steps
		x += ( nx * lift + gx * combed * ( 1 - lift ) ) * step
		y += ( ny * lift + gy * combed * ( 1 - lift ) ) * step
		z += ( nz * lift + gz * combed * ( 1 - lift ) ) * step
		offset += 3
		homes[offset] = x
		homes[offset + 1] = y
		homes[offset + 2] = z
	}
	hairs[hair * 4] = nx
	hairs[hair * 4 + 1] = ny
	hairs[hair * 4 + 2] = nz
	hairs[hair * 4 + 3] = length
}

/**
 * `length` in world units; `lift` 1 stands a hair on end, 0 lays it on the skin. A `punk`
 * style gathers hairs into spikes: one crest of them (`mohawk`), or all over (`spikes`).
 */
export const STYLES = {
	fluffy: { label: 'Fluffy', length: 0.3, lift: 0.6, droop: 0.55, lay: 0.25, curl: 0.13, twist: 1.1, jitter: 0.3 },
	sleek: { label: 'Sleek', length: 0.34, lift: 0.2, droop: 0.2, lay: 1, curl: 0.02, twist: 1, jitter: 0.05 },
	curly: { label: 'Curly', length: 0.3, lift: 0.62, droop: 0.12, lay: 0.1, curl: 0.55, twist: 2.3, jitter: 0.2 },
	punky: { label: 'Punky', punk: 'mohawk', length: 0.13, lift: 0.3, droop: 0.1, lay: 1, curl: 0, twist: 0, jitter: 0.04 },
	punkier: { label: 'Punkier', punk: 'spikes', length: 0.24, lift: 1, droop: 0, lay: 0, curl: 0, twist: 0, jitter: 0.03 },
}

/**
 * Where the spikes of a punk style stand: `foot` on the skin, `tip` in the air, and `reach`,
 * how far around its foot a hair still joins the spike.
 */
function punkSpikes( kind, scale ) {
	const spikes = []
	const add = ( dx, dy, dz, length, reach, sway = 0 ) => {
		const unit = 1 / Math.sqrt( dx * dx + dy * dy + dz * dz )
		const foot = surface( BODY, dx * unit, dy * unit, dz * unit )
		const normal = normalAt( BODY, ...foot )
		spikes.push( { foot, reach, tip: [foot[0] + normal[0] * length + sway, foot[1] + normal[1] * length, foot[2] + normal[2] * length] } )
	}
	if ( kind === 'spikes' ) {
		// Liberty spikes all over: an even lattice of sixty.
		for ( let i = 0; i < 60; i++ ) {
			const dy = 1 - ( 2 * ( i + 0.5 ) ) / 60
			const ring = Math.sqrt( 1 - dy * dy )
			add( ring * Math.cos( i * 2.399963 ), dy, ring * Math.sin( i * 2.399963 ), 0.66 * scale, Infinity )
		}
	} else {
		// One crest of spikes from the forehead, over the top, down the back, leaning left and right in turn.
		for ( let i = 0; i < 10; i++ ) {
			const angle = mix( -0.7, 2.15, i / 9 )
			const length = mix( 1.15, 0.65, i / 9 ) * scale
			add( 0, Math.cos( angle ), -Math.sin( angle ), length, 0.24, ( i % 2 ? 0.26 : -0.26 ) * length )
		}
	}
	return spikes
}

/**
 * Rest pose of every hair in a style: `points` positions per hair, written to `homes`, and
 * each hair's normal and length to `hairs` (xyz, w).
 */
export function styleFur( fur, points, style, lengthScale, homes, hairs ) {
	const steps = points - 1
	const spikes = style.punk ? punkSpikes( style.punk, lengthScale ) : null
	const normal = [0, 0, 0]

	for ( let hair = 0; hair < fur.count; hair++ ) {
		if ( hair >= fur.lidStart ) {
			styleLidHair( fur, hair, points, style, lengthScale, homes, hairs )
			continue
		}
		const part = PARTS[fur.parts[hair]]
		const rx = fur.roots[hair * 3]
		const ry = fur.roots[hair * 3 + 1]
		const rz = fur.roots[hair * 3 + 2]
		const nx = fur.normals[hair * 3]
		const ny = fur.normals[hair * 3 + 1]
		const nz = fur.normals[hair * 3 + 2]
		const rollA = fur.rolls[hair * 4]
		const rollB = fur.rolls[hair * 4 + 1]
		const rollC = fur.rolls[hair * 4 + 2]
		const rollD = fur.rolls[hair * 4 + 3]

		// Short on the face so it stays readable, long on the cheeks and the tuft on top.
		let length = style.length * lengthScale * part.length * ( 0.82 + 0.36 * rollA )
		let face = 0
		if ( part === BODY ) {
			face = 1 - smoothstep( 0.35, 0.95, distance( rx, ry, rz, FACE.nose ) )
			length *= mix( 1, 0.45, face )
			length *= mix( 0.5, 1, smoothstep( EYE_RADIUS, 0.34, nearest( rx, ry, rz, FACE.eyes ) ) )
			length *= mix( 0.3, 1, smoothstep( 0.04, 0.26, Math.min( distance( rx, ry, rz, FACE.nose ), distance( rx, ry, rz, FACE.mouth ) ) ) )
			length *= 1 + 0.5 * smoothstep( 0.94, 0.995, ny )
			length *= 1 + 0.24 * ( 1 - smoothstep( 0.1, 0.45, nearest( rx, ry, rz, FACE.cheeks ) ) )
		}

		// The way the fur is combed over the skin: down the body, and away from the nose.
		let gx = 0
		let gy = -0.75
		let gz = -0.3
		if ( part === BODY ) {
			const away = 1.3 * face / ( distance( rx, ry, rz, FACE.nose ) || 1 )
			gx += ( rx - FACE.nose[0] ) * away
			gy += ( ry - FACE.nose[1] ) * away
			gz += ( rz - FACE.nose[2] ) * away
		} else {
			gx = rx - part.center[0]
			gy = ry - part.center[1] + ( part === TAIL ? 0 : 0.2 )
			gz = rz - part.center[2] - ( part === TAIL ? 0.2 : 0 )
		}
		const outward = gx * nx + gy * ny + gz * nz
		gx -= nx * outward
		gy -= ny * outward
		gz -= nz * outward
		const combed = 1 / ( Math.sqrt( gx * gx + gy * gy + gz * gz ) || 1 )
		gx *= combed
		gy *= combed
		gz *= combed

		let { lay, droop, curl } = style
		let dx = nx * style.lift + gx * ( 1 - style.lift ) + ( rollB - 0.5 ) * style.jitter
		let dy = ny * style.lift + gy * ( 1 - style.lift ) + ( rollC - 0.5 ) * style.jitter
		let dz = nz * style.lift + gz * ( 1 - style.lift ) + ( rollD - 0.5 ) * style.jitter

		// Every hair around a spike points straight at its tip. The face keeps its short fur.
		if ( spikes && part === BODY && face < 0.5 ) {
			let spike = null
			let closest = Infinity
			for ( const candidate of spikes ) {
				const d = distance( rx, ry, rz, candidate.foot )
				if ( d < candidate.reach && d < closest ) {
					closest = d
					spike = candidate
				}
			}
			if ( spike ) {
				dx = spike.tip[0] - rx
				dy = spike.tip[1] - ry
				dz = spike.tip[2] - rz
				length = Math.sqrt( dx * dx + dy * dy + dz * dz ) * ( 0.9 + 0.1 * rollA )
				lay = droop = curl = 0
			}
		}

		// Two axes across the hair, for its curl.
		const ax = dy * nz - dz * ny
		const ay = dz * nx - dx * nz
		const az = dx * ny - dy * nx
		const bx = dy * az - dz * ay
		const by = dz * ax - dx * az
		const bz = dx * ay - dy * ax
		const across = 1 / ( Math.sqrt( ax * ax + ay * ay + az * az ) || 1 )
		const beside = 1 / ( Math.sqrt( bx * bx + by * by + bz * bz ) || 1 )
		const phase = rollD * TAU

		const segment = length / steps
		let x = rx
		let y = ry
		let z = rz
		let offset = hair * points * 3
		homes[offset] = x
		homes[offset + 1] = y
		homes[offset + 2] = z

		for ( let i = 1; i < points; i++ ) {
			const turn = phase + i * style.twist
			const curlA = Math.cos( turn ) * curl * across
			const curlB = Math.sin( turn ) * curl * beside
			dx += ( gx * lay ) / steps + ax * curlA + bx * curlB
			dy += ( gy * lay - droop ) / steps + ay * curlA + by * curlB
			dz += ( gz * lay ) / steps + az * curlA + bz * curlB
			const unit = segment / ( Math.sqrt( dx * dx + dy * dy + dz * dz ) || 1 )
			x += dx * unit
			y += dy * unit
			z += dz * unit

			// A hair lies on the body, never in it, and never under the floor.
			for ( let pass = 0; pass < 3; pass++ ) {
				const depth = 0.03 - inside( BODY, x, y, z )
				if ( depth <= 0 ) break
				normalAt( BODY, x, y, z, normal )
				x += normal[0] * depth * 0.4
				y += normal[1] * depth * 0.4
				z += normal[2] * depth * 0.4
			}
			if ( y < GROUND ) y = GROUND

			offset += 3
			homes[offset] = x
			homes[offset + 1] = y
			homes[offset + 2] = z
		}

		hairs[hair * 4] = nx
		hairs[hair * 4 + 1] = ny
		hairs[hair * 4 + 2] = nz
		hairs[hair * 4 + 3] = length
	}
}
