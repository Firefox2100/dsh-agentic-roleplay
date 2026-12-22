import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Character } from 'dsh-roleplay-model'
import { DEFAULT_MEMORY_POLICY, clarityAt, jitter, mentioned, recall, retention, tokens, type MemoryPolicy, type SessionStore } from '../../src/index.ts'
import { memoryStore, newCharacter } from '../helpers.ts'

describe('retention', () => {
  const base = { importance: 3, recalls: 0, seed: 1 }

  it('falls with age and is full when it just happened', () => {
    expect(retention({ ...base, ageDays: 0 })).toBeGreaterThan(0.85)
    const values = [0, 5, 20, 60, 200].map(ageDays => retention({ ...base, ageDays }))
    expect(values).toEqual([...values].sort((a, b) => b - a))
    expect(values.at(-1)).toBeLessThan(0.05)
  })

  it('lasts longer the more it mattered, and each recall helps', () => {
    expect(retention({ ...base, importance: 5, ageDays: 40 })).toBeGreaterThan(retention({ ...base, importance: 1, ageDays: 40 }))
    expect(retention({ ...base, recalls: 4, ageDays: 40 })).toBeGreaterThan(retention({ ...base, recalls: 0, ageDays: 40 }))
    expect(retention({ ...base, durability: 4, ageDays: 40 })).toBeGreaterThan(retention({ ...base, ageDays: 40 }))
  })

  it('is brought back a little by a cue, never above 1, and is the same every time for the same memory', () => {
    expect(retention({ ...base, ageDays: 30, cue: true })).toBeGreaterThan(retention({ ...base, ageDays: 30 }))
    expect(retention({ ...base, ageDays: 0, cue: true })).toBe(1)
    expect(retention({ ...base, ageDays: 30 })).toBe(retention({ ...base, ageDays: 30 }))
    expect(jitter(7)).toBe(jitter(7))
    expect(new Set([1, 2, 3, 4, 5].map(jitter)).size).toBe(5)
  })
})

describe('clarityAt', () => {
  it('tiers what is left, and drops what is gone unless it was that important', () => {
    expect(clarityAt(0.9, 1)).toBe('clear')
    expect(clarityAt(0.4, 1)).toBe('faded')
    expect(clarityAt(0.2, 1)).toBe('vague')
    expect(clarityAt(0.05, 1)).toBeUndefined()
    expect(clarityAt(0.05, 5)).toBe('faded')
  })
})

describe('tokens and mentions', () => {
  it('matches words, and pairs of characters in scripts written without spaces', () => {
    expect([...tokens('Bob took the Brass key!')].sort()).toEqual(['bob', 'brass', 'key', 'the', 'took'])
    expect(tokens('管理员拿走了钥匙')).toContain('钥匙')
    expect(tokens('钥匙').has('钥匙')).toBe(true)
  })

  it('finds the characters a text mentions by name or alias', () => {
    const cast = [member(1, 'Eleanor Graves', ['the Mayor']), member(2, 'Bob')]
    expect([...mentioned('Arthur asks the mayor about it', cast)]).toEqual([1])
    expect([...mentioned('Bob and Eleanor Graves leave', cast)].sort()).toEqual([1, 2])
    expect([...mentioned('nobody here', cast)]).toEqual([])
  })
})

function member(id: number, name: string, aliases: string[] = []): Character {
  return { ...newCharacter({ name, aliases }), id, createdAt: '2026-01-01T00:00:00.000Z' } as Character
}

describe('recall', () => {
  const start = Date.UTC(1912, 9, 4, 12)
  let store: SessionStore
  let alice: Character
  let bob: Character

  beforeEach(() => {
    store = memoryStore()
    store.clock.start('simulated', start)
    alice = store.characters.add(newCharacter({ sourceId: 'alice', name: 'Alice', aliases: [] }))
    bob = store.characters.add(newCharacter({ sourceId: 'bob', name: 'Bob', aliases: [] }))
  })
  afterEach(() => { store.close() })

  const saw = (turn: number, text: string, importance: number, involves: number[], overrides: { tags?: string[]; content?: string; gist?: string } = {}) =>
    store.events.add({ turn, round: 1, text, importance, tags: overrides.tags ?? [], involves }, [{
      characterId: alice.id, mode: 'witnessed', content: overrides.content ?? text, gist: overrides.gist ?? text.slice(0, 20), accuracy: 'accurate',
    }])
  /** Recall without counting it as recalled, so that asking twice gives the same answer. */
  const ask = (situation: string, turn: number, overrides: Partial<MemoryPolicy> = {}) =>
    (store.clock.resync('simulated', start + Math.max(0, turn - 1) * 86_400_000, turn),
      recall(store, { characterId: alice.id, characters: store.characters.list(), situation, turn, policy: { ...DEFAULT_MEMORY_POLICY, ...overrides } }))

  it('remembers nothing it did not take in', () => {
    store.events.add({ turn: 1, round: 1, text: 'Bob hid the key.', importance: 5, tags: [], involves: [bob.id] }, [])
    expect(ask('Bob is here', 2)).toEqual([])
  })

  it('brings back what the moment mentions before what is merely recent, and its own version of events', () => {
    saw(1, 'Bob took the brass key from the desk.', 3, [bob.id], { tags: ['key'], content: 'Bob took a key, I think from the desk.' })
    saw(2, 'The band played a march.', 3, [])
    const recalled = ask('Alice asks Bob where the key went', 3, { recall: 1 })
    expect(recalled).toHaveLength(1)
    expect(recalled[0]).toMatchObject({ clarity: 'clear', text: 'Bob took a key, I think from the desk.', turn: 1 })
  })

  it('uses a directional relationship to strengthen a named person as a recall cue', () => {
    const carol = store.characters.add(newCharacter({ sourceId: 'carol', name: 'Carol', aliases: [] }))
    saw(1, 'Bob made a quiet promise.', 3, [bob.id])
    saw(1, 'Carol made a quiet promise.', 3, [carol.id])
    store.relationships.upsert(alice.id, bob.id, { label: 'rival', trust: -1, tension: 1 }, 1)
    expect(ask('Bob and Carol are both waiting', 2, { recall: 1 })[0]?.text).toContain('Bob')
  })

  it('returns at most the number asked for, in the order they happened', () => {
    for (let turn = 1; turn <= 6; turn++) saw(turn, `Something about Bob ${turn}`, 3, [bob.id])
    const recalled = ask('Bob', 7, { recall: 3 })
    expect(recalled).toHaveLength(3)
    expect(recalled.map(entry => entry.turn)).toEqual([...recalled.map(entry => entry.turn)].sort((a, b) => a - b))
  })

  it('lets old trivia fade to its gist, then to a vague trace, then go, while what mattered stays', () => {
    saw(1, 'A cart passed the window, loaded with turnips for the festival.', 1, [], { gist: 'a cart of turnips' })
    saw(1, 'Eleanor swore on her mother\'s grave that Harlan was alive.', 5, [], { gist: 'Eleanor swore Harlan lives' })
    const at = (turn: number) => ask('nothing in particular', turn)
    const soon = at(2)
    expect(soon.map(entry => entry.clarity)).toEqual(['clear', 'clear'])
    const later = at(25)
    expect(later.find(entry => entry.text.includes('Eleanor') || entry.text.includes('swore'))?.clarity).not.toBe('vague')
    const trivia = (turn: number) => ask('nothing in particular', turn).find(entry => /turnip/.test(entry.text) || entry.text.includes('something'))
    expect(trivia(2)?.clarity).toBe('clear')
    expect([trivia(10)?.clarity, trivia(300)?.clarity]).toEqual(['faded', undefined])
    const old = ask('nothing', 300)
    expect(old).toHaveLength(1)
    expect(old[0]?.text).toContain('swore')
  })

  it('does not fade anything when memory is not flaky', () => {
    saw(1, 'A cart passed the window.', 1, [], { gist: 'a cart' })
    const recalled = ask('nothing', 500, { flaky: false })
    expect(recalled).toEqual([{ clarity: 'clear', text: 'A cart passed the window.', turn: 1, at: start, source: { kind: 'perception', id: expect.any(Number) } }])
  })

  it('does not fade with turn count when no story time passes', () => {
    saw(1, 'A cart passed the window.', 1, [], { gist: 'a cart' })
    store.clock.resync('simulated', start, 100)
    const recalled = recall(store, { characterId: alice.id, characters: store.characters.list(), situation: 'nothing', turn: 100, policy: DEFAULT_MEMORY_POLICY })
    expect(recalled[0]?.clarity).toBe('clear')
  })

  it('counts what it brings back as recalled, which makes it last longer', () => {
    saw(1, 'Bob took the brass key.', 3, [bob.id], { tags: ['key'] })
    store.recall({ characterId: alice.id, situation: 'the key', turn: 5, policy: DEFAULT_MEMORY_POLICY })
    expect(store.events.perceivedBy(alice.id)[0]?.perception).toMatchObject({ recalls: 1, lastRecalledTurn: 5 })
  })

  it('has beliefs too, which last longer than single events and are brought up by who they are about', () => {
    store.memories.add({ characterId: alice.id, kind: 'relationship', text: 'Bob cannot be trusted with keys. He lies about small things.', about: [bob.id], importance: 3, turn: 1 })
    saw(1, 'A cart passed.', 3, [], { gist: 'a cart' })
    const recalled = ask('Alice speaks to Bob', 40)
    const belief = recalled.find(entry => entry.source.kind === 'memory')
    expect(belief).toBeDefined()
    expect(belief?.clarity).not.toBeUndefined()
  })

  it('says why each thing came back only when asked to', () => {
    saw(1, 'Bob took the brass key from the desk.', 4, [bob.id], { tags: ['key'] })
    saw(1, 'A band played marches.', 2, [])
    store.clock.resync('simulated', start + 86_400_000, 2)
    const query = { characterId: alice.id, characters: store.characters.list(), situation: 'Alice asks Bob about the key', turn: 2, policy: { ...DEFAULT_MEMORY_POLICY, recall: 2 } }
    expect(recall(store, query).every(entry => entry.why === undefined)).toBe(true)
    const explained = recall(store, { ...query, explain: true }, { lexical: new Map([['p:1', 0.8]]) })
    const key = explained.find(entry => entry.text.includes('key'))
    expect(key?.why).toMatchObject({ cues: { people: 3, words: 5, place: 0 }, lexical: 0.8, importance: 4, ageDays: 1 })
    expect(key?.why?.score).toBeGreaterThan(explained.find(entry => entry.text.includes('marches'))?.why?.score ?? Infinity)
    expect(explained.find(entry => entry.text.includes('marches'))?.why).toMatchObject({ cues: { people: 0, words: 0, place: 0 } })
    expect(explained.find(entry => entry.text.includes('marches'))?.why).not.toHaveProperty('lexical')
  })

  it('recalls only what concerns the people asked about, whatever the words say', () => {
    saw(1, 'The lamp on the table flickered.', 4, [])
    saw(1, 'Bob locked the lamp room.', 3, [bob.id])
    const found = recall(store, { characterId: alice.id, characters: store.characters.list(), situation: 'the lamp', turn: 2, about: [bob.id], policy: { ...DEFAULT_MEMORY_POLICY, associate: 0 } })
    expect(found.map(entry => entry.text)).toEqual(['Bob locked the lamp room.'])
  })

  describe('not the same thing three times', () => {
    const scene = () => {
      saw(1, 'Bob took the brass key from the desk drawer.', 4, [bob.id])
      saw(1, 'Bob took the brass key from the desk drawer quietly.', 4, [bob.id])
      saw(1, 'Bob took the brass key from the desk drawer at night.', 4, [bob.id])
      saw(1, 'Bob said the cellar door has not opened in years.', 3, [bob.id])
    }
    const asked = (diversity: number) => ask('Alice asks Bob about the brass key and the cellar door', 2, { recall: 2, associate: 0, diversity }).map(entry => entry.text)

    it('keeps the best by score when no diversity is asked for', () => {
      scene()
      expect(asked(0).filter(text => text.includes('brass key'))).toHaveLength(2)
    })

    it('prefers something that adds to what is already chosen over a repeat of it', () => {
      scene()
      const texts = asked(0.6)
      expect(texts.filter(text => text.includes('brass key'))).toHaveLength(1)
      expect(texts).toContain('Bob said the cellar door has not opened in years.')
    })
  })

  describe('what a belief rests on', () => {
    const scene = () => {
      const first = saw(1, 'Bob took the brass key from the desk drawer.', 3, [bob.id], { tags: ['key'] })
      const second = saw(2, 'Bob pocketed the brass key again at night.', 3, [bob.id], { tags: ['key'] })
      const belief = store.memories.add({ characterId: alice.id, kind: 'belief', text: 'Bob keeps taking the brass key.', about: [bob.id], importance: 3, confidence: 'sure', turn: 3 })
      return { first: first.perceptions[0]!.id, second: second.perceptions[0]!.id, belief: belief.id }
    }
    const asked = (policy: Partial<MemoryPolicy> = {}, about?: number[]) => (store.clock.resync('simulated', start + 3 * 86_400_000, 4), recall(store, { characterId: alice.id, characters: store.characters.list(), situation: 'Alice asks Bob about the brass key', turn: 4, ...(about === undefined ? {} : { about }), policy: { ...DEFAULT_MEMORY_POLICY, recall: 3, associate: 0, diversity: 0, ...policy } }))

    it('keeps who is sure and who is not, the same on every belief that does not say', () => {
      const ids = scene()
      const other = store.memories.add({ characterId: alice.id, kind: 'belief', text: 'Bob is sleeping badly.', about: [bob.id], importance: 3, turn: 3 })
      expect(store.memories.get(ids.belief)?.confidence).toBe('sure')
      expect(other.confidence).toBe('likely')
      expect(asked().find(entry => entry.source.kind === 'memory' && entry.source.id === ids.belief)).toMatchObject({ confidence: 'sure' })
      expect(asked().find(entry => entry.source.kind === 'memory' && entry.source.id === ids.belief)?.disputed).toBeUndefined()
    })

    it('does not tell again what it took in when the belief resting on it is told, and the place goes to something else', () => {
      const ids = scene()
      store.memories.addEvidence(ids.belief, ids.first, 'supports', 3)
      store.memories.addEvidence(ids.belief, ids.second, 'supports', 3)
      saw(2, 'Eleanor mentioned the brass key to the band leader.', 2, [], { tags: ['key'] })
      const told = asked({ recall: 3 }).map(entry => entry.text)
      expect(told).toContain('Bob keeps taking the brass key.')
      expect(told.filter(text => text.startsWith('Bob took') || text.startsWith('Bob pocketed'))).toEqual([])
      expect(told).toContain('Eleanor mentioned the brass key to the band leader.')
      expect(asked({ recall: 3, flaky: false }).map(entry => entry.text).filter(text => text.startsWith('Bob '))).toHaveLength(1)
    })

    it('tells what it took in when the belief resting on it is not told with it', () => {
      const ids = scene()
      const aside = store.memories.add({ characterId: alice.id, kind: 'belief', text: 'I am the one who keeps watch.', about: [alice.id], importance: 3, turn: 3 })
      store.memories.addEvidence(aside.id, ids.first, 'supports', 3)
      const told = asked({ recall: 3 }, [bob.id]).map(entry => entry.text)
      expect(told).toContain('Bob took the brass key from the desk drawer.')
      expect(told).not.toContain('I am the one who keeps watch.')
    })

    it('lets what a belief rests on fade sooner, as much as the policy says, and not at all when it says 1', () => {
      const ids = scene()
      const about = store.memories.add({ characterId: alice.id, kind: 'belief', text: 'I am the one who keeps watch.', about: [alice.id], importance: 3, turn: 3 })
      const kept = (foldedFade: number): number | undefined => (store.clock.resync('simulated', start + 11 * 86_400_000, 12),
        recall(store, { characterId: alice.id, characters: store.characters.list(), situation: 'Alice asks Bob about the brass key', turn: 12, about: [bob.id], explain: true, policy: { ...DEFAULT_MEMORY_POLICY, recall: 5, associate: 0, diversity: 0, foldedFade } })
          .find(entry => entry.source.kind === 'perception' && entry.source.id === ids.first)?.why?.retention)
      const alone = kept(0.5)
      store.memories.addEvidence(about.id, ids.first, 'supports', 3)
      expect(kept(1)).toBe(alone)
      expect(kept(0.5)).toBeLessThan(alone!)
      expect(kept(0.25)).toBeLessThan(kept(0.5)!)
    })

    it('says a belief is disputed once something the character took in since speaks against it', () => {
      const ids = scene()
      store.memories.addEvidence(ids.belief, ids.first, 'supports', 3)
      store.memories.addEvidence(ids.belief, ids.second, 'contradicts', 4)
      const recalled = asked({ recall: 5, flaky: false })
      expect(recalled.find(entry => entry.source.kind === 'memory' && entry.source.id === ids.belief)).toMatchObject({ disputed: true })
      expect(recalled.some(entry => entry.source.kind === 'perception' && entry.source.id === ids.second)).toBe(true)
      expect(recalled.some(entry => entry.source.kind === 'perception' && entry.source.id === ids.first)).toBe(false)
    })
  })

  describe('what comes to mind with what was recalled', () => {
    const scene = () => {
      saw(1, 'Bob took the brass key from the desk.', 4, [bob.id], { tags: ['key', 'cellar'] })
      saw(1, 'Bob wept alone in the cellar.', 4, [bob.id], { tags: ['cellar'] })
      saw(1, 'Bob mentioned the weather.', 4, [bob.id])
      saw(1, 'Bob shrugged at the doorway in the cellar.', 2, [bob.id], { tags: ['cellar'] })
      saw(1, 'Carol wept in the cellar.', 4, [], { tags: ['cellar'] })
    }
    const asked = (overrides: Partial<MemoryPolicy> = {}, situation = 'Alice asks Bob about the key') => ask(situation, 2, { recall: 1, ...overrides })

    it('adds what shares people and a tag or place with the thing recalled, and says it was linked', () => {
      scene()
      const found = asked()
      expect(found.map(entry => entry.text)).toEqual(['Bob took the brass key from the desk.', 'Bob wept alone in the cellar.'])
      expect(found.map(entry => entry.linked)).toEqual([undefined, true])
    })

    it('leaves out what is tied only by one person, what matters little, and what shares no person', () => {
      scene()
      const texts = asked().map(entry => entry.text)
      expect(texts).not.toContain('Bob mentioned the weather.')
      expect(texts).not.toContain('Bob shrugged at the doorway in the cellar.')
      expect(texts).not.toContain('Carol wept in the cellar.')
    })

    it('is off when no association is asked for, and needs something that matched the moment', () => {
      scene()
      expect(asked({ associate: 0 })).toHaveLength(1)
      expect(asked({}, 'The band is tuning up')).toHaveLength(1)
    })

    it('is limited to the number asked for and explains the tie when asked to', () => {
      scene()
      saw(1, 'Bob swore in the cellar once.', 5, [bob.id], { tags: ['cellar'] })
      const found = recall(store, { characterId: alice.id, characters: store.characters.list(), situation: 'Alice asks Bob about the key', turn: 2, explain: true, policy: { ...DEFAULT_MEMORY_POLICY, recall: 1, associate: 1 } })
      expect(found.filter(entry => entry.linked)).toHaveLength(1)
      expect(found.find(entry => entry.linked)?.why?.linked).toEqual({ people: 1, tags: 1, place: false })
    })
  })

  it('tells how a vague memory was about people, not what happened', () => {
    saw(1, 'Bob whispered the secret code to Eleanor in the cellar.', 2, [bob.id], { gist: 'a whispered code' })
    const vague = ask('unrelated', 30)
    const entry = vague.find(candidate => candidate.clarity === 'vague')
    if (entry !== undefined) expect(entry.text).toBe('something to do with Bob')
  })
})

describe('how a character came to know what it recalls', () => {
  let store: SessionStore
  afterEach(() => { store.close() })

  it('says whether it heard, was told or worked it out, says nothing for what it saw, and never brings back a summary in place of the events under it', () => {
    store = memoryStore()
    const alice = store.characters.add(newCharacter({ sourceId: 'alice', name: 'Alice', aliases: [] }))
    const seen = (text: string, mode: 'witnessed' | 'heard' | 'told' | 'inferred') => store.events.add({ turn: 1, round: 1, text, importance: 3, tags: ['key'], involves: [] }, [{ characterId: alice.id, mode, content: text, gist: text.slice(0, 20), accuracy: 'accurate' }])
    seen('The brass key lay on the desk.', 'witnessed')
    seen('Someone said the brass key was moved.', 'heard')
    seen('Bob told Alice the brass key was in the cellar.', 'told')
    seen('The brass key must be in the vault.', 'inferred')
    store.summaries.add({ level: 'digest', fromTurn: 1, toTurn: 1, text: 'The brass key was a topic of much talk about the vault.' })
    const found = recall(store, { characterId: alice.id, characters: store.characters.list(), situation: 'Where is the brass key?', turn: 2, policy: { ...DEFAULT_MEMORY_POLICY, recall: 12 } })
    expect(found.map(entry => entry.mode)).toEqual(expect.arrayContaining([undefined, 'heard', 'told', 'inferred']))
    expect(found.find(entry => entry.text.startsWith('The brass key lay'))?.mode).toBeUndefined()
    expect(found.every(entry => entry.source.kind === 'perception' || entry.source.kind === 'memory')).toBe(true)
    expect(found.some(entry => entry.text.includes('topic of much talk'))).toBe(false)
  })
})
