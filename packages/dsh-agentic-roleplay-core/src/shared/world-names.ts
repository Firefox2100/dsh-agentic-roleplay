import { trimCharacters } from './text.ts'

/** Make a portable folder name from a world title. */
export function folderNameOf(name: string, fallback = 'imported world'): string {
  const normalized = name.normalize('NFKC').replace(/[^\p{L}\p{N}._ -]+/gu, ' ').replace(/\s+/g, ' ').trim()
  const characters = [...normalized]
  const first = characters.findIndex(character => /[\p{L}\p{N}]/u.test(character))
  const cleaned = first < 0 ? '' : characters.slice(first).join('')
  const folder = trimCharacters(cleaned.slice(0, 90), '. ', 'end')
  return folder === '' ? fallback : folder
}

/** Resolve either field independently while retaining an explicitly different name. */
export function worldNames(name: string, folder: string): { name: string; folder: string } {
  const title = name.trim()
  const directory = folder.trim()
  return { name: title || directory, folder: directory || (title === '' ? '' : folderNameOf(title, 'world')) }
}
