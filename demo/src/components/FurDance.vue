<template>
	<aside
		v-show="!noUI && !( phone && params.sound && params.soundOpen )"
		ref="style"
		class="FurPanel"
		:data-open="String( params.open )"
		:data-scope="String( params.sound && params.soundScope )"
		:style="coat"
		aria-label="Fur Dance controls"
		@pointerdown.stop
		@touchstart.stop.passive
		@wheel.stop.passive
	>
		<button
			type="button"
			class="FurPanel__head"
			:aria-expanded="String( params.open )"
			:aria-label="params.open ? 'Collapse the controls' : 'Expand the controls'"
			@click="toggleStyle"
		>
			<span class="FurPanel__mark" aria-hidden="true" />
			<span class="FurPanel__title">Style</span>
			<span class="FurPanel__note" aria-live="polite">{{ moveLabel }}</span>
			<svg class="FurPanel__chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
				<path d="M2.5 4.25L6 7.75L9.5 4.25" />
			</svg>
		</button>

		<div v-show="params.open" class="FurPanel__body">
			<section class="FurPanel__group" aria-label="Dance">
				<h2>Dance</h2>
				<div class="FurPanel__moves">
					<button
						v-for="( move, index ) in api.moves"
						:key="move.id"
						type="button"
						class="FurPanel__move"
						:data-control-id="`move-${move.id}`"
						:aria-pressed="String( params.move === move.id )"
						:disabled="!params.loaded.includes( move.id )"
						:title="`${move.label} (${index + 1})`"
						@click="api.setMove( move.id )"
					>
						{{ move.label }}
					</button>
				</div>
				<div v-for="row in danceRows" :key="row.id" class="FurPanel__row">
					<label :for="`fur-${row.id}`">{{ row.label }}</label>
					<input
						:id="`fur-${row.id}`"
						type="range"
						:min="row.min"
						:max="row.max"
						:step="row.step"
						:value="params[row.key]"
						:data-control-id="row.id"
						:title="row.title"
						:aria-valuetext="percent( params[row.key] )"
						:style="{ '--fill': fill( params[row.key], row ) }"
						@input="row.set( Number( $event.target.value ) )"
					>
					<output :for="`fur-${row.id}`">{{ percent( params[row.key] ) }}</output>
				</div>
			</section>

			<section class="FurPanel__group" aria-label="Fur">
				<h2>Fur</h2>
				<div v-for="row in furRows" :key="row.id" class="FurPanel__row">
					<label :for="`fur-${row.id}`">{{ row.label }}</label>
					<input
						:id="`fur-${row.id}`"
						type="range"
						:min="row.min"
						:max="row.max"
						:step="row.step"
						:value="params[row.key]"
						:data-control-id="row.id"
						:title="row.title"
						:aria-valuetext="percent( params[row.key] )"
						:style="{ '--fill': fill( params[row.key], row ) }"
						@input="row.set( Number( $event.target.value ) )"
					>
					<output :for="`fur-${row.id}`">{{ percent( params[row.key] ) }}</output>
				</div>
				<div class="FurPanel__row" title="Each dance brings its own colours">
					<span class="FurPanel__label">Colours</span>
					<div class="FurPanel__coat">
						<label
							v-for="( slot, index ) in slots"
							:key="slot.id"
							class="FurPanel__stop"
							:style="{ left: `${( index + 0.5 ) * 25}%`, '--stop': params.colors[slot.id] }"
							:title="slot.title"
						>
							<input
								type="color"
								:value="params.colors[slot.id]"
								:data-control-id="`color-${slot.id}`"
								:aria-label="slot.title"
								@input="api.setColor( slot.id, $event.target.value )"
							>
						</label>
					</div>
				</div>
			</section>

			<section class="FurPanel__group" aria-label="Wall">
				<h2>Wall</h2>
				<div class="FurPanel__walls" role="group" aria-label="How the wall changes with each dance">
					<button
						v-for="wall in api.walls"
						:key="wall.id"
						type="button"
						class="FurPanel__move"
						:data-control-id="`wall-${wall.id}`"
						:aria-pressed="String( params.wall === wall.id )"
						:title="wall.title"
						@click="api.setWall( wall.id )"
					>
						{{ wall.label }}
					</button>
					<button type="button" class="FurPanel__move FurPanel__next" data-control-id="next-wall" title="Next wall (T)" aria-label="Next wall (T)" @click="api.nextWall()">
						<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
							<path d="M4.5 2.5L8 6L4.5 9.5" />
						</svg>
					</button>
				</div>
			</section>

			<section v-for="group in effects" :key="group.title" class="FurPanel__group" :aria-label="group.title">
				<h2>{{ group.title }}</h2>
				<div v-for="row in group.rows" :key="row.id" class="FurPanel__row" :data-off="String( !params[row.id] )">
					<button
						type="button"
						class="FurPanel__switch"
						:data-control-id="row.id"
						:aria-pressed="String( params[row.id] )"
						:disabled="row.disabled"
						:title="row.title"
						@click="api.setEffect( row.id, !params[row.id] )"
					>
						{{ row.label }}
					</button>
					<input
						type="range"
						min="0"
						:max="row.max"
						step="0.05"
						:value="params[row.amount]"
						:disabled="row.disabled"
						:aria-label="row.amountLabel"
						:aria-valuetext="percent( params[row.amount] )"
						:style="{ '--fill': fill( params[row.amount], { min: 0, max: row.max } ) }"
						@input="setAmount( row, Number( $event.target.value ) )"
					>
					<output>{{ percent( params[row.amount] ) }}</output>
				</div>
			</section>

			<section class="FurPanel__group" aria-label="Anti-aliasing">
				<h2>Anti-aliasing</h2>
				<div class="FurPanel__modes" role="group" aria-label="How the picture's edges are smoothed">
					<button
						v-for="mode in api.antialiasModes"
						:key="mode.id"
						type="button"
						class="FurPanel__move"
						:data-control-id="`aa-${mode.id}`"
						:aria-pressed="String( params.aa === mode.id )"
						:title="mode.title"
						@click="api.setAntialias( mode.id )"
					>
						{{ mode.label }}
					</button>
				</div>
			</section>

			<p class="FurPanel__credit">
				Dances motion captured by <a href="https://google.github.io/aistplusplus_dataset/" target="_blank" rel="noopener">AIST++</a> · CC BY 4.0
			</p>
		</div>
	</aside>

	<aside
		v-show="!noUI && params.sound && !( phone && params.open )"
		ref="sound"
		class="FurPanel FurPanel--sound"
		:data-open="String( params.soundOpen )"
		:data-scope="String( params.soundScope )"
		:style="coat"
		aria-label="Sound reactivity controls"
		@pointerdown.stop
		@touchstart.stop.passive
		@wheel.stop.passive
	>
		<button
			type="button"
			class="FurPanel__head"
			data-control-id="sound-collapse"
			:aria-expanded="String( params.soundOpen )"
			:aria-label="params.soundOpen ? 'Collapse the sound panel' : 'Expand the sound panel'"
			@click="toggleSoundPanel"
		>
			<span class="FurPanel__mark FurPanel__mark--sound" aria-hidden="true" />
			<span class="FurPanel__title">Sound</span>
			<span class="FurPanel__note" aria-live="polite">{{ params.soundSource === 'mic' ? 'Microphone' : 'Song' }}</span>
			<svg class="FurPanel__chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
				<path d="M2.5 4.25L6 7.75L9.5 4.25" />
			</svg>
		</button>

		<div v-show="params.soundOpen" class="FurPanel__body">
			<div class="FurPanel__actions">
				<button
					type="button"
					class="FurPanel__action"
					data-control-id="sound-scope"
					:aria-pressed="String( params.soundScope )"
					title="Show or hide what the detector hears, with its thresholds (D)"
					@click="api.toggleSoundScope()"
				>
					Scope <kbd>D</kbd>
				</button>
				<button
					type="button"
					class="FurPanel__action"
					data-control-id="sound-reset"
					:disabled="isSoundDefault"
					title="Puts every sound setting back"
					@click="api.resetSoundParams()"
				>
					Reset
				</button>
			</div>
			<section v-for="group in soundGroups" :key="group.title" class="FurPanel__group" :aria-label="group.title">
				<h2>{{ group.title }}</h2>
				<div v-for="row in group.rows" :key="row.id" class="FurPanel__row">
					<label :for="`fur-sound-${row.id}`">{{ row.label }}</label>
					<input
						:id="`fur-sound-${row.id}`"
						type="range"
						:min="row.min"
						:max="row.max"
						:step="row.step"
						:value="params[row.id]"
						:data-control-id="`sound-${row.id}`"
						:title="row.title"
						:aria-valuetext="formatSound( row )"
						:style="{ '--fill': fill( params[row.id], row ) }"
						@input="api.setSoundParam( row.id, Number( $event.target.value ) )"
					>
					<output :for="`fur-sound-${row.id}`">{{ formatSound( row ) }}</output>
				</div>
			</section>
		</div>
	</aside>

	<div v-show="!noUI" class="FurFps" aria-hidden="true">
		<strong>{{ fps || '–' }}</strong>
		<span>fps</span>
	</div>
</template>

<script>
import { noUI } from '@/makio/utils/detect'

const SOUND_GROUPS = [
	{
		title: 'Detector',
		rows: [
			{ id: 'volumeGain', label: 'Volume', min: 0, max: 3, step: 0.05, unit: 'pct', title: 'Overall volume sensitivity multiplier' },
			{ id: 'bassGain', label: 'Bass', min: 0, max: 3, step: 0.05, unit: 'pct', title: 'Low-frequency (86–680 Hz) bass envelope multiplier' },
			{ id: 'kickSens', label: 'Kick', min: 0.25, max: 2.5, step: 0.05, unit: 'pct', title: 'Soft-kick detection sensitivity (moves the white threshold line)' },
			{ id: 'hardSens', label: 'Hard kick', min: 0.25, max: 2.5, step: 0.05, unit: 'pct', title: 'Strong-kick detection sensitivity (moves the yellow threshold line)' },
			{ id: 'kickHold', label: 'Hold', min: 0.04, max: 0.6, step: 0.02, unit: 'sec2', title: 'Minimum cooldown before another hit can trigger' },
			{ id: 'kickTime', label: 'Release', min: 0.08, max: 1.2, step: 0.02, unit: 'sec2', title: 'How long each kick envelope stays active before decaying' },
		],
	},
	{
		title: 'Fur & stage',
		rows: [
			{ id: 'furPuff', label: 'Puff', min: 0, max: 3, step: 0.05, unit: 'pct', title: 'Continuous coat puffing from loudness and bass' },
			{ id: 'furKick', label: 'Whip', min: 0, max: 3, step: 0.05, unit: 'pct', title: 'Fur swirl, radial blast, beat shiver and wind gusts on hits' },
			{ id: 'coatGlow', label: 'Glow', min: 0, max: 3, step: 0.05, unit: 'pct', title: 'Rim light and studio wall glow surge from volume and kicks' },
			{ id: 'ringAmount', label: 'Rings', min: 0, max: 2.5, step: 0.05, unit: 'pct', title: 'Floor beat shockwave ring strength and brightness' },
			{ id: 'ringTime', label: 'Ring time', min: 0.2, max: 2, step: 0.05, unit: 'sec2', title: 'Seconds a shockwave ring takes to travel across the floor' },
		],
	},
	{
		title: 'Lens & clip',
		rows: [
			{ id: 'bloomSurge', label: 'Bloom', min: 0, max: 3, step: 0.05, unit: 'pct', title: 'Audio-reactive bloom boost on bass and kicks' },
			{ id: 'gammaRange', label: 'Gamma', min: 0, max: 3, step: 0.05, unit: 'pct', title: 'Audio-reactive gamma lift range' },
			{ id: 'contrastRange', label: 'Contrast', min: 0, max: 3, step: 0.05, unit: 'pct', title: 'Audio-reactive contrast punch range' },
			{ id: 'exposureRange', label: 'Flash', min: 0, max: 3, step: 0.05, unit: 'pct', title: 'Audio-reactive brightness flash range' },
			{ id: 'camPunch', label: 'Zoom', min: 0, max: 3, step: 0.05, unit: 'pct', title: 'Lens punch on kicks while the Clip camera films' },
			{ id: 'camHold', label: 'Shot', min: 1, max: 10, step: 0.5, unit: 'sec1', title: 'Minimum seconds a Clip camera shot holds before a hard kick cuts it' },
		],
	},
]

export default {
	name: 'FurDanceUI',
	props: {
		api: { type: Object, required: true },
	},
	data() {
		return {
			noUI,
			phone: false, // one panel at a time on a phone
			fps: 0,
			slots: [
				{ id: 'root', title: 'Root colour, at the skin' },
				{ id: 'middle', title: 'Middle colour, halfway along each hair' },
				{ id: 'tip', title: 'Tip colour, at the end of each hair' },
				{ id: 'accent', title: 'Accent colour, a few locks turn to it toward their tips' },
			],
			danceRows: [{ id: 'speed', key: 'speed', label: 'Speed', min: 0.25, max: 2, step: 0.05, title: 'How fast the dance plays', set: this.api.setSpeed }],
			furRows: [
				{ id: 'length', key: 'length', label: 'Length', min: 0.4, max: 1.6, step: 0.05, title: 'Grows or trims every hair from its root', set: this.api.setLength },
				{ id: 'face-length', key: 'faceLength', label: 'Face', min: 0.1, max: 1.6, step: 0.05, title: 'How long the hair grows on the head and face', set: this.api.setFaceLength },
			],
		}
	},
	computed: {
		params() {
			return this.api.params
		},
		moveLabel() {
			return this.api.moves.find( move => move.id === this.params.move )?.label ?? ''
		},
		coat() {
			const { colors } = this.params
			return { '--fur-root': colors.root, '--fur-middle': colors.middle, '--fur-tip': colors.tip, '--fur-accent': colors.accent }
		},
		soundGroups() {
			return SOUND_GROUPS
		},
		isSoundDefault() {
			const defaults = this.api.soundDefaults ?? {}
			return Object.entries( defaults ).every( ( [key, val] ) => Math.abs( ( this.params[key] ?? val ) - val ) < 1e-4 )
		},
		// Each effect: its name turns it on or off, its slider sets how much of it.
		effects() {
			return [
				{ title: 'Light', rows: [
					{ id: 'ao', label: 'Occlusion', amount: 'aoAmount', max: 1.5, amountLabel: 'Occlusion strength', title: 'Ambient occlusion (GTAO): darker under the dancer, under its long hair and between its limbs' },
					{ id: 'gi', label: 'Bounce', amount: 'giAmount', max: 2, amountLabel: 'Bounced light strength', title: this.params.canGI ? 'Bounced light (SSGI): the colours nearby surfaces send each other' : 'Bounced light needs a texture format this device cannot render', disabled: !this.params.canGI },
					{ id: 'shadows', label: 'Shadows', amount: 'softness', max: 1, amountLabel: 'Shadow softness', title: 'Soft shadows: the body\'s on its fur, and the fur\'s own on the floor. The slider sets how soft' },
				] },
				{ title: 'Lens', rows: [
					{ id: 'bloom', label: 'Bloom', amount: 'bloomAmount', max: 1.5, amountLabel: 'Bloom strength', title: 'Highlight halation: softly glows bright hair glints and floor rings' },
					{ id: 'blur', label: 'Motion blur', amount: 'blurAmount', max: 1.5, amountLabel: 'Motion blur length', title: 'Motion blur (B): fast moves smear, the longer the slider' },
					{ id: 'vignette', label: 'Vignette', amount: 'vignetteAmount', max: 1, amountLabel: 'Vignette strength', title: 'Vignette: the picture darkens toward its corners' },
				] },
			]
		},
	},
	mounted() {
		this.narrow = matchMedia( '(max-width: 720px)' )
		this.phone = this.narrow.matches
		this.narrow.addEventListener( 'change', this.onNarrow )
		this.frames = 0
		this.since = performance.now()
		this.progress = -1
		this.kick = -1
		this.frame = noUI ? 0 : requestAnimationFrame( this.onFrame )
	},
	beforeUnmount() {
		if ( this.frame ) cancelAnimationFrame( this.frame )
		this.narrow.removeEventListener( 'change', this.onNarrow )
	},
	methods: {
		percent( value ) {
			return `${Math.round( ( value ?? 0 ) * 100 )}%`
		},
		fill( value, { min, max } ) {
			return `${( ( value - min ) / ( max - min ) * 100 ).toFixed( 1 )}%`
		},
		formatSound( row ) {
			const value = this.params[row.id] ?? 0
			if ( row.unit === 'sec2' ) return `${value.toFixed( 2 )}s`
			if ( row.unit === 'sec1' ) return `${value.toFixed( 1 )}s`
			return this.percent( value )
		},
		// Moving an effect's slider turns it on.
		setAmount( row, value ) {
			if ( !this.params[row.id] ) this.api.setEffect( row.id, true )
			this.api.setAmount( row.amount, value )
		},
		onNarrow( { matches } ) {
			this.phone = matches
		},
		toggleStyle() {
			this.params.open = !this.params.open
			if ( this.params.open && window.innerWidth <= 720 ) this.params.soundOpen = false
		},
		toggleSoundPanel() {
			this.params.soundOpen = !this.params.soundOpen
			if ( this.params.soundOpen && window.innerWidth <= 720 ) this.params.open = false
		},
		onFrame( now ) {
			this.frame = requestAnimationFrame( this.onFrame )
			this.frames++
			const elapsed = now - this.since
			if ( elapsed >= 500 ) {
				// After a hidden tab, a gap is no frame rate.
				if ( elapsed < 2000 ) this.fps = Math.round( this.frames * 1000 / elapsed )
				this.frames = 0
				this.since = now
			}
			// The playing dance's button fills as the dance goes, and the sound's mark beats with the hits.
			const progress = this.api.dancer?.progress ?? 0
			if ( Math.abs( progress - this.progress ) > 0.002 ) {
				this.progress = progress
				this.$refs.style?.style.setProperty( '--dance-progress', progress.toFixed( 3 ) )
			}
			const kick = this.params.sound ? Math.min( 1, this.api.listener?.kick ?? 0 ) : 0
			if ( Math.abs( kick - this.kick ) > 0.02 ) {
				this.kick = kick
				this.$refs.sound?.style.setProperty( '--kick', kick.toFixed( 2 ) )
			}
		},
	},
}
</script>

<style lang="stylus" scoped>
// The page's own chrome: the Demos and Code pills, the controls at the top.
$glass = rgba(8, 9, 12, .72)
$line = rgba(255, 255, 255, .1)
$font = 'Inter', system-ui, -apple-system, sans-serif

.FurPanel
	--fur-root #c2341a
	--fur-middle #ff6a2b
	--fur-tip #ffd56e
	--fur-accent #ff4f9a
	--fur-fill unquote('linear-gradient(90deg, var(--fur-middle), var(--fur-tip))')
	position fixed
	top calc(18px + var(--sait, 0px))
	left calc(18px + var(--sail, 0px))
	z-index 24
	box-sizing border-box
	width unquote('min(280px, calc(100vw - 24px))')
	max-height unquote('calc(100vh - 88px - var(--sait, 0px) - var(--saib, 0px))')
	overflow-y auto
	overscroll-behavior contain
	scrollbar-width none
	border 1px solid $line
	border-radius 20px
	background $glass
	box-shadow 0 12px 30px rgba(0, 0, 0, .3)
	backdrop-filter blur(14px)
	-webkit-backdrop-filter blur(14px)
	color rgba(244, 245, 247, .62)
	font 500 12px/1.25 $font
	text-align left
	user-select none
	&::-webkit-scrollbar
		display none
	&[data-open='false']
		width auto

	&--sound
		top calc(70px + var(--sait, 0px))
		left auto
		right calc(18px + var(--sair, 0px))
		max-height unquote('calc(100vh - 148px - var(--sait, 0px) - var(--saib, 0px))')
		&[data-scope='true']
			@media (min-width: 721px)
				max-height unquote('calc(100vh - 376px - var(--sait, 0px) - var(--saib, 0px))')

	button
		appearance none
		margin 0
		cursor pointer
		&:disabled
			cursor default
		&:focus-visible
			outline 2px solid var(--fur-middle)
			outline-offset 2px

	&__head
		display flex
		align-items center
		gap 8px
		box-sizing border-box
		width 100%
		height 40px
		padding 0 14px 0 13px
		border 0
		border-radius 20px
		background transparent
		color inherit
		font inherit
		text-align left
		white-space nowrap
		transition background .16s ease
		&:hover
			background rgba(255, 255, 255, .04)
		&:focus-visible
			outline-offset -2px

	&__mark
		flex none
		width 10px
		height 10px
		border-radius 50%
		background linear-gradient(135deg, var(--fur-middle), var(--fur-tip))
		box-shadow inset 0 0 0 1px rgba(255, 255, 255, .25)
		&--sound
			transform unquote('scale(calc(1 + var(--kick, 0) * .5))')

	&__title
		color #fff
		font-weight 600

	&__note
		flex 1
		min-width 0
		overflow hidden
		text-overflow ellipsis

	&__chevron
		flex none
		margin-left 6px
		fill none
		stroke currentColor
		stroke-width 1.6
		stroke-linecap round
		stroke-linejoin round
		transition transform .2s ease
		[aria-expanded='false'] > &
			transform rotate(-90deg)

	&__body
		display grid
		padding 0 14px 12px

	&__group
		display grid
		padding 10px 0 6px
		border-top 1px solid rgba(255, 255, 255, .07)
		h2
			margin 0 0 6px
			color rgba(244, 245, 247, .38)
			font-size 11px
			font-weight 500
			letter-spacing .01em

	// One grid for every row of both panels, so their sliders line up.
	&__row
		display grid
		grid-template-columns 86px minmax(0, 1fr) 38px
		align-items center
		column-gap 10px
		min-height 28px
		label, .FurPanel__label
			overflow hidden
			text-overflow ellipsis
			white-space nowrap
			cursor pointer
		.FurPanel__label
			cursor default
		output
			color rgba(244, 245, 247, .5)
			font-size 11px
			font-variant-numeric tabular-nums
			text-align right
		&[data-off='true']
			input[type='range'], output
				opacity .4

	&__moves
		display grid
		grid-template-columns repeat(3, minmax(0, 1fr))
		gap 3px
		margin-bottom 6px

	&__move
		position relative
		overflow hidden
		min-width 0
		height 30px
		padding 0 4px
		border 0
		border-radius 10px
		background rgba(255, 255, 255, .035)
		color rgba(244, 245, 247, .62)
		font 500 11.5px/1 $font
		white-space nowrap
		text-overflow ellipsis
		transition background .16s ease, color .16s ease
		&::after
			content ''
			position absolute
			left 0
			bottom 0
			width unquote('calc(var(--dance-progress, 0) * 100%)')
			height 2px
			background var(--fur-fill)
			opacity 0
		&:hover:not(:disabled)
			background rgba(255, 255, 255, .07)
			color #fff
		&[aria-pressed='true']
			background rgba(255, 255, 255, .1)
			color #fff
			&::after
				opacity 1
		&:disabled
			opacity .3

	// The wall's transitions, then a step to its next layout; the ways to smooth the edges.
	&__walls, &__modes
		display grid
		grid-template-columns repeat(3, minmax(0, 1fr)) 30px
		gap 3px
		margin-bottom 4px
		.FurPanel__move::after
			display none

	&__modes
		grid-template-columns repeat(3, minmax(0, 1fr))

	&__next
		display grid
		place-items center
		padding 0
		svg
			fill none
			stroke currentColor
			stroke-width 1.6
			stroke-linecap round
			stroke-linejoin round

	&__switch
		display flex
		align-items center
		gap 8px
		min-width 0
		height 28px
		padding 0
		border 0
		background transparent
		color rgba(244, 245, 247, .5)
		font inherit
		white-space nowrap
		transition color .16s ease
		&::before
			content ''
			flex none
			box-sizing border-box
			width 10px
			height 10px
			border 1.5px solid rgba(255, 255, 255, .35)
			border-radius 50%
			transition border-color .16s ease, background .16s ease
		&:hover:not(:disabled)
			color #fff
		&[aria-pressed='true']
			color rgba(244, 245, 247, .9)
			&::before
				border-color transparent
				background linear-gradient(135deg, var(--fur-middle), var(--fur-tip))
		&:disabled
			opacity .4

	// The coat's gradient, root to accent, each colour a stop to pick.
	&__coat
		position relative
		grid-column 2 / 4
		height 6px
		margin 0 9px
		border-radius 999px
		background linear-gradient(90deg, var(--fur-root) 12.5%, var(--fur-middle) 37.5%, var(--fur-tip) 62.5%, var(--fur-accent) 87.5%)

	&__stop
		position absolute
		top 50%
		box-sizing border-box
		width 18px
		height 18px
		border 2px solid rgba(255, 255, 255, .92)
		border-radius 50%
		background var(--stop)
		box-shadow 0 1px 4px rgba(0, 0, 0, .45)
		transform translate(-50%, -50%)
		transition transform .16s ease, background-color .4s ease
		cursor pointer
		&:hover
			transform translate(-50%, -50%) scale(1.15)
		&:focus-within
			outline 2px solid var(--fur-middle)
			outline-offset 2px
		input
			position absolute
			inset 0
			width 100%
			height 100%
			padding 0
			border 0
			opacity 0
			cursor pointer

	&__actions
		display flex
		gap 4px
		padding 0 0 10px

	&__action
		display inline-flex
		align-items center
		gap 6px
		height 28px
		padding 0 11px
		border 0
		border-radius 10px
		background rgba(255, 255, 255, .05)
		color rgba(244, 245, 247, .62)
		font inherit
		transition background .16s ease, color .16s ease
		&:hover:not(:disabled)
			background rgba(255, 255, 255, .09)
			color #fff
		&[aria-pressed='true']
			background rgba(255, 255, 255, .12)
			color #fff
		&:disabled
			opacity .35
		kbd
			padding 2px 4px
			border 1px solid rgba(255, 255, 255, .18)
			border-radius 4px
			color rgba(255, 255, 255, .6)
			font 600 9px/1 system-ui, sans-serif

	input[type='range']
		appearance none
		-webkit-appearance none
		width 100%
		height 24px
		margin 0
		padding 0
		background transparent
		cursor pointer
		touch-action pan-x
		&:disabled
			cursor default
		&::-webkit-slider-runnable-track
			height 3px
			border-radius 999px
			background unquote('var(--fur-fill) 0 0 / var(--fill, 0%) 100% no-repeat, rgba(255, 255, 255, .14)')
		&::-webkit-slider-thumb
			-webkit-appearance none
			width 12px
			height 12px
			margin-top -4.5px
			border 0
			border-radius 50%
			background #fff
			box-shadow 0 1px 4px rgba(0, 0, 0, .5)
			transition transform .12s ease
		&:hover::-webkit-slider-thumb, &:active::-webkit-slider-thumb
			transform scale(1.2)
		&::-moz-range-track
			height 3px
			border-radius 999px
			background rgba(255, 255, 255, .14)
		&::-moz-range-progress
			height 3px
			border-radius 999px
			background var(--fur-fill)
		&::-moz-range-thumb
			width 12px
			height 12px
			border 0
			border-radius 50%
			background #fff
			box-shadow 0 1px 4px rgba(0, 0, 0, .5)
		&:focus-visible
			outline none
			&::-webkit-slider-thumb
				box-shadow 0 0 0 3px var(--fur-middle)
			&::-moz-range-thumb
				box-shadow 0 0 0 3px var(--fur-middle)

	&__credit
		margin 8px 0 0
		color rgba(244, 245, 247, .36)
		font-size 10.5px
		a
			color rgba(244, 245, 247, .62)

// At the corner facing the Code button, its twin.
.FurFps
	position fixed
	left calc(18px + var(--sail, 0px))
	bottom calc(18px + var(--saib, 0px))
	z-index 20
	box-sizing border-box
	display inline-flex
	align-items center
	gap 5px
	height 40px
	padding 0 14px
	border 1px solid $line
	border-radius 999px
	background $glass
	box-shadow 0 12px 30px rgba(0, 0, 0, .3)
	backdrop-filter blur(14px)
	-webkit-backdrop-filter blur(14px)
	color rgba(244, 245, 247, .5)
	font 500 12px/1 $font
	font-variant-numeric tabular-nums
	pointer-events none
	user-select none
	strong
		min-width 2ch
		color #fff
		font-weight 600
		text-align right

// The top controls widen past the panel on narrower pages: the panel goes under them.
@media (max-width: 1099px)
	.FurPanel
		top calc(70px + var(--sait, 0px))
		max-height unquote('calc(100vh - 140px - var(--sait, 0px) - var(--saib, 0px))')
		&--sound
			top calc(70px + var(--sait, 0px))

@media (max-width: 720px)
	.FurPanel
		top calc(58px + var(--sait, 0px))
		left calc(12px + var(--sail, 0px))
		max-height unquote('calc(100vh - 124px - var(--sait, 0px) - var(--saib, 0px))')
		// Down to the detector's scope, at the left above the demo's name.
		&[data-scope='true']
			max-height unquote('calc(100vh - 442px - var(--sait, 0px) - var(--saib, 0px))')
		&--sound
			top calc(58px + var(--sait, 0px))
			left auto
			right calc(12px + var(--sair, 0px))
	.FurFps
		left calc(12px + var(--sail, 0px))
		bottom calc(12px + var(--saib, 0px))
		height 38px
		padding 0 12px

@media (pointer: coarse)
	.FurPanel
		&__row
			min-height 40px
		&__move
			height 36px
		input[type='range']
			height 40px
			&::-webkit-slider-thumb
				width 18px
				height 18px
				margin-top -7.5px

@media (prefers-reduced-motion: reduce)
	.FurPanel
		&__head, &__chevron, &__move, &__switch, &__switch::before, &__stop, &__action
			transition none
		input[type='range']::-webkit-slider-thumb
			transition none
</style>

<style lang="stylus">
// The hint, centred under the controls at the top, and on a phone under the Style pill too.
.DemoHint[data-under-controls]
	top calc(68px + var(--sait, 0px))
	left 50%
	transform translateX(-50%)
	&.is-hidden
		transform translate(-50%, -4px)
	@media (max-width: 720px)
		top calc(108px + var(--sait, 0px))
</style>
