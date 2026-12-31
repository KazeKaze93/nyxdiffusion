import { useEffect, useMemo, useState } from 'react'

import { api } from '@/api'
import { spotMask } from '@/lib/spotMask'
import type { Place, Stroke } from '@/types'

/** What the model is told of a hand or a face when nothing was written for the spot. Not translated: the model reads it. */
export const PLACE_WORDS: Record<Place['what'], string> = {
  hand: 'hand, five fingers, one thumb and four fingers, detailed hand',
  face: 'face, detailed face, detailed eyes',
}

/** What stands in for an empty prompt: the words of the place, then those the picture was made with, which give its
 * look and light (alone, the words of the place came out right half as often). A caption in JSON takes no words before
 * it; the LoRAs go on by their own switch. */
export function standInOf(place: string, made: string) {
  const own = made.replace(/<lora:[^>]*>/gi, '').replace(/\s*,(?:\s*,)+/g, ',').replace(/^[\s,]+|[\s,]+$/g, '')
  return place && own.startsWith('{') ? place : [place, own].filter(Boolean).join(', ')
}

/** Less of a hand than this, and the rest of it is offered too. */
const MOST_OF_IT = 0.6
/** So much of the spot lies on the thing it is said to be on. */
const ON_IT = 0.5
/** The longer side the spot is measured at. */
const MEASURED = 256

/** What a spot lies on: a hand or a face, and how much of it is painted. */
export interface Under {
  what: Place['what']
  part: boolean
  stroke: Place['stroke']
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
    const [on, share] = [inside / all, inside / Math.max(1, (x1 - x0) * (y1 - y0))]
    // An eye or a mouth is a thing of its own: only a face painted over is one.
    if (on < ON_IT || (place.what === 'face' && share < MOST_OF_IT) || (best && best.on >= on)) continue
    best = { what: place.what, part: share < MOST_OF_IT, stroke: place.stroke, on }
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
