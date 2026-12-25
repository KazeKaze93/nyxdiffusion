/** What a key of the Russian layout types in the Latin one, and the other way round: words begun in
 * the wrong layout are found all the same. */
const LATIN = "qwertyuiop[]asdfghjkl;'zxcvbnm,."
const RUSSIAN = 'йцукенгшщзхъфывапролджэячсмитьбю'
const swapped = (words: string) =>
  [...words].map((letter) => {
    const latin = LATIN.indexOf(letter)
    if (latin >= 0) return RUSSIAN[latin]
    const russian = RUSSIAN.indexOf(letter)
    return russian >= 0 ? LATIN[russian] : letter
  }).join('')

const plain = (text: string) => text.toLowerCase().replace(/ё/g, 'е')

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

/** Those of the entries that hold every word asked for, the best first; equally good ones keep their order. */
export function foundOf<T extends { label: string; note: string }>(entries: T[], words: string): T[] {
  const look = (text: string) => {
    const asked = text.split(/\s+/).filter(Boolean)
    return entries
      .map((entry) => ({ entry, sum: worth(entry.label, entry.note, asked) }))
      .filter((one): one is { entry: T; sum: number } => one.sum !== null)
      .sort((a, b) => a.sum - b.sum)
      .map(({ entry }) => entry)
  }
  const asked = plain(words.trim())
  const found = look(asked)
  return found.length ? found : look(plain(swapped(asked)))
}
