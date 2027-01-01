import { foundAs, type OtherName } from '@/lib/otherNames'

/** What a key of the Russian layout types in the Latin one, and the other way round: words begun in
 * the wrong layout are found all the same. */
const LATIN = "`qwertyuiop[]asdfghjkl;'zxcvbnm,.~{}:\"<>"
const RUSSIAN = 'ёйцукенгшщзхъфывапролджэячсмитьбюёхъжэбю'
const swapped = (words: string) =>
  [...words.toLowerCase()].map((letter) => {
    const latin = LATIN.indexOf(letter)
    if (latin >= 0) return RUSSIAN[latin]
    const russian = RUSSIAN.indexOf(letter)
    return russian >= 0 ? LATIN[russian] : letter
  }).join('')

/** As the server reads the words of a search (words.rs): no difference between large and small letters,
 * ё and е, _ and a space; a comma parts the words. */
const plain = (text: string) => text.toLowerCase().replace(/ё/g, 'е').replace(/_/g, ' ')
const parts = (text: string) => text.split(/[\s,]+/).map((word) => plain(word).trim()).filter(Boolean)

/** Those of the items whose text holds every word asked for, in any order, as they stand; typed in the
 * wrong keyboard layout, when nothing has them otherwise. Without words, all of them. */
export function holding<T>(items: T[], words: string, text: (item: T) => string): T[] {
  const look = (asked: string[]) => {
    if (!asked.length) return []
    return items.filter((item) => {
      const inside = plain(text(item))
      return asked.every((word) => inside.includes(word))
    })
  }
  const asked = parts(words)
  if (!asked.length) return items
  const found = look(asked)
  return found.length ? found : look(parts(swapped(words)))
}

/** How well a name and its line answer to the words asked: lower is better, null when a word is in neither. */
function worth(label: string, note: string, asked: string[]): number | null {
  const name = plain(label)
  const line = plain(note)
  let sum = 0
  for (const word of asked) {
    const place = name.indexOf(word)
    if (place === 0) continue
    if (place > 0) sum += /[\p{L}\p{N}]/u.test(name[place - 1]) ? 2 : 1
    // Without its last letter: the endings of Russian ("тема" finds "тёмную тему").
    else if (word.length > 3 && name.includes(word.slice(0, -1))) sum += 4
    else if (line.includes(word)) sum += 6
    else return null
  }
  return sum
}

/** A name of another program is worth less than our own, more than a line that only mentions the word. */
const OTHER = 3
/** Fewer Latin or Russian letters than this are in the names of everything; two signs of Chinese are a word. */
const LEAST_OTHER = 3

/** Those of the entries that hold every word asked for, the best first; equally good ones keep their
 * order. One found by the name another program has for it (`also`) says so in its line. */
export function foundOf<T extends { label: string; note: string; also?: OtherName[] }>(entries: T[], words: string): T[] {
  const look = (text: string) => {
    const asked = parts(text)
    if (!asked.length) return []
    return entries
      .map((entry) => {
        let best = { entry, sum: worth(entry.label, entry.note, asked) }
        for (const other of asked.join('').length < (/\p{Script=Han}/u.test(text) ? 2 : LEAST_OTHER) ? [] : (entry.also ?? [])) {
          const met = worth(other.name, '', asked)
          // The whole name, not a word of a longer one.
          const sum = met !== null && plain(other.name) === asked.join(' ') ? met - 1 : met
          if (sum !== null && (best.sum === null || sum + OTHER < best.sum)) best = { entry: { ...entry, note: foundAs(other, entry.note) }, sum: sum + OTHER }
        }
        return best
      })
      .filter((one): one is { entry: T; sum: number } => one.sum !== null)
      .sort((a, b) => a.sum - b.sum)
      .map(({ entry }) => entry)
  }
  const found = look(words)
  return found.length ? found : look(swapped(words))
}
