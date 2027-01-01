import { useEffect, useMemo, useState } from 'react'

import { api } from '@/api'
import { LORA_TAG } from '@/lib/loras'
import { spotMask } from '@/lib/spotMask'
import type { Options, Place, Stroke } from '@/types'

/** What the model is told of a hand or a face when nothing was written for the spot. Not translated: the model reads it. */
export const PLACE_WORDS: Record<Place['what'], string> = {
  hand: 'hand, five fingers, one thumb and four fingers, detailed hand',
  face: 'face, detailed face, detailed eyes',
}

/** What stands in for an empty prompt: the words of the place, then those the picture was made with, which give its
 * look and light (alone, the words of the place came out right half as often). A caption in JSON takes no words before
 * it; the LoRAs go on by their own switch. */
export function standInOf(place: string, made: string) {
  const own = made.replace(LORA_TAG, '').replace(/\s*,(?:\s*,)+/g, ',').replace(/^[\s,]+|[\s,]+$/g, '')
  return place && own.startsWith('{') ? place : [place, own].filter(Boolean).join(', ')
}

/** Tags that speak of the whole picture: how many are in it and how much of a body it shows. In the place of a hand
 * they draw a small person there. */
const OF_THE_WHOLE = /^(?:\d+\+?(?:girl|boy|other)s?|multiple[ _](?:girls|boys|others)|solo(?:[ _]focus)?|(?:cowboy|full|wide|close-up)[ _]shot|very[ _]wide[ _]shot|(?:upper|lower|full)[ _]body|portrait|bust(?:[ _]shot)?|close-?up)$/i

/** The prompt of a picture for the place of a hand, and the tags left out of it. A prompt in sentences or in JSON is
 * left as it is: only what is written in tags can be told apart word by word. */
export function forHand(made: string): { words: string; left: string[] } {
  const parts = made.split(',')
  const bare = (part: string) => part.trim().replace(/^[([{]+/, '').replace(/(?::[\d.]+)?[)\]}]+$/, '').trim()
  if (made.trim().startsWith('{') || parts.some((part) => bare(part).split(/\s+/).length > 6 || /[.!?]\s+\S/.test(part))) return { words: made, left: [] }
  // Alone in its brackets, or without any: a tag that shares brackets with others stays, else they would come apart.
  const whole = (part: string) => (part.match(/[([{]/g)?.length ?? 0) === (part.match(/[)\]}]/g)?.length ?? 0)
  const out = (part: string) => whole(part) && OF_THE_WHOLE.test(bare(part))
  return { words: parts.filter((part) => !out(part)).join(',').trim(), left: parts.filter(out).map(bare) }
}

/** A checkpoint that draws a hand again with the fingers it had: tried on Anima at every strength and wording. */
export const keepsHand = (options: Options | null, model: string) => options?.modelDefaults?.[model || options.model]?.family === 'anima'

/** More of a hand or a face than this, and it is painted over as a thing of its own. */
const MOST_OF_IT = 0.6
/** More than this of a hand and the spare room around it, and there is nothing to add: the corners of a stroke are round. */
const ALL_OF_IT = 0.9
/** So much of the spot lies on the thing it is said to be on. */
const ON_IT = 0.5
/** The longer side the spot is measured at. */
const MEASURED = 256

/** What stands in for an empty prompt where the spot is a hand, and the tags left out of it (none with `all`). */
export function handStandIn(made: string, all: boolean): { words: string; left: string[] } {
  const { words, left } = forHand(made)
  return { words: standInOf(PLACE_WORDS.hand, all ? made : words), left }
}

/** What a spot lies on: a hand or a face. `part`: some of it, or of the spare room around it, is not painted. */
export interface Under {
  what: Place['what']
  part: boolean
  stroke: Place['stroke']
}

const same = (one: Stroke, other: Stroke) => one.width === other.width && JSON.stringify(one.points) === JSON.stringify(other.points)
/** The strokes without the one that painted the whole hand; null where it is not among them.
 * `masked`: something is marked beside the strokes. */
export function onlyPainted(strokes: Stroke[], under: Under | null, masked = false): Stroke[] | null {
  if (under?.what !== 'hand' || !strokes.some((stroke) => same(stroke, under.stroke))) return null
  const left = strokes.filter((stroke) => !same(stroke, under.stroke))
  return masked || left.some((stroke) => !stroke.colour && !stroke.erase) ? left : null
}

/** The rest of a hand is painted over by itself; `false`: only offered, by the same switch. */
const WHOLE_AT_FIRST = true
/** The hands painted whole by themselves already, each with its place of work: one is not done again after the user took it back. */
const MADE_WHOLE = new Set<string>()
/** The strokes with the whole of the hand painted, where only a part of it is;
 * null to leave them. Once for each hand: after Clear it is done anew. */
export function madeWhole(of: string, strokes: Stroke[], under: Under | null, masked = false): Stroke[] | null {
  const none = !masked && !strokes.length
  if (none) for (const one of [...MADE_WHOLE]) if (one.startsWith(`${of}|`)) MADE_WHOLE.delete(one)
  const key = `${of}|${JSON.stringify(under?.stroke.points)}`
  if (!WHOLE_AT_FIRST || under?.what !== 'hand' || !under.part || none || MADE_WHOLE.has(key) || strokes.some((stroke) => stroke.erase)) return null
  MADE_WHOLE.add(key)
  // Under the last one: that may still be being drawn.
  return [...strokes.slice(0, -1), { points: under.stroke.points, width: under.stroke.width }, ...strokes.slice(-1)]
}

const KEPT = new Map<string, Promise<Place[]>>()
function placesOf(id: string, version: string, session?: string) {
  const found = KEPT.get(version)
  if (found) return found
  const asked = api.places({ id, ...(session ? { session } : {}) }).then((made) => made.places)
  // Not found out now: asked again with the next stroke. The spot is mended without it.
  asked.catch(() => KEPT.delete(version))
  KEPT.set(version, asked)
  if (KEPT.size > 12) KEPT.delete(KEPT.keys().next().value!)
  return asked
}

async function under(size: { width: number; height: number }, strokes: Stroke[], mask: string | null, places: Place[]): Promise<Under | null> {
  const scale = Math.min(1, MEASURED / Math.max(size.width, size.height))
  const small = { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) }
  const drawn = strokes.map((stroke) => ({ ...stroke, width: stroke.width * scale, points: stroke.points.map(([x, y]): [number, number] => [x * scale, y * scale]) }))
  const url = await spotMask(small, drawn, mask)
  if (!url) return null
  const image = new Image()
  image.src = url
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = small.width
  canvas.height = small.height
  const pen = canvas.getContext('2d', { willReadFrequently: true })
  if (!pen) return null
  pen.drawImage(image, 0, 0)
  const { data } = pen.getImageData(0, 0, small.width, small.height)
  const counted = (x0: number, y0: number, x1: number, y1: number) => {
    let painted = 0
    for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) painted += data[4 * (y * small.width + x)] > 127 ? 1 : 0
    return painted
  }
  const all = counted(0, 0, small.width, small.height)
  let best: (Under & { on: number }) | null = null
  for (const place of places) {
    const [x0, y0, x1, y1] = place.box.map((side, index) => Math.min(index % 2 ? small.height : small.width, Math.max(0, Math.round(side * scale))))
    const inside = counted(x0, y0, x1, y1)
    const share = inside / Math.max(1, (x1 - x0) * (y1 - y0))
    const [xs, ys, half] = [place.stroke.points.map(([x]) => x), place.stroke.points.map(([, y]) => y), place.stroke.width / 2]
    const [left, top, right, bottom] = [Math.min(...xs) - half, Math.min(...ys) - half, Math.max(...xs) + half, Math.max(...ys) + half].map((side, index) => Math.min(index % 2 ? small.height : small.width, Math.max(0, Math.round(side * scale))))
    const roomy = counted(left, top, right, bottom)
    // A thing painted over is what the spot lies on, though more than half of the spot may be the room around it. The
    // stroke over a whole hand leaves gaps in a small or a narrow one: it does not have to be covered to the last bit.
    const on = (share >= MOST_OF_IT ? roomy : inside) / all
    // An eye or a mouth is a thing of its own: only a face painted over is one.
    if (on < ON_IT || (place.what === 'face' && share < MOST_OF_IT) || (best && best.on >= on)) continue
    best = { what: place.what, part: roomy / Math.max(1, (right - left) * (bottom - top)) < ALL_OF_IT, stroke: place.stroke, on }
  }
  return best && { what: best.what, part: best.part, stroke: best.stroke }
}

/** What the painted spot lies on, or null. The hands and faces are looked for once a version, after the first stroke.
 * `onAsked` is given the answer still to come, for what is not to begin before it; null where nothing is looked for. */
export function useUnder(picture: { id: string; version: string; session?: string } | null, size: { width: number; height: number } | null, strokes: Stroke[], mask: string | null, wanted: boolean, onAsked?: (coming: Promise<Under | null> | null) => void): Under | null {
  const [found, setFound] = useState<Under | null>(null)
  const marks = useMemo(() => strokes.filter((stroke) => !stroke.colour), [strokes])
  const [id, version, session] = [picture?.id ?? '', picture?.version ?? '', picture?.session]
  const [width, height] = [size?.width ?? 0, size?.height ?? 0]
  const asks = wanted && !!id && !!width && (marks.some((stroke) => !stroke.erase) || !!mask)
  useEffect(() => {
    if (!asks) {
      onAsked?.(null)
      return setFound(null)
    }
    let gone = false
    let tell: (made: Under | null) => void = () => {}
    onAsked?.(new Promise((done) => (tell = done)))
    const say = (made: Under | null) => {
      tell(made)
      if (!gone) setFound(made)
    }
    // A moment after the last point of the stroke, not at each of them.
    const timer = window.setTimeout(() => {
      placesOf(id, version, session)
        .then((places) => (places.length ? under({ width, height }, marks, mask, places) : null))
        .then(say)
        .catch(() => say(null))
    }, 250)
    return () => {
      gone = true
      tell(null)
      window.clearTimeout(timer)
    }
  }, [asks, id, version, session, width, height, marks, mask, onAsked])
  return found
}
