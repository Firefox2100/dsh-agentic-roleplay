import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeMusic, musicFileUrl, playMusic, readMusic, removeStoryMusic } from '../../../src/client/music/music-api.ts'
import { changeWorldMusic, generateWorldMusic, loadWorldMusic, musicFileAddress, removeWorldMusic, saveMusicDirection, uploadWorldMusic } from '../../../src/client/world-editor/music-world-api.ts'

const sent = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
beforeEach(() => { sent.mockReset(); vi.stubGlobal('fetch', sent) })
afterEach(() => { vi.unstubAllGlobals() })
const reply = (status: number, body: unknown = {}): Response => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })

describe('the story\'s music requests', () => {
  it('reads the status by the story\'s id, with or without the chat prefix, and nothing for a chat that is not a story', async () => {
    sent.mockResolvedValueOnce(reply(200, { mode: 'generate' }))
    expect(await readMusic('session-abc')).toEqual({ mode: 'generate' })
    expect(sent.mock.calls[0]![0]).toBe('roleplay-api/sessions/music?id=abc')
    sent.mockResolvedValueOnce(reply(404))
    expect(await readMusic('plain')).toBeUndefined()
    expect(sent.mock.calls[1]![0]).toBe('roleplay-api/sessions/music?id=plain')
    sent.mockResolvedValueOnce(reply(500))
    await expect(readMusic('x')).rejects.toThrow(/500/)
  })

  it('names the address of a piece with its source', () => {
    expect(musicFileUrl('session-abc', 'a b', 'world')).toBe('roleplay-api/sessions/music/file?id=abc&track=a%20b&source=world')
  })

  it('plays, makes and removes, and reports what the host said when it refuses', async () => {
    sent.mockResolvedValue(reply(200))
    await playMusic('session-abc', 'a', 'story')
    expect(JSON.parse(String(sent.mock.calls[0]![1]?.body))).toEqual({ play: 'a', source: 'story' })
    await makeMusic('session-abc', { mood: 'calm', style: 'x' })
    expect(JSON.parse(String(sent.mock.calls[1]![1]?.body))).toEqual({ mood: 'calm', style: 'x', target: 'story' })
    await removeStoryMusic('session-abc', 'a')
    expect([sent.mock.calls[2]![0], sent.mock.calls[2]![1]?.method]).toEqual(['roleplay-api/sessions/music?id=abc&track=a&source=story', 'DELETE'])
    sent.mockResolvedValueOnce(reply(409, { message: 'busy' }))
    await expect(playMusic('session-abc', 'a', 'story')).rejects.toThrow('busy')
    sent.mockResolvedValueOnce(reply(502, 'bad gateway'))
    await expect(makeMusic('session-abc', { mood: 'a', style: 'b' })).rejects.toThrow('bad gateway')
    sent.mockResolvedValueOnce(reply(500, ''))
    await expect(removeStoryMusic('session-abc', 'a')).rejects.toThrow('status 500')
  })
})

describe('the world editor\'s music requests', () => {
  it('loads the pieces and names the address of one', async () => {
    sent.mockResolvedValueOnce(reply(200, { tracks: [], direction: {}, canGenerate: false }))
    expect(await loadWorldMusic('w 1', new AbortController().signal)).toMatchObject({ canGenerate: false })
    expect(sent.mock.calls[0]![0]).toBe('roleplay-api/worlds/music?id=w%201')
    expect(musicFileAddress('w', 'a')).toBe('roleplay-api/worlds/music/file?id=w&track=a')
    sent.mockResolvedValueOnce(reply(404, { error: 'no world' }))
    await expect(loadWorldMusic('w', new AbortController().signal)).rejects.toThrow('no world')
  })

  it('uploads, makes, changes, removes and saves the direction', async () => {
    sent.mockResolvedValue(reply(200))
    await uploadWorldMusic('w', new File([new Uint8Array([1])], 'a.mp3', { type: 'audio/mpeg' }), { title: 'A B', mood: 'calm' })
    expect(sent.mock.calls[0]![0]).toBe('roleplay-api/worlds/music?id=w&title=A%20B&mood=calm&origin=uploaded')
    expect(new Headers(sent.mock.calls[0]![1]?.headers).get('content-type')).toBe('audio/mpeg')
    await generateWorldMusic('w', { mood: 'calm', style: 'x', seconds: 30 })
    expect(JSON.parse(String(sent.mock.calls[1]![1]?.body))).toEqual({ mood: 'calm', style: 'x', seconds: 30 })
    await changeWorldMusic('w', 'a', { mood: 'sad' })
    expect([sent.mock.calls[2]![0], sent.mock.calls[2]![1]?.method]).toEqual(['roleplay-api/worlds/music?id=w&track=a', 'PATCH'])
    await removeWorldMusic('w', 'a')
    expect(sent.mock.calls[3]![1]?.method).toBe('DELETE')
    await saveMusicDirection('w', { mode: 'mixed', style: 'x' })
    expect([sent.mock.calls[4]![0], JSON.parse(String(sent.mock.calls[4]![1]?.body))]).toEqual(['roleplay-api/worlds/info?id=w', { musicDirection: { mode: 'mixed', style: 'x' } }])
  })

  it('reports why a request was refused, from the message, the error or the plain text', async () => {
    sent.mockResolvedValueOnce(reply(422, { message: 'not audio' }))
    await expect(uploadWorldMusic('w', new File([new Uint8Array([1])], 'a.bin', { type: 'x/y' }), { title: 't', mood: 'm' })).rejects.toThrow('not audio')
    sent.mockResolvedValueOnce(reply(500, 'plain failure'))
    await expect(generateWorldMusic('w', { mood: 'a', style: 'b' })).rejects.toThrow('plain failure')
    sent.mockResolvedValueOnce(reply(500, ''))
    await expect(changeWorldMusic('w', 'a', {})).rejects.toThrow('status 500')
    sent.mockResolvedValueOnce(reply(409, { error: 'busy' }))
    await expect(removeWorldMusic('w', 'a')).rejects.toThrow('busy')
    sent.mockResolvedValueOnce(reply(422, { message: 'bad direction' }))
    await expect(saveMusicDirection('w', {})).rejects.toThrow('bad direction')
  })
})
