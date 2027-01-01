/** Seeds are whole numbers up to 2^64 - 1. JavaScript counts exactly only up to 2^53 - 1: a
 * larger one is kept as its digits, and goes to the server and comes from it digit for digit.
 * No imports: the tests take it alone. */
export type Seed = number | string

export const MOST_SEED = '18446744073709551615'

/** A seed as the page keeps it: a number where one is exact, else its digits; undefined for what
 * is no seed. -1 is a random one. */
export function asSeed(value: unknown): Seed | undefined {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= -1 ? value : undefined
  if (typeof value !== 'string' || !/^\d{1,30}$/.test(value)) return undefined
  const exact = BigInt(value)
  if (exact > BigInt(MOST_SEED)) return undefined
  return exact <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(exact) : exact.toString()
}

/** A seed as typed into a field: one past the largest is the largest, one below `least` that;
 * null for what is no whole number. */
export function typedSeed(text: string, least: -1 | 0): Seed | null {
  const plain = text.trim().replace(/[\s\u00a0]/g, '').replace('−', '-')
  if (!/^[+-]?\d+$/.test(plain)) return null
  if (plain.startsWith('-')) return least
  const digits = plain.replace(/^\+?0*(?=\d)/, '')
  return digits.length > 20 ? MOST_SEED : (asSeed(digits) ?? MOST_SEED)
}

/** Whether it is one certain seed, not a random one. */
export const isSet = (seed: Seed) => Number(seed) >= 0

const READ = /("(?:seed|subseed|pictureSeed)"\s*:\s*)(\d{16,20})(?=\s*[,}\]])/g
const WRITTEN = /("(?:seed|subseed)":)"(\d{16,20})"/g

/** JSON.parse with the large seeds kept digit for digit. A quote inside a text is escaped, so
 * only a key is ever met. */
export const readJson = (text: string): unknown =>
  JSON.parse(text.replace(READ, (whole, key: string, digits: string) => (Number.isSafeInteger(Number(digits)) ? whole : `${key}"${digits}"`)))

/** JSON.stringify with the large seeds written as the numbers they are. */
export const writeJson = (body: unknown) => JSON.stringify(body).replace(WRITTEN, '$1$2')

/** The whole numbers from one to another, by a step or `many` of them, where they are too large
 * to be counted as numbers; null where they are not. */
export function largeRange(from: string, to: string, step: string, most: number, many?: number): string[] | null {
  if (![from, to, step].every((one) => /^\s*\d{1,30}\s*$/.test(one)) || [from, to].every((one) => Number.isSafeInteger(Number(one)))) return null
  const [first, last, by] = [BigInt(from), BigInt(to), BigInt(step)]
  if (many !== undefined) return Array.from({ length: Math.min(most, many) }, (_, at) => String(many > 1 ? first + ((last - first) * BigInt(at)) / BigInt(many - 1) : first))
  const made: string[] = []
  if (by > 0n) for (let at = first; made.length < most && (first <= last ? at <= last : at >= last); at += first <= last ? by : -by) made.push(String(at))
  return made
}

/** A number as people write one: no 0x10, which JavaScript reads too. */
export const plainNumber = (text: string) => (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text) ? Number(text) : NaN)
