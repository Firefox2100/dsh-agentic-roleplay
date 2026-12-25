import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { InvalidEditProblems } from '../../shared/world-state.ts'
import { atomicWrite } from '../atomic-write.ts'
import { pngPictureBytes } from '../images/png-metadata.ts'
import { serialized, updateWorldFile } from './world-file-io.ts'

/** Set or clear the cover reference. Previously uploaded files remain available in the world folder. */
export function setWorldCover(directory: string, picture: Uint8Array | undefined): Promise<void> {
  return serialized(directory, async () => {
    if (picture === undefined) {
      await updateWorldFile(directory, document => { delete document['cover_media_id'] })
      return
    }
    let png: Buffer
    try { png = pngPictureBytes(picture) } catch { throw new InvalidEditProblems(['the cover must be a complete PNG picture']) }
    const id = `cover-${randomUUID()}`
    const file = `media/files/${id}.png`
    const manifest = join(directory, 'media', 'manifest.jsonl')
    let previous = ''
    try { previous = await readFile(manifest, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    await atomicWrite(join(directory, file), png, { createDirectory: true })
    await atomicWrite(manifest, `${previous}${previous !== '' && !previous.endsWith('\n') ? '\n' : ''}${JSON.stringify({ id, file })}\n`)
    await updateWorldFile(directory, document => { document['cover_media_id'] = id })
  })
}
