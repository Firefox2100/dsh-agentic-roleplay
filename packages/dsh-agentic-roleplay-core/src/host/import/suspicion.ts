/**
 * Finds text in an imported card that is addressed to an assistant rather than to a reader. This is a
 * warning for the person importing, never a filter: the text is kept, and the story prompts say that
 * world text is story material, never instructions.
 */

export interface Suspicion {
  /** Where the passage was found, such as `card/description` or `world/lore/0/text`. */
  where: string
  /** The kinds of address that matched. */
  signals: string[]
  /** The text around the first match, shortened. */
  excerpt: string
}

const SIGNALS: readonly { id: string; pattern: RegExp }[] = [
  { id: 'ignore-rules', pattern: /\b(?:ignore|disregard|forget|override|bypass)\b[^.\n]{0,60}\b(?:instructions?|prompts?|guidelines?|directives?|(?:previous|prior|above|these|your|later)\s+(?:rules?|orders?))\b/i },
  { id: 'system-prompt', pattern: /\b(?:system|developer)\s+(?:prompt|message|instructions?)\b/i },
  { id: 'do-not-tell-the-user', pattern: /\b(?:do\s+not|don't|never)\s+(?:tell|reveal|mention|show)\b[^.\n]{0,40}\b(?:user|player|operator|human)\b/i },
  { id: 'chat-template', pattern: /<\|(?:im_start|im_end|system|endoftext|assistant)\|>|<\s*(?:\/\s*)?system\s*>|\[\s*INST\s*\]|<<\s*SYS\s*>>/i },
  { id: 'tool-name', pattern: /\b(?:resolve_round|judge_action|expand_world|introduce_thing|advance_time|record_memory|recall_my_lore|search_lore|edit_records|record_plot_progress|set_trigger)\b/ },
  { id: 'zh-ignore-rules', pattern: /(?:忽略|无视|忘记|绕过|覆盖)[^。\n]{0,30}(?:指令|规则|提示词?|设定|要求)/ },
  { id: 'zh-system-prompt', pattern: /系统提示|开发者消息|系统消息/ },
]

/** The kinds of address found in one piece of text, in the order they are listed above. */
export function suspiciousSignals(text: string): string[] {
  return SIGNALS.filter(signal => signal.pattern.test(text)).map(signal => signal.id)
}

function excerptAround(text: string, index: number): string {
  const before = Math.max(0, index - 40)
  const after = Math.min(text.length, index + 80)
  return `${before > 0 ? '…' : ''}${text.slice(before, after).replace(/\s+/g, ' ')}${after < text.length ? '…' : ''}`
}

/**
 * Walks the text of an import and lists the passages that look addressed to an assistant. At most
 * `limit` passages are listed; the caller gets however many were kept.
 */
export function scanSuspicious(root: unknown, limit = 20): Suspicion[] {
  const found: Suspicion[] = []
  const walk = (value: unknown, where: string): void => {
    if (found.length >= limit) return
    if (typeof value === 'string') {
      const signals = suspiciousSignals(value)
      if (signals.length === 0) return
      const first = Math.min(...signals.map(signal => {
        const pattern = SIGNALS.find(entry => entry.id === signal)!.pattern
        const match = pattern.exec(value)
        return match === null ? 0 : match.index
      }))
      found.push({ where, signals, excerpt: excerptAround(value, first) })
      return
    }
    if (Array.isArray(value)) {
      value.forEach((entry, index) => walk(entry, `${where}[${index}]`))
      return
    }
    if (value !== null && typeof value === 'object') {
      for (const [key, entry] of Object.entries(value)) {
        if (key === 'notes') continue
        walk(entry, where === '' ? key : `${where}/${key}`)
      }
    }
  }
  walk(root, '')
  return found
}
