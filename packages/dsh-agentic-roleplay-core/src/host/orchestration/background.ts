import type { Session } from '@dsh-agentic-roleplay/state'
import type { BackgroundCandidate } from './boundaries.ts'

/** The most background entries one character is given for one moment. */
export const MAX_BACKGROUND = 3
/** The most entries put to the decision model for one character and moment. */
export const MAX_CANDIDATES = 12
const MAX_TEXT = 900
const MAX_SUMMARY = 300

/** The background a character may read: what it has a knowledge edge to and what everyone knows. A missing edge means it does not know the entry exists. */
export function knownLore(story: Pick<Session, 'lore' | 'knowledge'>, characterId: number): BackgroundCandidate[] {
  const own = new Set(story.knowledge.list(characterId as never, 'lore').map(entry => entry.subjectId))
  return story.lore.list()
    .filter(entry => own.has(entry.id) || entry.scope === 'everyone')
    .slice(0, MAX_CANDIDATES)
    .map(entry => ({ title: entry.title, summary: (entry.summary || entry.body).slice(0, MAX_SUMMARY), text: (entry.body || entry.summary).slice(0, MAX_TEXT), secret: entry.scope !== 'everyone' }))
}
