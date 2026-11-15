<!-- Simple BurgerButton by @makio64 || David Ronai -->
<template>
	<button
		type="button"
		class="BurgerButton"
		:class="{ cross: isOpen, spin }"
		:aria-expanded="String( isOpen )"
		:aria-label="isOpen ? 'Close demos' : undefined"
		aria-controls="examples-menu"
		:title="isOpen ? 'Close (Esc)' : 'Browse all demos (M)'"
		@click="toggle"
		@pointerenter="spin = true"
		@pointerleave="spin = false"
	>
		<span class="BurgerButton-icon" aria-hidden="true">
			<span />
			<span />
			<span />
		</span>
		<span class="BurgerButton-label">Demos</span>
	</button>
</template>

<script>
import { menuOpen } from '@/store'

export default {
	name: 'BurgerButton',
	props: {
		color: {
			type: String,
			default: 'white'
		},
		spacing: {
			type: String,
			default: '4'
		}
	},
	data() {
		return {
			// The cross spins only on a fresh hover, never while it morphs under the cursor.
			spin: false,
		}
	},
	computed: {
		isOpen() {
			return menuOpen.value
		},
	},
	methods: {
		toggle() {
			this.spin = false
			menuOpen.value = !menuOpen.value
		},
	},
}
</script>

<style lang="stylus" scoped>
.BurgerButton
	--ease-out cubic-bezier( 0.16, 1, 0.3, 1 )
	--spring cubic-bezier( 0.34, 1.56, 0.64, 1 )
	z-index 10000
	position fixed
	top calc( 18px + var( --sait, 0px ) )
	right calc( 18px + var( --sair, 0px ) )
	box-sizing border-box
	display inline-flex
	align-items center
	justify-content center
	gap 7px
	min-width 40px
	height 40px
	padding 0 13px
	appearance none
	cursor pointer
	user-select none
	-webkit-tap-highlight-color transparent
	border-radius 999px
	background rgba( 8, 9, 12, 0.7 )
	border 1px solid rgba( 255, 255, 255, 0.1 )
	box-shadow 0 12px 30px rgba( 0, 0, 0, 0.3 )
	backdrop-filter blur( 14px )
	-webkit-backdrop-filter blur( 14px )
	color rgba( 244, 245, 247, 0.78 )
	font 500 12px/1 'Inter', system-ui, -apple-system, sans-serif
	transition background 0.2s ease, border-color 0.2s ease, color 0.2s ease, box-shadow 0.3s ease, gap 0.3s var( --ease-out ), padding 0.3s var( --ease-out ), height 0.3s var( --ease-out ), min-width 0.3s var( --ease-out ), top 0.3s var( --ease-out ), right 0.3s var( --ease-out ), transform 0.35s var( --spring )

	&:hover,
	&:focus-visible
		background rgba( 20, 23, 32, 0.86 )
		border-color rgba( 255, 255, 255, 0.24 )
		color #ffffff
		outline none

	&:active
		transform scale( 0.92 )
		transition-duration 0.2s, 0.2s, 0.2s, 0.3s, 0.3s, 0.3s, 0.3s, 0.3s, 0.3s, 0.3s, 0.1s

	&:focus-visible
		outline 2px solid rgba( 255, 255, 255, 0.75 )
		outline-offset 2px

	// Open: a 32px round close button, centred on the menu header row like the search
	// field beside it, and flush with the cards' right edge.
	&.cross
		top calc( 18px + var( --sait, 0px ) )
		right calc( 16px + var( --sair, 0px ) )
		gap 0
		min-width 32px
		height 32px
		padding 0
		background rgba( 255, 255, 255, 0.04 )
		border-color rgba( 255, 255, 255, 0.16 )
		box-shadow 0 0 0 0 rgba( 255, 255, 255, 0 )
		color rgba( 244, 245, 247, 0.78 )

		&:hover,
		&:focus-visible
			background rgba( 255, 255, 255, 0.11 )
			border-color rgba( 255, 255, 255, 0.34 )
			box-shadow 0 0 0 4px rgba( 255, 255, 255, 0.06 )
			color #ffffff

.BurgerButton-icon
	position relative
	display inline-block
	width 14px
	height 12px
	flex-shrink 0

	// Hover spin. With no transition outside the cross, a click snaps it back at once,
	// which is invisible: the cross turned 90° is the same cross.
	.cross &
		transition transform 0.5s var( --spring )

	.cross.spin &
		transform rotate( 90deg )

	// Burger to cross in two beats: the bars meet in the middle, then turn.
	// Back again: they untwist first, then spread.
	span
		position absolute
		left 0
		width 14px
		height 1.5px
		border-radius 2px
		background currentColor
		transform-origin center
		transition top 0.2s var( --ease-out ) 0.13s, transform 0.2s var( --ease-out ), opacity 0.12s ease 0.1s

		&:first-child
			top 1px

		&:nth-child(2)
			top 5.25px
			transform-origin left center

		&:last-child
			top 9.5px

		.cross &
			transition top 0.18s var( --ease-out ), transform 0.42s var( --spring ) 0.14s, opacity 0.1s ease

// Closed hover: the middle bar draws in, a hint of a list.
.BurgerButton:not(.cross):hover .BurgerButton-icon span:nth-child(2)
	transform scaleX( 0.6 )

.BurgerButton.cross .BurgerButton-icon
	span:nth-child(2)
		opacity 0

	span:first-child,
	span:last-child
		top 5.25px

	span:first-child
		transform rotate( 45deg )

	span:last-child
		transform rotate( -45deg )

.BurgerButton-label
	max-width 4em
	overflow hidden
	white-space nowrap
	letter-spacing -0.01em
	transition max-width 0.3s var( --ease-out ), opacity 0.16s ease

	.cross &
		max-width 0
		opacity 0

@media (max-width: 640px)
	.BurgerButton
		top calc( 12px + var( --sait, 0px ) )
		right calc( 12px + var( --sair, 0px ) )
		height 34px
		min-width 34px
		padding 0 11px

	.BurgerButton-label
		display none

// Full-width sheet: the header row sits 2px higher and 2px further right.
@media (max-width: 520px)
	.BurgerButton.cross
		top calc( 16px + var( --sait, 0px ) )
		right calc( 14px + var( --sair, 0px ) )

@media (prefers-reduced-motion: reduce)
	.BurgerButton,
	.BurgerButton-icon,
	.BurgerButton-icon span,
	.BurgerButton-label
		transition none !important

	.BurgerButton:active,
	.BurgerButton-icon
		transform none !important
</style>
