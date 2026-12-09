import { beforeEach, describe, expect, it } from 'vitest'
import { AudioManager, type AudioLike } from '../../../src/client/music/audio-manager.ts'

class Fake implements AudioLike {
  src = ''; loop = false; volume = 1; currentTime = 0; playing = false
  refuse = false
  ended: (() => void)[] = []
  play(): Promise<void> {
    if (this.refuse) return Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }))
    this.playing = true; return Promise.resolve()
  }
  pause(): void { this.playing = false }
  addEventListener(type: string, listener: () => void): void { if (type === 'ended') this.ended.push(listener) }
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
})
