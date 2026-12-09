import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hasTool, normalise, probeSeconds } from '../../../src/host/music/audio.ts'

const toolkit = await hasTool('ffmpeg') && await hasTool('ffprobe')

function tone(volume: number): Uint8Array {
  const folder = mkdtempSync(join(tmpdir(), 'tone-'))
  try {
    const file = join(folder, 'tone.mp3')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-af', `volume=${volume}`, file])
    return new Uint8Array(readFileSync(file))
  } finally { rmSync(folder, { recursive: true, force: true }) }
}

describe('the audio helpers', () => {
  it.skipIf(!toolkit)('measure the length of a piece', async () => {
    expect(await probeSeconds(tone(1), 'mp3')).toBeCloseTo(2, 0)
  })

  it.skipIf(!toolkit)('bring a quiet and a loud piece to about the same loudness', async () => {
    const level = (bytes: Uint8Array): number => {
      const folder = mkdtempSync(join(tmpdir(), 'level-'))
      try {
        const file = join(folder, 'a.mp3')
        writeFileSync(file, bytes)
        const report = spawnSync('ffmpeg', ['-nostats', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr
        return Number(/mean_volume: (-?[\d.]+) dB/.exec(report)?.[1] ?? Number.NaN)
      } finally { rmSync(folder, { recursive: true, force: true }) }
    }
    const quiet = await normalise(tone(0.05), 'mp3')
    const loud = await normalise(tone(1), 'mp3')
    expect(quiet.changed && loud.changed).toBe(true)
    expect(Math.abs(level(quiet.bytes) - level(loud.bytes))).toBeLessThan(3)
  })

  it('keep a piece as it came for a format it does not know or bytes it cannot read', async () => {
    const bytes = new Uint8Array([1, 2, 3])
    expect(await normalise(bytes, 'xyz')).toEqual({ bytes, changed: false })
    expect((await normalise(bytes, 'mp3')).changed).toBe(false)
    expect(await probeSeconds(bytes, 'mp3')).toBeUndefined()
  })
})
