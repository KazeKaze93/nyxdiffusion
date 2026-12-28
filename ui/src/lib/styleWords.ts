/** What a style's tile says under its name, in plain words: no weights, no brackets. */

/** Advice for whoever puts styles together, at the end of a description: not what the style is. */
const ADVICE = /(^|\s)((Combos?|Placeholders?|See also|Aliases?):|(Distinct from|Pairs? with)\b).*$/s

/** A prompt without its syntax: LoRA tags out, weights and brackets off, the words kept. */
export function plainPrompt(prompt: string): string {
  return prompt
    .replace(/<[^>]*>/g, '')
    .replace(/:\s*-?\d+(\.\d+)?\s*(?=[)\]])/g, '')
    .replace(/\\([()[\]])/g, '\u0001$1')
    .replace(/(^|[^\u0001])[()[\]]+/g, '$1')
    .replace(/\u0001/g, '')
    .split(/[,\n]/)
    .map((piece) => piece.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(', ')
}

/** What the pack says the style is, without the advice at its end; '' where it says nothing. */
export const described = (card: { description?: string }) => (card.description ?? '').replace(ADVICE, '').trim()

/** The description where the pack has one, else the prompt, else the negative prompt. */
export function styleWords(card: { description?: string; prompt: string; negative: string }): string {
  return described(card) || plainPrompt(card.prompt) || plainPrompt(card.negative)
}
