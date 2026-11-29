/** Where the records of a story came from, for the person who edits it: the editor sees all of it, the player's sidebar sees none of it. */
export interface EditorHistory {
  threads: { id: number; text: string; status: 'open' | 'resolved'; openedTurn: number; resolvedTurn?: number; opened?: string; resolved?: string; playerKnows: boolean }[]
  relationships: { from: string; to: string; changes: { turn: number; label: string; trust: number; affinity: number; tension: number; event?: string }[] }[]
  pastBeliefs: { character: string; text: string; how: 'revised' | 'retracted'; formedTurn: number; endedTurn?: number }[]
  learned: { character: string; subject: string; kind: string; turn: number; from: string }[]
}
