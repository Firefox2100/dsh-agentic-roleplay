import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setWorldCover } from '../../../src/host/worlds/world-cover.ts'
import { InvalidEditProblems } from '../../../src/shared/world-state.ts'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'world-cover-'))
  await writeFile(join(directory, 'world.json'), JSON.stringify({ id: 'w', name: 'World', description: '' }))
})
afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

describe('world covers', () => {
  it('sets, replaces and clears the reference without overwriting other media', async () => {
    await setWorldCover(directory, png)
    const manifest = join(directory, 'media', 'manifest.jsonl')
    const first = JSON.parse((await readFile(manifest, 'utf8')).trim()) as { id: string; file: string }
    expect(await readFile(join(directory, first.file))).toEqual(png)
    await setWorldCover(directory, png)
    const rows = (await readFile(manifest, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { id: string })
    expect(rows).toHaveLength(2)
    expect(rows[1]?.id).not.toBe(first.id)
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).toMatchObject({ cover_media_id: rows[1]?.id })
    await setWorldCover(directory, undefined)
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).not.toHaveProperty('cover_media_id')
    expect(await readFile(join(directory, first.file))).toEqual(png)
  })

  it('rejects invalid images before changing the world', async () => {
    await expect(setWorldCover(directory, Buffer.from('not a PNG'))).rejects.toBeInstanceOf(InvalidEditProblems)
    expect(JSON.parse(await readFile(join(directory, 'world.json'), 'utf8'))).not.toHaveProperty('cover_media_id')
  })
})
