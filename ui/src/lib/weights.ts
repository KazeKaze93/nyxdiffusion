/** Whether words have a weight, `(word:1.3)`; "(7:30)" and "(16:9)" are a time and a shape (ideogram.py `bare`).
 * A prompt that is a JSON object goes to the model as it is. */
export function weighed(words: string): boolean {
  if (words.trimStart().startsWith('{"')) return false
  return [...words.matchAll(/\(([^()]*):\s*(-?\d*\.?\d+)\s*\)/g)].some(([, inside, weight]) => weight.includes('.') || !/\d\s*$/.test(inside))
}
