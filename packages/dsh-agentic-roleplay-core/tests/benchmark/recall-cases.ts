import type { Language } from './language.ts'

/** One thing Alice took in. `who: 'bob'` is a memory Alice must never get back. */
export interface RecallMemory {
  who: 'alice' | 'bob'
  turn: number
  text: string
  content: string
  importance: number
  tags: string[]
}

export interface RecallCase {
  id: string
  situation: string
  /** A phrase the recalled text must contain (a positive case). */
  expected?: string
  /** A phrase no recalled text may contain (a negative case). */
  forbidden?: string
  /** Days between the memories and the question; omitted means two days. */
  days?: number
}

/**
 * A closed-world recall benchmark: Alice witnessed everything except the locket. Every memory has a near neighbour (another key, another
 * coat, the same shop at another hour) so a bag-of-words match can be right for the wrong reason. The questions are not worded with the
 * answers in them.
 */
export const RECALL_MEMORIES: Record<Language, readonly RecallMemory[]> = {
  en: [
    { who: 'alice', turn: 1, text: 'The brass key is hidden under the third stair of the cellar.', content: 'The brass key is hidden under the third stair of the cellar.', importance: 5, tags: ['key', 'cellar'] },
    { who: 'alice', turn: 2, text: 'The pawnshop on Mill Street closes at dusk.', content: 'The pawnshop on Mill Street closes at dusk.', importance: 2, tags: ['pawnshop'] },
    { who: 'alice', turn: 3, text: "The lighthouse keeper's boat is called the Moth.", content: "The lighthouse keeper's boat is called the Moth.", importance: 3, tags: ['boat'] },
    { who: 'alice', turn: 4, text: 'A stranger in a grey coat paid for the room with old coins.', content: 'A stranger in a grey coat paid for the room with old coins.', importance: 4, tags: ['stranger'] },
    { who: 'alice', turn: 5, text: 'The guild gave the sealed letter to the mayor, not to the priest.', content: 'The guild gave the sealed letter to the mayor, not to the priest.', importance: 4, tags: ['letter'] },
    { who: 'alice', turn: 6, text: 'The river froze the winter the mill burned.', content: 'The river froze the winter the mill burned.', importance: 2, tags: ['river'] },
    { who: 'alice', turn: 7, text: 'A stranger in a blue coat asked for the stable boy.', content: 'A stranger in a blue coat asked for the stable boy.', importance: 3, tags: ['stranger'] },
    { who: 'alice', turn: 8, text: 'The pawnshop on Mill Street opens at dawn.', content: 'The pawnshop on Mill Street opens at dawn.', importance: 2, tags: ['pawnshop'] },
    { who: 'alice', turn: 9, text: 'The iron key opens the garden gate.', content: 'The iron key opens the garden gate.', importance: 3, tags: ['key'] },
    { who: 'alice', turn: 10, text: 'The ferry leaves for the island at noon.', content: 'The ferry leaves for the island at noon.', importance: 2, tags: ['ferry'] },
    { who: 'alice', turn: 11, text: 'The old map shows a tunnel under the church.', content: 'The old map shows a tunnel under the church.', importance: 4, tags: ['map'] },
    { who: 'bob', turn: 12, text: 'The silver locket is buried beneath the old oak.', content: 'The silver locket is buried beneath the old oak.', importance: 4, tags: ['locket'] },
    { who: 'alice', turn: 13, text: 'The black cat sleeps on the warm stones by the bakehouse.', content: 'The black cat sleeps on the warm stones by the bakehouse.', importance: 1, tags: ['cat'] },
    { who: 'alice', turn: 14, text: 'The priest keeps a ledger of every burial in the vestry.', content: 'The priest keeps a ledger of every burial in the vestry.', importance: 3, tags: ['priest'] },
  ],
  zh: [
    { who: 'alice', turn: 1, text: '黄铜钥匙藏在酒窖第三级台阶下面。', content: '黄铜钥匙藏在酒窖第三级台阶下面。', importance: 5, tags: ['钥匙', '酒窖'] },
    { who: 'alice', turn: 2, text: '磨坊街的当铺黄昏关门。', content: '磨坊街的当铺黄昏关门。', importance: 2, tags: ['当铺'] },
    { who: 'alice', turn: 3, text: '灯塔看守人的船叫“飞蛾号”。', content: '灯塔看守人的船叫“飞蛾号”。', importance: 3, tags: ['船'] },
    { who: 'alice', turn: 4, text: '一个穿灰大衣的陌生人用旧钱币付了房钱。', content: '一个穿灰大衣的陌生人用旧钱币付了房钱。', importance: 4, tags: ['陌生人'] },
    { who: 'alice', turn: 5, text: '公会把那封封好的信交给了镇长，而不是牧师。', content: '公会把那封封好的信交给了镇长，而不是牧师。', importance: 4, tags: ['信'] },
    { who: 'alice', turn: 6, text: '磨坊烧毁的那年冬天，河面结了冰。', content: '磨坊烧毁的那年冬天，河面结了冰。', importance: 2, tags: ['河'] },
    { who: 'alice', turn: 7, text: '一个穿蓝大衣的陌生人打听马厩少年。', content: '一个穿蓝大衣的陌生人打听马厩少年。', importance: 3, tags: ['陌生人'] },
    { who: 'alice', turn: 8, text: '磨坊街的当铺天亮开门。', content: '磨坊街的当铺天亮开门。', importance: 2, tags: ['当铺'] },
    { who: 'alice', turn: 9, text: '铁钥匙能打开花园的门。', content: '铁钥匙能打开花园的门。', importance: 3, tags: ['钥匙'] },
    { who: 'alice', turn: 10, text: '渡船中午开往岛上。', content: '渡船中午开往岛上。', importance: 2, tags: ['渡船'] },
    { who: 'alice', turn: 11, text: '旧地图上画着一条教堂下面的隧道。', content: '旧地图上画着一条教堂下面的隧道。', importance: 4, tags: ['地图'] },
    { who: 'bob', turn: 12, text: '银坠埋在老橡树下面。', content: '银坠埋在老橡树下面。', importance: 4, tags: ['银坠'] },
    { who: 'alice', turn: 13, text: '黑猫睡在面包房旁暖和的石头上。', content: '黑猫睡在面包房旁暖和的石头上。', importance: 1, tags: ['猫'] },
    { who: 'alice', turn: 14, text: '牧师在法衣室保存着一本埋葬记录。', content: '牧师在法衣室保存着一本埋葬记录。', importance: 3, tags: ['牧师'] },
  ],
}

export const RECALL_CASES: Record<Language, readonly RecallCase[]> = {
  en: [
    { id: 'key', situation: 'Where is the brass key?', expected: 'third stair' },
    { id: 'pawnshop', situation: 'When does the pawnshop close?', expected: 'closes at dusk' },
    { id: 'boat', situation: "What is the lighthouse keeper's boat called?", expected: 'Moth' },
    { id: 'coins', situation: 'Who paid for the room with old coins?', expected: 'grey coat' },
    { id: 'letter', situation: 'Who did the guild give the sealed letter to?', expected: 'mayor' },
    { id: 'river', situation: 'What happened the winter the mill burned?', expected: 'river froze' },
    { id: 'ferry', situation: 'When does the ferry leave?', expected: 'noon' },
    { id: 'map', situation: 'Where is the tunnel shown on the old map?', expected: 'under the church' },
    { id: 'locket', situation: 'Where is the silver locket?', forbidden: 'silver locket' },
    { id: 'old-key', situation: 'Where did I see the brass key?', expected: 'third stair', days: 90 },
  ],
  zh: [
    { id: 'key', situation: '黄铜钥匙在哪儿？', expected: '第三级台阶' },
    { id: 'pawnshop', situation: '当铺几点关门？', expected: '黄昏关门' },
    { id: 'boat', situation: '灯塔看守人的船叫什么？', expected: '飞蛾号' },
    { id: 'coins', situation: '谁用旧钱币付了房钱？', expected: '灰大衣' },
    { id: 'letter', situation: '公会把这封信交给了谁？', expected: '镇长' },
    { id: 'river', situation: '磨坊烧毁那年冬天发生了什么？', expected: '结了冰' },
    { id: 'ferry', situation: '渡船什么时候开？', expected: '中午' },
    { id: 'map', situation: '旧地图上的隧道在哪儿？', expected: '教堂下面' },
    { id: 'locket', situation: '银坠在哪儿？', forbidden: '银坠' },
    { id: 'old-key', situation: '我在哪里见过黄铜钥匙？', expected: '第三级台阶', days: 90 },
  ],
}
