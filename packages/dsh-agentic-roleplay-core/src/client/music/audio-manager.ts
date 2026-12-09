/** The part of an audio element the manager uses; the browser's and a test's both fit. */
export interface AudioLike {
  src: string
  loop: boolean
  volume: number
  currentTime: number
  play(): Promise<void>
  pause(): void
  addEventListener(type: 'ended' | 'error', listener: () => void, options?: { once?: boolean }): void
  removeAttribute?(name: string): void
}

export interface AudioManagerState {
  /** Whether the person turned music on in this browser. */
  enabled: boolean
  /** 0 to 1, the level of the music before ducking. */
  volume: number
  /** Whether the browser refused to start the sound until the person acts on the page. */
  blocked: boolean
  /** The address of the piece that is playing or should be. */
  url: string | undefined
}

interface Timers { set: (work: () => void, ms: number) => unknown; clear: (handle: unknown) => void }

const STORAGE = 'roleplay.music'
const CROSSFADE_MS = 3000
const DUCK_DOWN_MS = 200
const DUCK_UP_MS = 600
const STEP_MS = 50

const storage = (): Storage | undefined => (globalThis as { localStorage?: Storage }).localStorage

/**
 * One page's audio: background music on two elements that cross-fade, and speech that lowers the music while it plays. The browser lets a page start sound
 * only after the person has acted on it, so music starts from `enable()` (a click) and a refused `play()` is reported as `blocked`, never retried in a loop.
 */
export class AudioManager {
  private readonly channels: [AudioLike, AudioLike]
  private active = 0
  private ducked = false
  private duckTo = 0.25
  private fading: unknown
  private readonly listeners = new Set<() => void>()
  private snapshot: AudioManagerState
  private voices = 0
  private wantLoop = true

  constructor(private readonly make: () => AudioLike, private readonly timers: Timers = { set: (work, ms) => setInterval(work, ms), clear: handle => { clearInterval(handle as ReturnType<typeof setInterval>) } }) {
    this.channels = [this.make(), this.make()]
    let saved: { enabled?: unknown; volume?: unknown } = {}
    try { saved = JSON.parse(storage()?.getItem(STORAGE) ?? '{}') as typeof saved } catch { /* a stored value that cannot be read is the same as none */ }
    this.snapshot = { enabled: saved.enabled === true, volume: typeof saved.volume === 'number' ? Math.min(1, Math.max(0, saved.volume)) : 0.5, blocked: false, url: undefined }
  }

  getSnapshot = (): AudioManagerState => this.snapshot
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }

  private publish(change: Partial<AudioManagerState>): void {
    this.snapshot = { ...this.snapshot, ...change }
    try { storage()?.setItem(STORAGE, JSON.stringify({ enabled: this.snapshot.enabled, volume: this.snapshot.volume })) } catch { /* private window: the choice lasts until the page is closed */ }
    for (const listener of this.listeners) listener()
  }

  private current(): AudioLike { return this.channels[this.active]! }
  private other(): AudioLike { return this.channels[1 - this.active]! }

  /** The level music plays at now: the person's volume, lowered while someone speaks. */
  private level(): number { return this.snapshot.volume * (this.ducked ? this.duckTo : 1) }

  /** Turns music on; call it from a click so the browser allows the sound. Plays the piece that was waiting. */
  async enable(): Promise<void> {
    this.publish({ enabled: true, blocked: false })
    if (this.snapshot.url !== undefined) await this.start(this.snapshot.url, this.wantLoop)
  }

  disable(): void {
    this.publish({ enabled: false, blocked: false })
    this.cancelFade()
    for (const channel of this.channels) channel.pause()
  }

  setVolume(volume: number): void {
    this.publish({ volume: Math.min(1, Math.max(0, volume)) })
    if (this.fading === undefined) this.current().volume = this.level()
  }

  /** The piece that should be playing. A piece already playing is left alone; another is faded to. Nothing is heard until music is enabled. */
  async play(url: string, loop: boolean): Promise<void> {
    if (url === this.snapshot.url && this.wantLoop === loop) return
    this.wantLoop = loop
    this.publish({ url })
    if (this.snapshot.enabled) await this.start(url, loop)
  }

  stop(): void {
    this.publish({ url: undefined })
    this.cancelFade()
    for (const channel of this.channels) channel.pause()
  }

  private async start(url: string, loop: boolean): Promise<void> {
    const from = this.current()
    const next = this.other()
    next.src = url
    next.loop = loop
    next.currentTime = 0
    next.volume = 0
    try { await next.play() } catch (error) {
      if ((error as { name?: string }).name === 'NotAllowedError') { this.publish({ blocked: true }); return }
      throw error
    }
    this.publish({ blocked: false })
    this.active = 1 - this.active
    this.fade(from, next)
  }

  private cancelFade(): void {
    if (this.fading !== undefined) { this.timers.clear(this.fading); this.fading = undefined }
  }

  private fade(out: AudioLike, into: AudioLike): void {
    this.cancelFade()
    const steps = Math.max(1, Math.round(CROSSFADE_MS / STEP_MS))
    const from = out.volume
    let step = 0
    this.fading = this.timers.set(() => {
      step += 1
      const progress = Math.min(1, step / steps)
      into.volume = this.level() * progress
      out.volume = from * (1 - progress)
      if (progress >= 1) { out.pause(); this.cancelFade() }
    }, STEP_MS)
  }

  /** Speech is playing or has ended: the music is lowered while any is, and brought back after. */
  voice(playing: boolean): void {
    this.voices = Math.max(0, this.voices + (playing ? 1 : -1))
    const ducked = this.voices > 0
    if (ducked === this.ducked) return
    this.ducked = ducked
    if (this.fading !== undefined) return
    const channel = this.current()
    const from = channel.volume
    const to = this.level()
    const steps = Math.max(1, Math.round((ducked ? DUCK_DOWN_MS : DUCK_UP_MS) / STEP_MS))
    let step = 0
    this.fading = this.timers.set(() => {
      step += 1
      channel.volume = from + (to - from) * Math.min(1, step / steps)
      if (step >= steps) this.cancelFade()
    }, STEP_MS)
  }

  /** Plays one spoken piece to its end with the music lowered meanwhile; resolves when it ends or cannot play. */
  async speak(url: string): Promise<void> {
    const voice = this.make()
    voice.src = url
    this.voice(true)
    try {
      await new Promise<void>((resolve, reject) => {
        voice.addEventListener('ended', resolve, { once: true })
        voice.addEventListener('error', () => { reject(new Error('the speech could not be played')) }, { once: true })
        voice.play().catch(reject)
      })
    } finally { this.voice(false) }
  }
}

let shared: AudioManager | undefined

/** The page's one manager; made on first use, because a page without audio (a test, a prerender) has no `Audio`. */
export function audioManager(): AudioManager {
  shared ??= new AudioManager(() => new (globalThis as unknown as { Audio: new () => AudioLike }).Audio())
  return shared
}
