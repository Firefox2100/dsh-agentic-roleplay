import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('../../src', import.meta.url))

/** The one module that may touch a session's metadata directly: it is where the codecs live. */
const CODEC_MODULE = 'host/storage/metadata.ts'

const portable = (path: string): string => path.split(sep).join('/')

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sources(path)
    return entry.name.endsWith('.ts') ? [path] : []
  })
}

/**
 * Metadata is a second state store beside the database: a value can be any JSON, so a read is only
 * sound when a codec has checked its shape. Keeping every get and set in one place is what makes
 * that reviewable; deleting a per-turn working key is the one operation with nothing to validate.
 */
describe('story metadata access', () => {
  it('reads and writes through a codec rather than a raw key', () => {
    const offenders = sources(SRC).flatMap((path) => {
      if (portable(relative(SRC, path)) === CODEC_MODULE) return []
      return readFileSync(path, 'utf8').split('\n').flatMap((line, index) => (
        /\.metadata\.(getValue|setValue)\s*\(/.test(line) ? [`${portable(relative(SRC, path))}:${index + 1}: ${line.trim()}`] : []
      ))
    })
    expect(offenders).toEqual([])
  })
})
