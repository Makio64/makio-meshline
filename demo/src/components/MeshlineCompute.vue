<template>
	<aside
		v-show="!noUI"
		class="MeshlineComputeGui"
		:data-open="params.open ? 'true' : 'false'"
		:style="{ '--topo-accent': accent }"
		aria-label="Fur controls"
		@pointerdown.stop
	>
		<header class="MeshlineComputeGui__header">
			<div class="MeshlineComputeGui__titleGroup">
				<span class="MeshlineComputeGui__dot" aria-hidden="true" />
				<span class="MeshlineComputeGui__title">Groom</span>
				<span class="MeshlineComputeGui__badge" aria-live="polite">
					{{ styleLabel }} · {{ strandsLabel }} strands
				</span>
			</div>
			<button
				type="button"
				class="MeshlineComputeGui__collapse"
				:aria-expanded="String( params.open )"
				:aria-label="params.open ? 'Collapse fur controls' : 'Expand fur controls'"
				:title="params.open ? 'Collapse controls' : 'Expand controls'"
				@click="params.open = !params.open"
			>
				<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
					<path d="M2.5 4.25L6 7.75L9.5 4.25" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
				</svg>
			</button>
		</header>

		<div class="MeshlineComputeGui__telemetry" role="status" aria-live="polite">
			<div class="MeshlineComputeGui__stat">
				<span class="MeshlineComputeGui__statLabel">Strands</span>
				<strong class="MeshlineComputeGui__statValue">{{ strandsLabel }}</strong>
			</div>
			<div class="MeshlineComputeGui__stat">
				<span class="MeshlineComputeGui__statLabel">Points</span>
				<strong class="MeshlineComputeGui__statValue">{{ pointsLabel }}</strong>
			</div>
			<div class="MeshlineComputeGui__stat">
				<span class="MeshlineComputeGui__statLabel">Mood</span>
				<strong class="MeshlineComputeGui__statValue">{{ params.mood }}</strong>
			</div>
		</div>

		<div v-show="params.open" class="MeshlineComputeGui__body">
			<div class="MeshlineComputeGui__toggles" role="group" aria-label="Hairstyle">
				<button
					v-for="style in api.styles"
					:key="style.id"
					type="button"
					class="MeshlineComputeGui__toggle"
					:data-control-id="`style-${style.id}`"
					:aria-pressed="String( params.style === style.id )"
					@click="api.setStyle( style.id )"
				>
					{{ style.label }}
				</button>
			</div>

			<div class="MeshlineComputeGui__swatches" role="group" aria-label="Coat">
				<button
					v-for="coat in api.coats"
					:key="coat.id"
					type="button"
					class="MeshlineComputeGui__swatch"
					:data-control-id="`coat-${coat.id}`"
					:style="{ '--swatch': coat.colors[0], '--swatch-other': coat.colors[1] }"
					:aria-pressed="String( params.coat === coat.id )"
					:aria-label="coat.label"
					:title="coat.label"
					@click="api.setCoat( coat.id )"
				/>
			</div>

			<div
				v-for="row in rows"
				:key="row.id"
				class="MeshlineComputeGui__row"
				role="group"
				:aria-label="row.label"
			>
				<span class="MeshlineComputeGui__rowLabel" aria-hidden="true">{{ row.label }}</span>
				<button
					v-for="option in row.options"
					:key="option.id"
					type="button"
					class="MeshlineComputeGui__toggle"
					:data-control-id="`${row.id}-${option.id}`"
					:aria-pressed="String( row.value === option.id )"
					@click="row.pick( option.id )"
				>
					{{ option.label }}
				</button>
			</div>

			<div class="MeshlineComputeGui__sliders">
				<div
					v-for="slider in sliders"
					:key="slider.id"
					class="MeshlineComputeGui__control"
					:style="{ '--slider-progress': slider.progress }"
				>
					<div class="MeshlineComputeGui__controlHeader">
						<label :for="slider.id">{{ slider.label }}</label>
						<strong>{{ slider.display }}</strong>
					</div>
					<input
						:id="slider.id"
						type="range"
						:min="slider.min"
						:max="slider.max"
						:step="slider.step"
						:value="slider.value"
						:aria-valuetext="slider.ariaText"
						@input="slider.onInput( Number( $event.target.value ) )"
						@change="slider.onChange && slider.onChange( Number( $event.target.value ) )"
					>
				</div>
			</div>

			<div class="MeshlineComputeGui__actions">
				<button type="button" class="MeshlineComputeGui__action" data-control-id="shake" @click="api.shake()">
					<span>Shake</span><kbd>Space</kbd>
				</button>
				<button type="button" class="MeshlineComputeGui__action" data-control-id="roll" @click="api.roll()">
					<span>Roll</span><kbd>R</kbd>
				</button>
			</div>
		</div>
	</aside>
</template>

<script>
import { noUI } from '@/makio/utils/detect'

const POINTS_PER_STRAND = 10

const progressPercent = ( value, min, max ) => `${Math.max( 0, Math.min( 100, ( ( value - min ) / ( max - min ) ) * 100 ) ).toFixed( 1 )}%`
const thousands = value => value >= 1000 ? `${( value / 1000 ).toFixed( value % 1000 ? 1 : 0 )}k` : String( value )

export default {
	name: 'MeshlineComputeUI',
	props: {
		api: { type: Object, required: true },
	},
	data() {
		return {
			noUI,
		}
	},
	computed: {
		params() {
			return this.api.params
		},
		styleLabel() {
			return this.api.styles.find( style => style.id === this.params.style )?.label ?? ''
		},
		accent() {
			return this.api.coats.find( coat => coat.id === this.params.coat )?.accent ?? '#ff8fb0'
		},
		rows() {
			return [
				{ id: 'ears', label: 'Ears', options: this.api.earKinds, value: this.params.ears, pick: id => this.api.setEars( id ) },
				{ id: 'nose', label: 'Nose', options: this.api.noses, value: this.params.nose, pick: id => this.api.setNose( id ) },
			]
		},
		strandsLabel() {
			return thousands( this.params.strands )
		},
		pointsLabel() {
			return thousands( this.params.strands * POINTS_PER_STRAND )
		},
		sliders() {
			const { params } = this
			return [
				{
					id: 'groom-strands',
					label: 'Strands',
					min: 6000,
					max: 60000,
					step: 2000,
					value: params.strands,
					display: thousands( params.strands ),
					ariaText: `${params.strands} strands`,
					progress: progressPercent( params.strands, 6000, 60000 ),
					onInput: value => this.api.setStrands( value, false ),
					onChange: value => this.api.setStrands( value, true ),
				},
				{
					id: 'groom-length',
					label: 'Length',
					min: 0.5,
					max: 1.6,
					step: 0.05,
					value: params.length,
					display: `×${params.length.toFixed( 2 )}`,
					ariaText: `fur length ${params.length.toFixed( 2 )} times`,
					progress: progressPercent( params.length, 0.5, 1.6 ),
					onInput: value => this.api.setLength( value, false ),
					onChange: value => this.api.setLength( value, true ),
				},
				{
					id: 'groom-breeze',
					label: 'Breeze',
					min: 0,
					max: 1.5,
					step: 0.05,
					value: params.breeze,
					display: params.breeze.toFixed( 2 ),
					ariaText: `breeze ${params.breeze.toFixed( 2 )}`,
					progress: progressPercent( params.breeze, 0, 1.5 ),
					onInput: value => this.api.setBreeze( value ),
				},
			]
		},
	},
}
</script>

<style lang="stylus" scoped>
.MeshlineComputeGui
	--topo-accent #ff8fb0
	--slider-fill-color var(--topo-accent)
	position fixed
	top calc(18px + var(--sait, 0px))
	left calc(18px + var(--sail, 0px))
	z-index 24
	display grid
	gap 10px
	box-sizing border-box
	width unquote('min(292px, calc(100vw - 88px))')
	padding 12px 14px
	border 1px solid rgba(255, 255, 255, .9)
	border-radius 20px
	background rgba(255, 255, 255, .7)
	box-shadow 0 14px 34px rgba(120, 70, 110, .16), inset 0 1px 0 rgba(255, 255, 255, .8)
	backdrop-filter blur(16px)
	-webkit-backdrop-filter blur(16px)
	color #5a4658
	font 500 11px/1.25 'Inter', system-ui, -apple-system, sans-serif
	font-variant-numeric tabular-nums
	text-align left
	user-select none
	max-height unquote('calc(100vh - 36px - var(--sait, 0px))')
	overflow-y auto
	scrollbar-width none

	&__header
		display flex
		align-items center
		justify-content space-between
		gap 8px

	&__titleGroup
		display flex
		align-items center
		gap 7px
		min-width 0

	&__dot
		flex none
		width 7px
		height 7px
		border-radius 50%
		background var(--topo-accent)
		transition background .2s ease

	&__title
		color #4a3848
		font-size 10.5px
		font-weight 750
		letter-spacing .1em
		text-transform uppercase

	&__badge
		padding 3px 8px
		border 1px solid unquote('color-mix(in srgb, var(--topo-accent) 45%, transparent)')
		border-radius 999px
		background unquote('color-mix(in srgb, var(--topo-accent) 16%, transparent)')
		color #6b4a62
		font-size 9.5px
		font-weight 700
		letter-spacing .04em
		white-space nowrap
		transition border-color .2s ease, background .2s ease, color .2s ease

	&__collapse
		appearance none
		display inline-flex
		align-items center
		justify-content center
		width 26px
		height 26px
		padding 0
		border 1px solid rgba(90, 70, 88, .14)
		border-radius 9px
		background rgba(255, 255, 255, .6)
		color rgba(90, 70, 88, .8)
		cursor pointer
		transition background .16s ease, border-color .16s ease, color .16s ease

		svg
			transition transform .2s ease

		&[aria-expanded='false'] svg
			transform rotate(-90deg)

		&:hover
			border-color rgba(90, 70, 88, .3)
			background #fff
			color #4a3848

		&:focus-visible
			outline 2px solid var(--topo-accent)
			outline-offset 2px

	&__telemetry
		display grid
		grid-template-columns repeat(3, minmax(0, 1fr))
		gap 6px
		padding 7px 10px
		border 1px solid rgba(255, 255, 255, .7)
		border-radius 13px
		background unquote('color-mix(in srgb, var(--topo-accent) 12%, rgba(255, 255, 255, .6))')

	&__stat
		display grid
		gap 2px
		min-width 0

	&__statLabel
		color rgba(90, 70, 88, .62)
		font-size 9px
		font-weight 650
		letter-spacing .06em
		text-transform uppercase

	&__statValue
		color #4a3848
		font-size 13px
		font-weight 760
		letter-spacing -.02em

	&__body
		display grid
		gap 10px

	&__toggles
		display grid
		grid-template-columns repeat(3, minmax(0, 1fr))
		gap 5px

	&__row
		display flex
		align-items center
		gap 4px

		.MeshlineComputeGui__toggle
			flex 1 1 0
			min-width 0
			min-height 26px
			padding 0 2px
			font-size 8.5px
			letter-spacing .02em

	&__rowLabel
		flex none
		width 30px
		color rgba(90, 70, 88, .62)
		font-size 9px
		font-weight 650
		letter-spacing .06em
		text-transform uppercase

	&__toggle
		appearance none
		display inline-flex
		align-items center
		justify-content center
		gap 6px
		min-height 30px
		padding 0 4px
		border 1px solid rgba(90, 70, 88, .12)
		border-radius 11px
		background rgba(255, 255, 255, .55)
		color rgba(90, 70, 88, .78)
		font 650 9.5px/1 'Inter', system-ui, -apple-system, sans-serif
		letter-spacing .04em
		text-transform uppercase
		white-space nowrap
		cursor pointer
		transition border-color .16s ease, background .16s ease, color .16s ease

		&:hover
			background #fff
			color #4a3848

		&:focus-visible
			outline 2px solid var(--topo-accent)
			outline-offset 2px

		&[aria-pressed='true']
			border-color var(--topo-accent)
			background unquote('color-mix(in srgb, var(--topo-accent) 30%, #fff)')
			color #4a3848

	&__swatches
		display flex
		justify-content space-between
		gap 6px
		padding 0 2px

	&__swatch
		appearance none
		width 28px
		height 28px
		padding 0
		border 3px solid #fff
		border-radius 50%
		background linear-gradient(135deg, var(--swatch) 0 52%, var(--swatch-other) 52% 100%)
		box-shadow 0 0 0 1px rgba(90, 70, 88, .14)
		cursor pointer
		transition transform .16s ease, box-shadow .16s ease

		&:hover
			transform scale(1.1)

		&:focus-visible
			outline 2px solid var(--topo-accent)
			outline-offset 2px

		&[aria-pressed='true']
			box-shadow 0 0 0 2px var(--topo-accent)

	&__actions
		display grid
		grid-template-columns repeat(2, minmax(0, 1fr))
		gap 6px

	&__action
		appearance none
		display flex
		align-items center
		justify-content center
		gap 8px
		min-height 34px
		border 0
		border-radius 12px
		background var(--topo-accent)
		color #fff
		font 700 11px/1 'Inter', system-ui, -apple-system, sans-serif
		letter-spacing .05em
		text-transform uppercase
		text-shadow 0 1px 0 rgba(90, 40, 70, .25)
		cursor pointer
		transition transform .12s ease, filter .16s ease

		kbd
			padding 2px 5px
			border-radius 5px
			background rgba(255, 255, 255, .3)
			font inherit
			font-size 9.5px

		&:hover
			filter brightness(1.05)

		&:active
			transform scale(.97)

		&:focus-visible
			outline 2px solid #4a3848
			outline-offset 2px

	&__sliders
		display grid
		gap 8px

	&__control
		display grid
		gap 3px

	&__controlHeader
		display flex
		align-items baseline
		justify-content space-between
		gap 8px

		label
			color rgba(90, 70, 88, .8)
			font-size 10px
			font-weight 600
			letter-spacing .02em
			cursor pointer

		strong
			color #4a3848
			font-size 10.5px
			font-weight 700

	input[type='range']
		--slider-track-size 4px
		--slider-thumb-size 13px
		--slider-track-radius 999px
		--slider-thumb-radius 50%
		--slider-track-color rgba(90, 70, 88, .14)
		--slider-thumb-color #fff
		appearance none
		inline-size 100%
		block-size 18px
		margin 0
		padding 0
		border 0
		border-radius 0
		background transparent
		cursor pointer

	input[type='range']::-webkit-slider-runnable-track
		block-size var(--slider-track-size)
		border 0
		border-radius var(--slider-track-radius)
		background linear-gradient(to right, var(--slider-fill-color) 0 var(--slider-progress), var(--slider-track-color) var(--slider-progress) 100%)

	input[type='range']::-webkit-slider-thumb
		-webkit-appearance none
		appearance none
		inline-size var(--slider-thumb-size)
		block-size var(--slider-thumb-size)
		margin-block-start calc((var(--slider-track-size) - var(--slider-thumb-size)) / 2)
		border 2px solid var(--slider-fill-color)
		border-radius var(--slider-thumb-radius)
		background var(--slider-thumb-color)
		box-shadow 0 2px 6px rgba(90, 50, 80, .25)
		transition transform .12s ease

	input[type='range']:hover::-webkit-slider-thumb
		transform scale(1.12)

	input[type='range']::-moz-range-track
		block-size var(--slider-track-size)
		border 0
		border-radius var(--slider-track-radius)
		background var(--slider-track-color)

	input[type='range']::-moz-range-progress
		block-size var(--slider-track-size)
		border-radius var(--slider-track-radius)
		background var(--slider-fill-color)

	input[type='range']::-moz-range-thumb
		inline-size var(--slider-thumb-size)
		block-size var(--slider-thumb-size)
		border 2px solid var(--slider-fill-color)
		border-radius var(--slider-thumb-radius)
		background var(--slider-thumb-color)
		box-shadow 0 2px 6px rgba(90, 50, 80, .25)

	input[type='range']:focus-visible
		outline 2px solid var(--slider-fill-color)
		outline-offset 3px

@media (max-width: 700px)
	.MeshlineComputeGui
		top calc(12px + var(--sait, 0px))
		left calc(12px + var(--sail, 0px))
		width unquote('min(272px, calc(100vw - 72px))')
		padding 10px 12px
		gap 8px

@media (prefers-reduced-motion: reduce)
	.MeshlineComputeGui
		&__dot,
		&__badge,
		&__collapse,
		&__collapse svg,
		&__toggle,
		&__swatch,
		&__action,
		input[type='range']::-webkit-slider-thumb
			transition none
</style>

<style lang="stylus">
// The hint takes the top of the page, centred in the room the controls leave until the page is
// wide (they end 310px from the left, the Demos button starts 106px from the right), and the foot
// of a narrow page.
.DemoHint[data-beside-controls]
	left 50%
	transform translateX(-50%)
	&.is-hidden
		transform translate(-50%, -4px)
	@media (min-width: 701px) and (max-width: 1100px)
		left calc(50% + 102px)
		// As wide as its text rather than the room right of `left`, up to the room it has.
		width max-content
		max-width calc(100vw - 440px)
	@media (max-width: 700px)
		top auto
		bottom calc(156px + var(--saib, 0px))
</style>
