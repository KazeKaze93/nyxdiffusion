import { t } from '@/lib/i18n'
import type { Job } from '@/types'

/** What one request took of a folder. `next`: the file to go on after, '' when it was the last part; `left`: files after it. */
export interface FolderPart {
  job: Job | null
  sheet: string
  pictures: number
  skipped: string[]
  next: string
  left: number
}

/** After which file a folder goes on that was not taken to its end, by what is done with it and the folder: until the page is loaded anew. */
const rests = new Map<string, string>()

/** What is said of a folder not taken to its end, and why: the same button takes the rest. */
export const stoppedHalfWay = (pictures: number, left: number, why = '') =>
  t('{0} {0|picture was|pictures were} taken, {1} {1|is|are} left. {2} Press again to go on with the rest.', pictures, left, why).replace(/ {2}/, ' ')

/** A whole folder, however many pictures it has: the server takes it in parts, each a batch and a job of its own. `each` is told
 * of every part as it is taken; `wanted` is asked before the next one. Stopped or failed half-way (`error`), the next go for
 * the same `what` and folder begins with the rest: nothing is taken twice. */
export async function wholeFolder(
  what: string,
  folder: string,
  send: (after: string) => Promise<FolderPart>,
  each: (part: FolderPart, done: number, all: number) => void,
  wanted: () => boolean,
) {
  const key = `${what}\n${folder}`
  const taken = { pictures: 0, batches: 0, skipped: [] as string[], left: 0, error: null as unknown }
  let done = 0
  do {
    let part: FolderPart
    try {
      part = await send(rests.get(key) ?? '')
    } catch (error) {
      if (!done) throw error
      return { ...taken, error }
    }
    if (part.next) rests.set(key, part.next)
    else rests.delete(key)
    done += part.pictures + part.skipped.length
    taken.pictures += part.pictures
    taken.batches += part.job ? 1 : 0
    taken.skipped.push(...part.skipped)
    taken.left = part.left
    each(part, done, done + part.left)
  } while (rests.has(key) && wanted())
  return taken
}
