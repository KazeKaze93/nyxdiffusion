/** Words written as tags or as sentences, told apart as nyxdiffusion/words.py tells them. */

/** A piece of this many words or more between two commas is a clause, not a tag. */
const CLAUSE_WORDS = 6
const SENTENCE_END = /[A-Za-z0-9)\]][.!?]+\s+\S/
const ENDS_SENTENCE = /[.!?:;…]['")\]]*$/
/** Whether the words end as a sentence does: what follows them needs no comma. */
export const endsSentence = (text: string) => ENDS_SENTENCE.test(text)
const WEIGHTS = /<[^>]*>|\([^()]*:\s*-?[\d.]+\s*\)/g

/** The pieces between commas and lines, LoRA tags and weights left out. */
export const piecesOf = (text: string) =>
  text
    .replace(WEIGHTS, ' ')
    .split(/[,\n]/)
    .map((piece) => piece.trim())
    .filter(Boolean)

/** Whether the words are written as sentences: a clause of six words or more between two
 * commas, or a sentence ending inside a piece or at the end of one of three words or more. */
export function isSentences(text: string): boolean {
  return piecesOf(text).some((piece) => {
    const count = piece.split(/\s+/).length
    return count >= CLAUSE_WORDS || SENTENCE_END.test(piece) || (count >= 3 && ENDS_SENTENCE.test(piece))
  })
}

/** Words put one after another: after a sentence's end with a space, else with ", ". */
export function joinWords(parts: string[]): string {
  let made = ''
  for (const raw of parts) {
    const part = raw.trim().replace(/^,+|,+$/g, '').trim()
    if (!part) continue
    made = !made ? part : ENDS_SENTENCE.test(made) ? `${made} ${part}` : `${made}, ${part}`
  }
  return made
}

/** Whether `phrase` is said in `text` as whole words, case and underscores aside. */
export function says(text: string, phrase: string): boolean {
  const plain = (value: string) => ` ${value.toLowerCase().replace(/[_\\]/g, ' ').replace(/[^a-z0-9']+/g, ' ').trim()} `
  const wanted = plain(phrase)
  return wanted.trim() !== '' && plain(text).includes(wanted)
}
