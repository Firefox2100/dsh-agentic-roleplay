import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sendAudio } from '../../../src/host/http/routes/music.ts'

let server: Server
let folder: string
let base: string
const bytes = Buffer.from(Array.from({ length: 100 }, (_, index) => index))

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'audio-'))
  await writeFile(join(folder, 'a.mp3'), bytes)
  server = createServer((req, res) => { void sendAudio(req, res, { file: join(folder, 'a.mp3'), mediaType: 'audio/mpeg', size: bytes.length }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => { server.close(); await rm(folder, { recursive: true, force: true }) })

describe('sending audio', () => {
  it('sends the whole file and says it can be read in ranges', async () => {
    const response = await fetch(base)
    expect(response.status).toBe(200)
    expect(response.headers.get('accept-ranges')).toBe('bytes')
    expect(response.headers.get('content-type')).toBe('audio/mpeg')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
  })

  it('sends the range asked for, open-ended and from the end, and refuses one past the end', async () => {
    const part = await fetch(base, { headers: { range: 'bytes=10-19' } })
    expect([part.status, part.headers.get('content-range')]).toEqual([206, 'bytes 10-19/100'])
    expect([...Buffer.from(await part.arrayBuffer())]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19])
    const rest = await fetch(base, { headers: { range: 'bytes=95-' } })
    expect([...Buffer.from(await rest.arrayBuffer())]).toEqual([95, 96, 97, 98, 99])
    const tail = await fetch(base, { headers: { range: 'bytes=-3' } })
    expect([...Buffer.from(await tail.arrayBuffer())]).toEqual([97, 98, 99])
    const beyond = await fetch(base, { headers: { range: 'bytes=200-300' } })
    expect([beyond.status, beyond.headers.get('content-range')]).toEqual([416, 'bytes */100'])
    await beyond.arrayBuffer()
  })
})
