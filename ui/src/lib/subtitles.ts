import type { EditClip, EditTitle, FilmEdit } from '@/types'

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
    const on = clip.key ? { on: { clip: clip.key, at: line.from, lasts: line.to - line.from } } : {}
    return [{ text: line.text, from: at(from), to: at(to), place: 'bottom', size: 'small', ...on } satisfies EditTitle]
  })).sort((a, b) => a.from - b.from)
  return made.map((title, i) => (i + 1 < made.length ? { ...title, to: Math.min(title.to, made[i + 1].from) } : title)).filter((title) => title.to - title.from >= 0.1)
}

let named = 0
/** The clips with a name each. */
export const withKeys = (clips: EditClip[]): EditClip[] =>
  clips.every((clip) => clip.key) ? clips : clips.map((clip) => (clip.key ? clip : { ...clip, key: `c${Date.now().toString(36)}${(named++).toString(36)}` }))

/** Other clips on the line: each title stays over the moment of the clip it was put on, a line of speech as long as
 * it is said. What is cut off takes its titles along (`out`) until it is there again. Both lists are as they are
 * joined: crossfades no longer than the clips allow. */
export function withClips(was: FilmEdit, before: EditClip[], clips: EditClip[]): EditTitle[] {
  const [starts, now] = [clipStarts(before), clipStarts(clips)]
  const ends = before.map((clip, i) => starts[i] + (clip.to - clip.from) / clip.speed)
  const titles = was.titles.map((title) => {
    const speech = title.said || title.mended
    let { on } = title
    if (!on) {
      const i = before.findIndex((clip, at) => clip.key && title.from >= starts[at] && title.from < ends[at])
      if (i < 0) return title
      const { key, from, speed } = before[i]
      on = { clip: key!, at: from + (title.from - starts[i]) * speed, lasts: (title.to - title.from) * (speech ? speed : 1) }
    }
    const i = clips.findIndex((clip) => clip.key === on.clip)
    if (i < 0) return { ...title, on, ...(speech ? { out: true } : {}) }
    const { from, to, speed } = clips[i]
    const long = speech ? on.lasts : on.lasts * speed
    const [first, last] = [Math.max(on.at, from), speech ? Math.min(on.at + long, to) : on.at + long]
    if (first >= to || last - first < long / 2) return { ...title, on, out: true }
    return { ...title, on, out: undefined, from: hundredths(now[i] + (first - from) / speed), to: hundredths(now[i] + (last - from) / speed) }
  })
  // Lines of speech do not lie over one another where two clips meet.
  const said = titles.filter((title) => title.said && !title.out).map((title) => title.from).sort((a, b) => a - b)
  return titles.map((title) => {
    const next = title.said && !title.out ? said.find((from) => from > title.from) : undefined
    return next !== undefined && next < title.to ? { ...title, to: next } : title
  })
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
