import { AsyncLocalStorage } from 'node:async_hooks'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWrite } from '../atomic-write.ts'
import { SerialQueue } from '../serial.ts'
import { WORLD_FILE_NAME } from './world-file.ts'

const queue = new SerialQueue()
/** The directories whose queue the work running in this call chain holds already. */
const held = new AsyncLocalStorage<ReadonlySet<string>>()

/**
 * Runs `work` after earlier writes for the same world directory. Hold the queue across reads, validation and writes that depend on those reads.
 * Work asked from inside work that already holds the directory is done as part of that work, and runs at once.
 */
export function serialized<T>(directory: string, work: () => Promise<T>): Promise<T> {
  const inside = held.getStore()
  if (inside?.has(directory) === true) return work()
  return queue.run(directory, () => held.run(new Set([...(inside ?? []), directory]), work))
}

type Json = Record<string, unknown>

/** Changes `world.json` in place: read, `update`, written back in one step with the indentation the file had, nothing else moving in between. @returns the document as written. */
export function updateWorldFile(directory: string, update: (document: Json) => void | Promise<void>): Promise<Json> {
  return serialized(directory, async () => {
    const file = join(directory, WORLD_FILE_NAME)
    const text = await readFile(file, 'utf8')
    const document = JSON.parse(text.replace(/^﻿/, '')) as Json
    await update(document)
    await atomicWrite(file, JSON.stringify(document, null, /^([ \t]+)"/m.exec(text)?.[1] ?? '  ') + (text.endsWith('\n') || text.trim() === '' ? '\n' : ''))
    return document
  })
}
