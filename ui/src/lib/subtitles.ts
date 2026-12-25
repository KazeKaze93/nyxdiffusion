import type { EditClip, EditTitle } from '@/types'

/** A line of what is said in a film, in the film's own seconds (POST /audio/words). */
export interface SaidLine {
  from: number
  to: number
  text: string
}

const hundredths = (value: number) => Math.round(value * 100) / 100

/** Where each clip begins on the line: a crossfade lays it over the end of the one before. */
export const clipStarts = (clips: EditClip[]) => {
  let at = 0
  return clips.map((clip, i) => {
    const start = Math.max(0, at - (i ? clip.fade : 0))
    at = start + (clip.to - clip.from) / clip.speed
    return start
  })
}

/** The lines of the films as titles of the edit: only what a clip keeps, moved and sped up as the
 * clip is; a line whose larger part is cut off goes with it. None lies over the next one. */
export function titlesOf(clips: EditClip[], said: Map<string, SaidLine[]>): EditTitle[] {
  const starts = clipStarts(clips)
  const made = clips.flatMap((clip, i) => (said.get(clip.id) ?? []).flatMap((line) => {
    const [from, to] = [Math.max(line.from, clip.from), Math.min(line.to, clip.to)]
    if (to - from < (line.to - line.from) / 2) return []
    const at = (seconds: number) => hundredths(starts[i] + (seconds - clip.from) / clip.speed)
    return [{ text: line.text, from: at(from), to: at(to), place: 'bottom', size: 'small' } satisfies EditTitle]
  })).sort((a, b) => a.from - b.from)
  return made.map((title, i) => (i + 1 < made.length ? { ...title, to: Math.min(title.to, made[i + 1].from) } : title)).filter((title) => title.to - title.from >= 0.1)
}

/** The titles as a .srt file. */
export function srtOf(titles: EditTitle[]): string {
  const clock = (seconds: number) => {
    const all = Math.round(seconds * 1000)
    const two = (value: number) => String(Math.floor(value)).padStart(2, '0')
    return `${two(all / 3600000)}:${two((all / 60000) % 60)}:${two((all / 1000) % 60)},${String(all % 1000).padStart(3, '0')}`
  }
  return [...titles].filter((title) => title.text.trim()).sort((a, b) => a.from - b.from)
    .map((title, i) => `${i + 1}\n${clock(title.from)} --> ${clock(title.to)}\n${title.text.trim()}\n`).join('\n')
}
