import type { JsonValue, Session } from '@dsh-agentic-roleplay/state'
import { PACK_LIMITS } from '../../shared/interface-pack.ts'
import { defineCodec, isRecord, readMetadata, writeMetadata, type MetadataCodec } from '../storage/metadata.ts'

type StorageSession = Pick<Session, 'metadata'>

const keyOf = (pack: string): string => `roleplay.interface.${pack}`

type Store = Record<string, JsonValue>

/** Packs keep a JSON object under their own key: anything else is read as an empty store. */
const codecOf = (pack: string): MetadataCodec<Store> => defineCodec<Store>(keyOf(pack), value => {
  if (!isRecord(value)) return undefined
  return value as unknown as Store
})

function checkedKey(key: string): string {
  if (key === '' || key.length > 100) throw new RangeError('a key is 1 to 100 characters')
  return key
}

function read(session: StorageSession, pack: string): Store {
  return readMetadata(session.metadata, codecOf(pack)) ?? {}
}

/** What a pack keeps in a session: small JSON values by name. */
export class PackStorage {
  constructor(private readonly session: StorageSession, private readonly pack: string) {}

  get(key: string): unknown {
    return read(this.session, this.pack)[checkedKey(key)] ?? null
  }

  /** @throws {RangeError} when the store would pass its limit. */
  set(key: string, value: unknown): void {
    const next: Store = { ...read(this.session, this.pack), [checkedKey(key)]: (value === undefined ? null : value) as JsonValue }
    let json: string
    try { json = JSON.stringify(next) }
    catch { throw new RangeError('a stored value must be JSON') }
    if (Buffer.byteLength(json) > PACK_LIMITS.storageBytes) throw new RangeError(`a pack keeps at most ${PACK_LIMITS.storageBytes / 1024} KB in a story`)
    writeMetadata(this.session.metadata, codecOf(this.pack), next)
  }

  remove(key: string): void {
    checkedKey(key)
    const { [key]: _removed, ...rest } = read(this.session, this.pack)
    writeMetadata(this.session.metadata, codecOf(this.pack), rest)
  }
}
