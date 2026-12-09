import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const LIMIT_MS = 60_000
const CODECS: Record<string, string> = { mp3: 'libmp3lame', ogg: 'libvorbis', flac: 'flac', wav: 'pcm_s16le', m4a: 'aac', aac: 'aac', webm: 'libopus' }

/** Whether a program of the audio toolkit answers; looked up once, because it is the machine's, not the story's. */
const available = new Map<string, Promise<boolean>>()
export function hasTool(name: 'ffmpeg' | 'ffprobe'): Promise<boolean> {
  let found = available.get(name)
  if (found === undefined) {
    found = run(name, ['-version'], { timeout: 10_000 }).then(() => true, () => false)
    available.set(name, found)
  }
  return found
}

async function inTemporary<T>(extension: string, bytes: Uint8Array, work: (input: string, folder: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), 'rp-audio-'))
  try {
    const input = join(folder, `in.${extension}`)
    await writeFile(input, bytes)
    return await work(input, folder)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/** The length of an audio file in seconds, or undefined when the toolkit is not installed or cannot read it. */
export async function probeSeconds(bytes: Uint8Array, extension: string): Promise<number | undefined> {
  if (!await hasTool('ffprobe')) return undefined
  return await inTemporary(extension, bytes, async (input) => {
    try {
      const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', input], { timeout: LIMIT_MS })
      const seconds = Number.parseFloat(stdout.trim())
      return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 10) / 10 : undefined
    } catch { return undefined }
  })
}

/**
 * The same piece at a steady loudness (EBU R128, -16 LUFS), so that pieces made one after another do not jump in volume. Without the toolkit, or when it fails,
 * the piece is kept as it came: loudness is a refinement and never a reason to lose a piece.
 */
export async function normalise(bytes: Uint8Array, extension: string): Promise<{ bytes: Uint8Array; changed: boolean }> {
  const codec = CODECS[extension]
  if (codec === undefined || !await hasTool('ffmpeg')) return { bytes, changed: false }
  return await inTemporary(extension, bytes, async (input, folder) => {
    const output = join(folder, `out.${extension}`)
    try {
      await run('ffmpeg', ['-v', 'error', '-y', '-i', input, '-vn', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-c:a', codec, ...extension === 'mp3' ? ['-q:a', '2'] : [], output], { timeout: LIMIT_MS })
      const made = await readFile(output)
      return made.length > 0 ? { bytes: new Uint8Array(made), changed: true } : { bytes, changed: false }
    } catch { return { bytes, changed: false } }
  })
}
