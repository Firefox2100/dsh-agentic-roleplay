import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioManager, audioManager, type AudioLike } from '../../../src/client/music/audio-manager.ts'

class Fake implements AudioLike {
  src = ''; loop = false; volume = 1; currentTime = 0; playing = false
  refuse = false
  ended: (() => void)[] = []
  play(): Promise<void> {
    if (this.refuse) return Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }))
    this.playing = true; return Promise.resolve()
  }
  pause(): void { this.playing = false }
  errored: (() => void)[] = []
  addEventListener(type: string, listener: () => void): void { if (type === 'ended') this.ended.push(listener); else this.errored.push(listener) }
}

let elements: Fake[]
let tick: () => void
let timer: unknown
const timers = { set: (work: () => void) => { tick = work; timer = {}; return timer }, clear: (handle: unknown) => { if (handle === timer) timer = undefined } }
const finish = (): void => { for (let step = 0; step < 100 && timer !== undefined; step += 1) tick() }
const manager = (): AudioManager => new AudioManager(() => { const element = new Fake(); elements.push(element); return element }, timers)

beforeEach(() => { elements = []; timer = undefined; globalThis.localStorage?.clear?.() })

describe('the audio manager', () => {
  it('plays nothing until music is enabled, then plays the piece that was waiting', async () => {
    const audio = manager()
    await audio.play('/a.mp3', true)
    expect(elements.some(element => element.playing)).toBe(false)
    await audio.enable()
    finish()
    const playing = elements.filter(element => element.playing)
    expect(playing).toHaveLength(1)
    expect(playing[0]).toMatchObject({ src: '/a.mp3', loop: true })
    expect(audio.getSnapshot()).toMatchObject({ enabled: true, blocked: false, url: '/a.mp3' })
  })

  it('cross-fades to another piece, leaving only the new one playing, and leaves the same piece alone', async () => {
    const audio = manager()
    await audio.enable()
    await audio.play('/a.mp3', true)
    finish()
    await audio.play('/a.mp3', true)
    expect(timer).toBeUndefined()
    await audio.play('/b.mp3', true)
    const [first, second] = elements as [Fake, Fake]
    expect(first.playing && second.playing).toBe(true)
    finish()
    expect([first.playing, second.playing].filter(Boolean)).toHaveLength(1)
    expect(elements.find(element => element.playing)?.src).toBe('/b.mp3')
    expect(elements.find(element => element.playing)?.volume).toBeCloseTo(0.5)
  })

  it('reports a browser that refuses to start the sound instead of failing, and plays after the next click', async () => {
    const audio = manager()
    elements.forEach(element => { element.refuse = true })
    await audio.enable()
    await audio.play('/a.mp3', true)
    expect(audio.getSnapshot().blocked).toBe(true)
    elements.forEach(element => { element.refuse = false })
    await audio.enable()
    finish()
    expect(audio.getSnapshot().blocked).toBe(false)
    expect(elements.some(element => element.playing)).toBe(true)
  })

  it('lowers the music while speech plays and brings it back when the last speech ends', async () => {
    const audio = manager()
    await audio.enable()
    await audio.play('/a.mp3', true)
    finish()
    const music = elements.find(element => element.playing)!
    audio.voice(true); audio.voice(true)
    finish()
    expect(music.volume).toBeCloseTo(0.125)
    audio.voice(false)
    finish()
    expect(music.volume).toBeCloseTo(0.125)
    audio.voice(false)
    finish()
    expect(music.volume).toBeCloseTo(0.5)
  })

  it('keeps the volume between 0 and 1, applies it at once, and stops everything when disabled', async () => {
    const audio = manager()
    await audio.enable()
    await audio.play('/a.mp3', true)
    finish()
    const music = elements.find(element => element.playing)!
    audio.setVolume(3)
    expect([audio.getSnapshot().volume, music.volume]).toEqual([1, 1])
    audio.setVolume(-1)
    expect(audio.getSnapshot().volume).toBe(0)
    audio.disable()
    expect(elements.some(element => element.playing)).toBe(false)
    expect(audio.getSnapshot().enabled).toBe(false)
  })

  it('tells listeners of a change until they unsubscribe, and stops the piece when asked', async () => {
    const audio = manager()
    let heard = 0
    const unsubscribe = audio.subscribe(() => { heard += 1 })
    await audio.enable()
    await audio.play('/a.mp3', true)
    finish()
    const before = heard
    audio.stop()
    expect([audio.getSnapshot().url, elements.some(element => element.playing), heard > before]).toEqual([undefined, false, true])
    unsubscribe()
    heard = 0
    audio.setVolume(0.2)
    expect(heard).toBe(0)
  })

  it('passes on a failure to play that is not a refusal of the browser', async () => {
    const audio = manager()
    await audio.enable()
    elements.forEach(element => { element.play = () => Promise.reject(new Error('decode failed')) })
    await expect(audio.play('/a.mp3', true)).rejects.toThrow('decode failed')
  })

  it('does not change the level under a fade in progress when speech starts', async () => {
    const audio = manager()
    await audio.enable()
    await audio.play('/a.mp3', true)
    audio.voice(true)
    audio.voice(false)
    audio.voice(true)
    finish()
    expect(elements.find(element => element.playing)?.volume).toBeCloseTo(0.125)
  })

  it('plays a spoken piece to its end with the music lowered, and reports one that cannot play', async () => {
    const audio = manager()
    await audio.enable()
    await audio.play('/a.mp3', true)
    finish()
    const music = elements.find(element => element.playing)!
    const spoken = audio.speak('/line.mp3')
    const voice = elements[elements.length - 1]!
    expect(voice.src).toBe('/line.mp3')
    finish()
    expect(music.volume).toBeCloseTo(0.125)
    voice.ended.forEach(listener => { listener() })
    await spoken
    finish()
    expect(music.volume).toBeCloseTo(0.5)
    const failing = audio.speak('/bad.mp3')
    elements[elements.length - 1]!.errored.forEach(listener => { listener() })
    await expect(failing).rejects.toThrow('could not be played')
  })

  it('keeps one shared manager for the page', () => {
    vi.stubGlobal('Audio', class extends Fake {})
    expect(audioManager()).toBe(audioManager())
    vi.unstubAllGlobals()
  })
})
