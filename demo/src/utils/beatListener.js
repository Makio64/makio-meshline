/**
 * Listens to music, from the microphone or a song dropped on the page, and feels its hits.
 *
 * It follows the Analyzer of the Gobelins sound-reactive VJ workshop: a loudness with an
 * automatic gain (`volume`, and `volumeSmooth`, quick to rise and slow to fall) and two hit
 * detectors, `kick` for every hit and `kickHard` for the strong ones. Each is a threshold that
 * jumps when it is crossed and decays while it waits.
 *
 * The workshop holds the level of the bass against that threshold, tuned by ear for each of
 * its tracks. A loud song pins that level at the top of the analyser's scale, and the
 * threshold then fires at its own pace, whatever plays. Here the threshold is crossed by how
 * much the volume rose instead: each frame, how much louder every frequency got since the
 * frame before, summed, against how much they usually rise. That is the same measure for a
 * quiet song and a loud one, and wherever its drums are, so nothing is tuned by ear.
 *
 * Call `update( dt )` each frame, then read `volume`, `volumeSmooth`, `kick`, `kickHard` (0
 * to 1, a spike that fades) and `hitRate`. `onKick( hard )` runs on each hit. beatDebug.js
 * shows all of it.
 */

// A hit: the rise, as so many times the usual rise, crosses a threshold. The threshold then
// jumps to `mult` times that rise, holds for `hold` seconds and decays back to `min`.
const SOFT = { hold: 0.085, min: 1.75, mult: 1.08, decay: 0.94 } // every hit
const HARD = { hold: 0.24, min: 2.65, mult: 1.08, decay: 0.972 } // the strong ones
const USUAL = 1.5 // seconds over which the usual rise is averaged
const QUIET = 0.004 // under this loudness (RMS, of 1) nothing is a hit
const LATELY = 5 // seconds over which `hitRate` counts

export class BeatListener {
	volume = 0
	volumeSmooth = 0
	bass = 0
	kick = 0
	kickHard = 0
	volumeGain = 1
	bassGain = 1
	kickSens = 0.9
	hardSens = 1.4
	kickHold = 0.16
	kickTime = 0.4
	/** How strong the rise is this frame: 1 is the usual rise. Both thresholds are held against it. */
	kickEnergy = 0
	/** The spectrum, 256 bins of about 86 Hz, each 0 to 255. */
	frequencies = new Uint8Array( 256 )
	/** 'mic', 'song' or null. */
	source = null
	onKick = null

	#context = null
	#analyser = null
	#wave = new Uint8Array( 256 )
	#input = null
	#stream = null
	#song = null
	#gain = 0.2
	#bassGain = 0.25
	// The rise is read in a spectrum of its own, taken as it is (smoothing would blur a hit)
	// and up to 0 dB (the default scale stops at -30 dB, which a loud song's bass passes).
	#riseAnalyser = null
	#spectrum = new Uint8Array( 256 ) // up to 11 kHz
	#before = new Uint8Array( 256 )
	#primed = false
	#usual = 0
	#soft = { threshold: SOFT.min / 0.9, since: 0 }
	#hard = { threshold: HARD.min / 1.4, since: 0 }
	#time = 0
	#hits = [] // when the last hits were

	/** The thresholds the rise has to cross, for a hit and for a strong one. */
	get kickThreshold() {
		return this.#soft.threshold
	}

	get kickHardThreshold() {
		return this.#hard.threshold
	}

	/** Clamps or resets hit thresholds immediately when detector sliders change. */
	syncThresholds() {
		const hardHold = Math.max( 0.02, this.kickHold )
		const softHold = Math.max( 0.015, hardHold * ( SOFT.hold / HARD.hold ) )
		const softMin = SOFT.min / Math.max( 0.1, this.kickSens )
		const hardMin = HARD.min / Math.max( 0.1, this.hardSens )
		this.#soft.threshold = this.#soft.since >= softHold ? softMin : Math.max( this.#soft.threshold, softMin )
		this.#hard.threshold = this.#hard.since >= hardHold ? hardMin : Math.max( this.#hard.threshold, hardMin )
	}

	/** Hits a second, over the last few seconds: how busy the music is. */
	get hitRate() {
		while ( this.#hits.length && this.#hits[0] < this.#time - LATELY ) this.#hits.shift()
		return this.#hits.length / Math.min( LATELY, Math.max( this.#time, 1 ) )
	}

	// Made on a click or a drop, when the browser lets audio start.
	#ensureContext() {
		if ( this.#context ) return this.#context
		this.#context = new AudioContext()
		this.#analyser = this.#context.createAnalyser()
		this.#analyser.fftSize = 512
		this.#riseAnalyser = this.#context.createAnalyser()
		this.#riseAnalyser.fftSize = 1024
		this.#riseAnalyser.smoothingTimeConstant = 0
		this.#riseAnalyser.maxDecibels = 0
		return this.#context
	}

	#listen( input ) {
		this.#input = input
		input.connect( this.#analyser )
		input.connect( this.#riseAnalyser )
		this.#primed = false
		this.#time = this.#usual = 0
		this.#hits.length = 0
		this.#soft = { threshold: SOFT.min / Math.max( 0.1, this.kickSens ), since: 0 }
		this.#hard = { threshold: HARD.min / Math.max( 0.1, this.hardSens ), since: 0 }
	}

	/** Listens to the room through the microphone (not played back, so no feedback). */
	async useMic() {
		const context = this.#ensureContext()
		await context.resume()
		const stream = await navigator.mediaDevices.getUserMedia( { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } } )
		this.stop()
		this.#stream = stream
		this.#listen( context.createMediaStreamSource( stream ) )
		this.source = 'mic'
	}

	/** Plays a song file, on a loop, and listens to it. */
	async useSong( file ) {
		const context = this.#ensureContext()
		await context.resume()
		this.stop()
		const song = new Audio( URL.createObjectURL( file ) )
		song.loop = true
		this.#song = song
		this.#listen( context.createMediaElementSource( song ) )
		this.#input.connect( context.destination )
		await song.play()
		this.source = 'song'
	}

	/** Pauses or resumes a dropped song when the dance is paused. */
	setPaused( paused ) {
		if ( !this.#song ) return
		if ( paused ) this.#song.pause()
		else this.#song.play().catch( () => {} )
	}

	stop() {
		this.#input?.disconnect()
		this.#input = null
		for ( const track of this.#stream?.getTracks() ?? [] ) track.stop()
		this.#stream = null
		if ( this.#song ) {
			this.#song.pause()
			URL.revokeObjectURL( this.#song.src )
			this.#song = null
		}
		this.source = null
		this.volume = this.volumeSmooth = this.bass = this.kick = this.kickHard = this.kickEnergy = 0
		this.#hits.length = 0
		this.frequencies.fill( 0 )
		this.#soft = { threshold: SOFT.min / Math.max( 0.1, this.kickSens ), since: 0 }
		this.#hard = { threshold: HARD.min / Math.max( 0.1, this.hardSens ), since: 0 }
	}

	update( dt ) {
		const hardDur = Math.max( 0.04, this.kickTime )
		const softDur = Math.max( 0.025, hardDur * 0.42 )
		this.kick = Math.max( 0, this.kick - dt / softDur )
		this.kickHard = Math.max( 0, this.kickHard - dt / hardDur )
		if ( !this.source ) return
		this.#time += dt
		this.#analyser.getByteFrequencyData( this.frequencies )
		this.#analyser.getByteTimeDomainData( this.#wave )

		// Loudness, with a gain that follows the loudest moments so quiet and loud songs both reach 1.
		let sum = 0
		for ( const sample of this.#wave ) sum += ( ( sample - 128 ) / 128 ) ** 2
		const rms = Math.sqrt( sum / this.#wave.length )
		this.#gain = Math.max( rms, this.#gain * 0.999 )
		this.volume = Math.min( ( rms / Math.max( this.#gain, 0.05 ) ) * this.volumeGain, 2.5 )
		const rate = this.volume > this.volumeSmooth ? 0.5 : 0.08
		this.volumeSmooth += ( this.volume - this.volumeSmooth ) * ( 1 - ( 1 - rate ) ** ( dt * 120 ) )

		// Low-frequency bass envelope (bins 1..8, ~86–680 Hz) for heavy beat pumping.
		let low = 0
		for ( let i = 1; i <= 8; i++ ) low += this.frequencies[i] / 255
		const lowAvg = low / 8
		this.#bassGain = Math.max( lowAvg, this.#bassGain * 0.999 )
		const bassTarget = Math.min( ( lowAvg / Math.max( this.#bassGain, 0.08 ) ) * this.bassGain, 2.5 )
		const bassRate = bassTarget > this.bass ? 0.55 : 0.12
		this.bass += ( bassTarget - this.bass ) * ( 1 - ( 1 - bassRate ) ** ( dt * 120 ) )

		// How much louder every frequency got since the frame before, summed: a drum, a note
		// or a chord starting.
		const spectrum = this.#spectrum
		const before = this.#before
		this.#riseAnalyser.getByteFrequencyData( spectrum )
		let rise = 0
		for ( let i = 1; i < spectrum.length; i++ ) {
			if ( spectrum[i] > before[i] ) rise += spectrum[i] - before[i]
			before[i] = spectrum[i]
		}
		// The first frame has nothing before it to rise from.
		if ( !this.#primed ) {
			this.#primed = true
			return
		}
		this.#usual += ( rise - this.#usual ) * ( 1 - Math.exp( -dt / USUAL ) )
		this.kickEnergy = rms > QUIET ? rise / Math.max( this.#usual, 1 ) : 0

		const hardHold = Math.max( 0.02, this.kickHold )
		const softHold = Math.max( 0.015, hardHold * ( SOFT.hold / HARD.hold ) )
		const softMin = SOFT.min / Math.max( 0.1, this.kickSens )
		const hardMin = HARD.min / Math.max( 0.1, this.hardSens )
		if ( this.#crosses( this.#soft, softHold, softMin, SOFT, dt ) ) {
			this.kick = 1
			this.#hits.push( this.#time )
			this.onKick?.( false )
		}
		if ( this.#crosses( this.#hard, hardHold, hardMin, HARD, dt ) ) {
			this.kickHard = 1
			this.onKick?.( true )
		}
	}

	// The workshop's threshold: it jumps over the rise that crosses it, holds, then decays.
	#crosses( state, hold, min, tuning, dt ) {
		state.since += dt
		if ( state.since >= hold && this.kickEnergy > state.threshold ) {
			state.threshold = Math.max( min, this.kickEnergy * tuning.mult )
			state.since = 0
			return true
		}
		if ( state.since > hold ) state.threshold = Math.max( state.threshold * tuning.decay ** ( dt * 60 ), min )
		return false
	}

	dispose() {
		this.stop()
		this.#context?.close()
	}
}
