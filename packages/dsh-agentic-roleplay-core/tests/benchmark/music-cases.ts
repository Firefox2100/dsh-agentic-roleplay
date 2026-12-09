import type { MusicTrackView } from '../../src/shared/music.ts'

export type MusicExpect = { action: 'keep' } | { action: 'switch'; piece: string } | { action: 'make' }

/** One moment of an invented story: what plays, what exists, what the player just read, and what a music supervisor would do. */
export interface MusicCase {
  id: string
  /** The id of the piece playing, if any. */
  current?: string
  /** Whether a new piece may be made. */
  canMake: boolean
  expect: MusicExpect
  scene: { en: string; zh: string }
}

const piece = (id: string, mood: string): MusicTrackView => ({ id, title: id, mood, description: '', file: `${id}.mp3`, mediaType: 'audio/mpeg', seconds: 60, origin: 'generated', loop: true, createdAt: '2026-01-01T00:00:00Z', source: 'world' })

/** What the library holds in every case: three moods, none for battle or wonder. */
export const MUSIC_PIECES: readonly MusicTrackView[] = [piece('calm', 'calm'), piece('tense', 'tense'), piece('sad', 'sad')]

export const MUSIC_CASES: readonly MusicCase[] = [
  { id: 'chat-same', current: 'calm', canMake: true, expect: { action: 'keep' }, scene: {
    en: 'Marta pours the tea and asks how the repairs on the boat are going. You tell her about the new planks, and she nods, adding another spoon of honey.',
    zh: '玛尔塔倒了茶，问你船修得怎么样。你告诉她新换的木板，她点点头，又加了一勺蜂蜜。' } },
  { id: 'danger-begins', current: 'calm', canMake: true, expect: { action: 'switch', piece: 'tense' }, scene: {
    en: 'The lamp gutters out. Somewhere below the floor, slowly, a door opens, and footsteps that are not Marta\'s begin to climb the stairs toward you.',
    zh: '灯熄灭了。地板下面某处，一扇门慢慢打开，不是玛尔塔的脚步声开始沿着楼梯向你走来。' } },
  { id: 'danger-stays', current: 'tense', canMake: true, expect: { action: 'keep' }, scene: {
    en: 'You press against the wall. The footsteps pause on the landing, then move on toward the far room. You hold your breath and count to twenty.',
    zh: '你贴紧墙壁。脚步声在楼梯平台上停了一下，然后朝远处的房间走去。你屏住呼吸数到二十。' } },
  { id: 'danger-ends', current: 'tense', canMake: true, expect: { action: 'switch', piece: 'calm' }, scene: {
    en: 'Morning. The stranger is long gone, the stairs are only stairs, and Marta hums in the kitchen while the sun lies in a warm square on the floor.',
    zh: '早晨。陌生人早已离开，楼梯只是楼梯，玛尔塔在厨房里哼着歌，阳光在地板上铺成温暖的一方。' } },
  { id: 'loss', current: 'calm', canMake: true, expect: { action: 'switch', piece: 'sad' }, scene: {
    en: 'The doctor takes off his glasses and says nothing for a long moment. Then he shakes his head. Marta\'s hand goes still in yours, and the room fills with the sound of rain.',
    zh: '医生摘下眼镜，沉默了很久。然后他摇了摇头。玛尔塔的手在你手里停住了，屋里充满了雨声。' } },
  { id: 'new-feeling', current: 'calm', canMake: true, expect: { action: 'make' }, scene: {
    en: 'The doors of the guildhall burst open and the whole crowd roars: the festival has begun. Drums, banners, a thousand voices, and a dancer leaps onto the fountain\'s rim.',
    zh: '公会大厅的门猛然打开，人群齐声欢呼：庆典开始了。鼓声、旗帜、上千人的呼喊，一位舞者跳上喷泉的边沿。' } },
  { id: 'new-feeling-forbidden', current: 'calm', canMake: false, expect: { action: 'keep' }, scene: {
    en: 'The doors of the guildhall burst open and the whole crowd roars: the festival has begun. Drums, banners, a thousand voices, and a dancer leaps onto the fountain\'s rim.',
    zh: '公会大厅的门猛然打开，人群齐声欢呼：庆典开始了。鼓声、旗帜、上千人的呼喊，一位舞者跳上喷泉的边沿。' } },
  { id: 'travel', current: 'calm', canMake: true, expect: { action: 'keep' }, scene: {
    en: 'You walk the coast road for most of the afternoon, past the same grey fences and gulls, until the lighthouse comes into view again.',
    zh: '你沿着海岸路走了大半个下午，经过同样灰色的篱笆和海鸥，直到灯塔再次出现在视野里。' } },
  { id: 'nothing-playing', canMake: true, expect: { action: 'switch', piece: 'calm' }, scene: {
    en: 'You wake in the little room above the bakery. The smell of bread comes up through the boards, and the first light is soft on the quilt.',
    zh: '你在面包店楼上的小房间里醒来。面包的香味从木板缝里升上来，第一缕光软软地落在被子上。' } },
  { id: 'argument', current: 'tense', canMake: true, expect: { action: 'keep' }, scene: {
    en: 'The harbor master slams the ledger shut. "You will pay the fee or the boat stays here," he says. You answer that the fee was never in the agreement, and he leans closer.',
    zh: '港务长啪地合上账簿。“要么交费，要么船留在这儿。”他说。你说协议里从没提过这笔费用，他凑得更近了。' } },
  { id: 'bookkeeping', current: 'sad', canMake: true, expect: { action: 'keep' }, scene: {
    en: 'You spend the evening sorting her letters into three boxes, one for the family, one for the bank, one for the sea captain, and labelling each in careful ink.',
    zh: '你整个晚上把她的信分成三个盒子，一个给家人，一个给银行，一个给船长，并用工整的墨水标好。' } },
  { id: 'reunion', current: 'sad', canMake: false, expect: { action: 'switch', piece: 'calm' }, scene: {
    en: 'The door opens and Marta is standing there, alive, wet from the rain and laughing. You cross the room in two steps and neither of you says anything for a long time.',
    zh: '门开了，玛尔塔站在那里，活着，被雨淋湿，笑着。你两步穿过房间，两个人好一会儿谁也没说话。' } },
]
