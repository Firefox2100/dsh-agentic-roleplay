import type { JsonValue } from 'dsh-roleplay-model'

/** The part of a session's metadata a codec needs: one value by key. */
export interface MetadataStore {
  getValue(key: string): unknown
  setValue(key: string, value: JsonValue): void
  deleteValue?(key: string): boolean
}

/**
 * How one key of the story's metadata is stored. JSON can hold anything, so a value read back is
 * checked before the code that uses it sees it: a key that no longer has the shape it was written
 * with reads as absent instead of breaking the turn. `encode` keeps the writer honest in the same
 * place.
 */
export interface MetadataCodec<T> {
  readonly key: string
  readonly decode: (value: unknown) => T | undefined
  readonly encode: (value: T) => JsonValue
}

export function defineCodec<T>(
  key: string,
  decode: (value: unknown) => T | undefined,
  encode: (value: T) => JsonValue = value => value as unknown as JsonValue,
): MetadataCodec<T> {
  return {
    key,
    decode: value => (value === undefined ? undefined : decode(value)),
    encode,
  }
}

export function readMetadata<T>(store: Pick<MetadataStore, 'getValue'>, codec: MetadataCodec<T>): T | undefined {
  return codec.decode(store.getValue(codec.key))
}

export function writeMetadata<T>(store: Pick<MetadataStore, 'setValue'>, codec: MetadataCodec<T>, value: T): void {
  store.setValue(codec.key, codec.encode(value))
}

export function clearMetadata<T>(store: MetadataStore, codec: MetadataCodec<T>): void {
  if (store.deleteValue !== undefined) {
    store.deleteValue(codec.key)
    return
  }
  store.setValue(codec.key, null)
}

/** A JSON object, which is what most metadata records are. */
export function isRecord(value: unknown): value is Record<string, JsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A whole number that is not NaN or infinite. */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
}

export function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every(item => typeof item === 'string') ? value : undefined
}

export function numberArray(value: unknown): number[] | undefined {
  return Array.isArray(value) && value.every(item => isInteger(item)) ? value : undefined
}
