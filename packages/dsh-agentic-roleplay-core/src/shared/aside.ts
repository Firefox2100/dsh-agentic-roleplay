/** One line of a conversation outside the story, as the tab keeps it: the server never stores it. */
export interface AsideLine {
  from: 'player' | 'character'
  text: string
}

export interface AsideRequest {
  /** The key of the character spoken to. */
  character: string
  say: string
  history: AsideLine[]
}

/** Who the player can talk with outside the story: people their character knows, and whether the story allows it. */
export interface AsideStatus {
  enabled: boolean
  awareness: 'story' | 'full'
  characters: { key: string; name: string }[]
}

export const MAX_ASIDE_SAY = 1000
export const MAX_ASIDE_REPLY = 800
export const MAX_ASIDE_HISTORY = 12
