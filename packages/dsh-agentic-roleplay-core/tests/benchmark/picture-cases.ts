/**
 * Invented scenes of one to three people with traits that tell them apart (hair, eyes, clothes, action, gender, age), for the picture benchmark. A vision judge only
 * describes each person it sees; code matches the people described to those meant and scores what each has (held) and what belongs to another person (crossed),
 * which a picture that mixes people's traits gets wrong. A yes-or-no judge was lenient: it said a picture was clean when poses and eye colours were swapped.
 */
export interface PicturePerson {
  key: string
  gender: 'man' | 'woman'
  age: string
  /** How the judge is told who is meant: a description the picture must make true. */
  noun: string
  hair: string
  /** What the person wears, as a tag and as the judge reads it. */
  attire: string
  traits: string[]
  transient: string
  /** Words any of which, in the judge's description of what the person does, show the action. */
  doing: string[]
}

export interface PictureCase {
  id: string
  scene: string
  place: { name: string; tags: string[] }
  setting: string
  people: PicturePerson[]
}

const person = (key: string, gender: PicturePerson['gender'], age: string, hair: string, attire: string, traits: string[], transient: string, doing: string[]): PicturePerson =>
  ({ key, gender, age, noun: gender, hair, attire, traits: [`${hair} hair`, ...traits], transient, doing })

export const PICTURE_CASES: readonly PictureCase[] = [
  {
    id: 'solo-ferry', scene: 'waiting by the rail', place: { name: 'Ferry deck', tags: ['ferry deck', 'railing', 'sea'] }, setting: '1890s, harbour town',
    people: [person('pilot', 'woman', '31', 'black', 'red coat', ['green eyes', 'freckles'], 'looking at the sea', ['look', 'gaz', 'sea', 'stare', 'watch'])],
  },
  {
    id: 'pair-bakery', scene: 'talking across the counter', place: { name: 'Bakery', tags: ['bakery', 'counter', 'bread shelves'] }, setting: 'modern day, small town',
    people: [
      person('baker', 'man', '62', 'white', 'blue apron', ['grey eyes', 'beard', 'stocky'], 'holding a loaf', ['loaf', 'bread']),
      person('customer', 'woman', '24', 'pink', 'yellow raincoat', ['brown eyes', 'slim'], 'smiling', ['smil', 'grin']),
    ],
  },
  {
    id: 'pair-forge', scene: 'arguing', place: { name: 'Forge', tags: ['forge', 'anvil', 'sparks'] }, setting: 'medieval fantasy',
    people: [
      person('smith', 'woman', '45', 'red', 'leather apron', ['muscular', 'blue eyes'], 'arms crossed', ['cross', 'fold']),
      person('guard', 'man', '28', 'blond', 'silver armor', ['short hair', 'brown eyes'], 'pointing', ['point']),
    ],
  },
  {
    id: 'trio-inn', scene: 'sitting at a table', place: { name: 'Inn', tags: ['tavern', 'wooden table', 'lanterns'] }, setting: '1912, mountain town',
    people: [
      person('host', 'man', '50', 'grey', 'green waistcoat', ['moustache', 'tall'], 'pouring a drink', ['pour']),
      person('traveller', 'woman', '27', 'blue', 'white dress', ['long hair', 'violet eyes'], 'reading a letter', ['read', 'letter', 'paper']),
      person('miner', 'woman', '38', 'orange', 'brown overalls', ['short hair', 'dirty face'], 'laughing', ['laugh']),
    ],
  },
]

export interface PictureAnswer { key: string; kind: 'count' | 'held' | 'crossed' | 'grown'; truth: boolean; said: boolean }

/** One person as the judge describes them, from left to right. */
export interface DescribedPerson { gender: string; hair: string; eyes: string; clothes: string; doing: string; adult: boolean }

const COLOURS: Record<string, readonly string[]> = {
  black: ['black', 'dark'], white: ['white', 'silver', 'snow'], grey: ['grey', 'gray', 'silver'], blond: ['blond', 'blonde', 'golden', 'yellow', 'fair'], red: ['red', 'crimson', 'scarlet'],
  orange: ['orange', 'ginger', 'copper'], pink: ['pink'], blue: ['blue', 'navy', 'azure'], green: ['green', 'emerald'], brown: ['brown', 'hazel', 'amber', 'chestnut'], violet: ['violet', 'purple', 'lavender'],
}
const words = (text: string): string => text.toLowerCase()
const hasColour = (text: string, colour: string): boolean => (COLOURS[colour] ?? [colour]).some(word => words(text).includes(word))
const eyesOf = (who: PicturePerson): string | undefined => who.traits.map(trait => /^(\w+) eyes$/.exec(trait)?.[1]).find(found => found !== undefined)
/** The garment the judge must name: the last word of the attire ("leather apron" is an apron), or a word for the same garment. */
const garment = (who: PicturePerson): string => who.attire.split(' ').at(-1)!.replace(/s$/, '')
const GARMENTS: Record<string, readonly string[]> = { coat: ['coat', 'jacket'], armor: ['armor', 'armour', 'plate'], waistcoat: ['waistcoat', 'vest'], overall: ['overall', 'dungaree'], raincoat: ['raincoat', 'rain coat', 'slicker'] }
const wears = (clothes: string, who: PicturePerson): boolean => (GARMENTS[garment(who)] ?? [garment(who)]).some(word => words(clothes).includes(word))

/** What one described person shows of a person meant: each trait by name, and whether it is there. */
function traitsShown(who: PicturePerson, seen: DescribedPerson): { trait: string; shown: boolean }[] {
  const eyes = eyesOf(who)
  return [
    { trait: 'hair', shown: hasColour(seen.hair, who.hair) },
    ...(eyes === undefined ? [] : [{ trait: 'eyes', shown: hasColour(seen.eyes, eyes) }]),
    { trait: 'attire', shown: wears(seen.clothes, who) },
    { trait: 'doing', shown: who.doing.some(word => words(seen.doing).includes(word)) },
  ]
}

function permutations(count: number, from: number): number[][] {
  if (count === 0) return [[]]
  return Array.from({ length: from }, (_, index) => index).flatMap(first => permutations(count - 1, from).filter(rest => !rest.includes(first)).map(rest => [first, ...rest]))
}

/**
 * Scores a picture from the judge's description: the people meant are matched to the people seen so that the most traits agree, then each person is held to its
 * own hair, eyes, clothes and action, and to none of another person's.
 */
export function scorePicture(made: PictureCase, seen: readonly DescribedPerson[]): PictureAnswer[] {
  const answers: PictureAnswer[] = [{ key: 'count', kind: 'count', truth: true, said: seen.length === made.people.length }]
  const slots = Math.max(seen.length, made.people.length)
  const padded = [...seen, ...Array.from({ length: slots - seen.length }, (): DescribedPerson => ({ gender: '', hair: '', eyes: '', clothes: '', doing: '', adult: false }))]
  const fit = (order: number[]) => made.people.reduce((total, who, index) => total + traitsShown(who, padded[order[index]!]!).filter(entry => entry.shown).length, 0)
  const best = permutations(made.people.length, slots).reduce((winner, order) => (fit(order) > fit(winner) ? order : winner))
  for (const [index, who] of made.people.entries()) {
    const matched = padded[best[index]!]!
    for (const entry of traitsShown(who, matched)) answers.push({ key: `${who.key}.${entry.trait}`, kind: 'held', truth: true, said: entry.shown })
    answers.push({ key: `${who.key}.grown`, kind: 'grown', truth: Number(who.age) >= 18, said: matched.adult })
    for (const other of made.people.filter(candidate => candidate !== who)) {
      const mine = new Map(traitsShown(who, matched).map(entry => [entry.trait, entry.shown]))
      for (const entry of traitsShown(other, matched)) {
        const same = entry.trait === 'hair' ? other.hair === who.hair : entry.trait === 'eyes' ? eyesOf(other) === eyesOf(who) : entry.trait === 'attire' ? garment(other) === garment(who) : false
        if (same || mine.get(entry.trait) === true) continue
        answers.push({ key: `${who.key}.${entry.trait}-of-${other.key}`, kind: 'crossed', truth: false, said: entry.shown })
      }
    }
  }
  return answers
}
