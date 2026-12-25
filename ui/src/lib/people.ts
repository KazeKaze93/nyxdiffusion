import { t } from '@/lib/i18n'

/** How many people a prompt draws, as booru tags say it, and whether the main prompt says so of
 * the regions: with each person in a region and no count in the main prompt, the model draws one. */

export interface People {
  girls: number
  boys: number
}

const COUNTS = /(?<![\w-])(\d+)\+?(girl|boy|other)s?(?![\w-])/gi
const SOLO = /(?<![\w-])solo(?![\w-])/i
const MANY = /(?<![\w-])(multiple (girls|boys|others)|couple|group|two (girls|women|boys|men|people)|three (girls|women|boys|men|people)|duo|trio)(?![\w-])/i

/** How many people the words count: 0 where they say nothing of it, Infinity for "many". */
export function counted(words: string): number {
  if (MANY.test(words)) return Infinity
  const sum = [...words.matchAll(COUNTS)].reduce((total, match) => total + Number(match[1]), 0)
  return sum || (SOLO.test(words) ? 1 : 0)
}

/** The people of the regions, one for a region whose words name a person; a region of a place alone has none. */
export function peopleOf(regions: string[]): People {
  const people: People = { girls: 0, boys: 0 }
  for (const words of regions) {
    const told = [...words.matchAll(COUNTS)]
    if (told.length) {
      for (const match of told) people[match[2].toLowerCase() === 'boy' ? 'boys' : 'girls'] += Number(match[1])
      continue
    }
    if (/(?<![\w-])(female|girl|woman|lady|futa\w*)(?![\w-])/i.test(words)) people.girls += 1
    else if (/(?<![\w-])(male|boy|man|guy)(?![\w-])/i.test(words)) people.boys += 1
    else if (/(?<![\w-])(hair|eyes|breasts|ponytail|twintails)(?![\w-])/i.test(words)) people.girls += 1
  }
  return people
}

const tag = (count: number, one: string) => (count ? `${count}${one}${count > 1 ? 's' : ''}` : '')
/** People as booru tags: `2girls`, `1girl, 1boy`. */
export const countTags = ({ girls, boys }: People) => [tag(girls, 'girl'), tag(boys, 'boy')].filter(Boolean).join(', ')

/** The tags the main prompt lacks for its regions, or '' when it counts enough people. `whole` is
 * the main prompt with its styles. */
export function missingCount(whole: string, regions: string[]): string {
  const people = peopleOf(regions)
  const all = people.girls + people.boys
  return all >= 2 && counted(whole) < all ? countTags(people) : ''
}

/** The prompt with the count put first, in place of the smaller one it had. */
export function withPeople(prompt: string, tags: string): string {
  const rest = prompt
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part && !/^(\d+\+?(girl|boy|other)s?|solo)$/i.test(part))
  return [tags, ...rest].join(', ')
}

/** Whether the words describe how a person looks: in the main prompt that goes to every region. */
export const describesPerson = (words: string) => /(?<![\w-])(female|male|woman|man|\w+ (hair|eyes|breasts))(?![\w-])/i.test(words)

export const countLine = (tags: string) => t('The regions describe several people, but the main prompt does not say how many: the model may draw only one. Add {0}?', tags)
