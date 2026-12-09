import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/** The helpers run against stand-in programs, so what they do with an answer, a failure and an empty file is covered on a machine that has no audio toolkit. */
let folder: string
let audio: typeof import('../../../src/host/music/audio.ts')
const originalPath = process.env['PATH']

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'fake-audio-'))
  const program = (name: string, body: string): void => { const file = join(folder, name); writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755) }
  program('ffprobe', 'case "$FAKE_MODE" in version) ;; esac\n[ "$1" = "-version" ] && exit 0\ncase "$FAKE_MODE" in fail) exit 1;; none) echo N/A;; *) echo 12.34;; esac')
  program('ffmpeg', '[ "$1" = "-version" ] && exit 0\nfor last; do :; done\ncase "$FAKE_MODE" in fail) exit 1;; empty) : > "$last";; *) printf normalised > "$last";; esac')
  process.env['PATH'] = `${folder}:${originalPath ?? ''}`
  audio = await import('../../../src/host/music/audio.ts')
})
afterAll(() => { process.env['PATH'] = originalPath; rmSync(folder, { recursive: true, force: true }) })

const bytes = new Uint8Array([1, 2, 3])
const mode = (value: string | undefined): void => { if (value === undefined) delete process.env['FAKE_MODE']; else process.env['FAKE_MODE'] = value }

describe('the audio helpers against a toolkit that answers', () => {
  it('knows which programs are there, once', async () => {
    expect(await audio.hasTool('ffmpeg')).toBe(true)
    expect(await audio.hasTool('ffprobe')).toBe(true)
  })

  it('reads the length of a piece to a tenth of a second, and nothing when the program fails or says nothing usable', async () => {
    mode(undefined)
    expect(await audio.probeSeconds(bytes, 'mp3')).toBe(12.3)
    mode('none')
    expect(await audio.probeSeconds(bytes, 'mp3')).toBeUndefined()
    mode('fail')
    expect(await audio.probeSeconds(bytes, 'mp3')).toBeUndefined()
  })

  it('brings a piece to a steady loudness and keeps it as it came when the program fails, writes nothing, or the format is not known', async () => {
    mode(undefined)
    const made = await audio.normalise(bytes, 'mp3')
    expect(made.changed).toBe(true)
    expect(Buffer.from(made.bytes).toString()).toBe('normalised')
    expect((await audio.normalise(bytes, 'wav')).changed).toBe(true)
    mode('fail')
    expect(await audio.normalise(bytes, 'mp3')).toEqual({ bytes, changed: false })
    mode('empty')
    expect(await audio.normalise(bytes, 'mp3')).toEqual({ bytes, changed: false })
    mode(undefined)
    expect(await audio.normalise(bytes, 'mid')).toEqual({ bytes, changed: false })
  })
})
