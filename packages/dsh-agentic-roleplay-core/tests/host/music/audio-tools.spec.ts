import { writeFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** The helpers run against stand-in programs, so what they do with an answer, a failure and an empty file is covered on a machine that has no audio toolkit. */
const originalPath = process.env['PATH']

vi.mock('node:child_process', () => {
  const execFile = (...args: unknown[]) => {
    const callback = args.pop() as (error: Error | null, value?: { stdout: string; stderr: string }) => void
    const [file, argv] = args as [string, string[]]
    const mode = process.env['FAKE_MODE']
    if (argv[0] === '-version') {
      callback(null, { stdout: '', stderr: '' })
      return
    }
    if (file === 'ffprobe') {
      if (mode === 'fail') callback(new Error('probe failed'))
      else callback(null, { stdout: mode === 'none' ? 'N/A\n' : '12.34\n', stderr: '' })
      return
    }
    if (file === 'ffmpeg') {
      if (mode === 'fail') {
        callback(new Error('normalise failed'))
        return
      }
      const output = argv[argv.length - 1]!
      writeFileSync(output, mode === 'empty' ? '' : 'normalised')
      callback(null, { stdout: '', stderr: '' })
      return
    }
    callback(new Error(`unknown program ${file}`))
  }
  return { execFile }
})

const audio = await import('../../../src/host/music/audio.ts')

const bytes = new Uint8Array([1, 2, 3])
const mode = (value: string | undefined): void => { if (value === undefined) delete process.env['FAKE_MODE']; else process.env['FAKE_MODE'] = value }
afterEach(() => { mode(undefined); if (originalPath === undefined) delete process.env['PATH']; else process.env['PATH'] = originalPath })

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
