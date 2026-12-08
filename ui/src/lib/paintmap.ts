import { MOST_PARTS, paintedShares } from '@/lib/regions'
import type { Regions } from '@/types'

/* A painted map of regions (handoff 17 §2.1, §3.3): one byte per pixel, each its part's number
 * (1 to 4), 0 for ground no part covers. The page keeps it at a quarter of the request's size
 * and sends it as a grayscale PNG in base64, the mode the server reads (regions.read_map). The
 * browser's canvas writes colour PNGs only, so the PNG is written and read here. */

export interface PaintMap {
  width: number
  height: number
  data: Uint8Array
}

/** The map's size for a request of this size: a quarter of it. */
export const mapSize = (width: number, height: number) => ({ width: Math.max(1, Math.floor(width / 4)), height: Math.max(1, Math.floor(height / 4)) })

export const emptyMap = (width: number, height: number): PaintMap => ({ width, height, data: new Uint8Array(width * height) })

const CRC = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

async function through(bytes: Uint8Array, stream: CompressionStream | DecompressionStream) {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream)
  return new Uint8Array(await new Response(out).arrayBuffer())
}

const toBase64 = (bytes: Uint8Array) => {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0))

/** The map as the server takes it: a grayscale PNG, base64 with no data-URL prefix. */
export async function encodeMap(map: PaintMap): Promise<string> {
  const { width, height, data } = map
  const rows = new Uint8Array((width + 1) * height)
  for (let y = 0; y < height; y++) rows.set(data.subarray(y * width, (y + 1) * width), y * (width + 1) + 1) // filter 0 each row
  const packed = await through(rows, new CompressionStream('deflate'))
  const chunk = (type: string, body: Uint8Array) => {
    const out = new Uint8Array(12 + body.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, body.length)
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
    out.set(body, 8)
    view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)))
    return out
  }
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header[8] = 8 // bits
  header[9] = 0 // grayscale
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', packed), chunk('IEND', new Uint8Array())]
  const total = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    total.set(part, at)
    at += part.length
  }
  return toBase64(total)
}

/** A map from its PNG: grayscale or palette at 8 bits, as the server writes and reads them. Null for anything else. */
export async function decodeMap(text: string): Promise<PaintMap | null> {
  try {
    const bytes = fromBase64(text)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let at = 8
    let width = 0
    let height = 0
    let kind = -1
    const idat: Uint8Array[] = []
    while (at + 8 <= bytes.length) {
      const length = view.getUint32(at)
      const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8))
      const body = bytes.subarray(at + 8, at + 8 + length)
      if (type === 'IHDR') {
        width = view.getUint32(at + 8)
        height = view.getUint32(at + 12)
        if (body[8] !== 8 || body[12] !== 0) return null // 8 bits, not interlaced
        kind = body[9]
      } else if (type === 'IDAT') idat.push(body)
      else if (type === 'IEND') break
      at += 12 + length
    }
    if ((kind !== 0 && kind !== 3) || !width || !height) return null
    const joined = new Uint8Array(idat.reduce((sum, part) => sum + part.length, 0))
    let place = 0
    for (const part of idat) {
      joined.set(part, place)
      place += part.length
    }
    const raw = await through(joined, new DecompressionStream('deflate'))
    const data = new Uint8Array(width * height)
    let previous = new Uint8Array(width)
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (width + 1)]
      const row = raw.subarray(y * (width + 1) + 1, (y + 1) * (width + 1))
      const out = new Uint8Array(width)
      for (let x = 0; x < width; x++) {
        const left = x ? out[x - 1] : 0
        const up = previous[x]
        const corner = x ? previous[x - 1] : 0
        let add = 0
        if (filter === 1) add = left
        else if (filter === 2) add = up
        else if (filter === 3) add = (left + up) >> 1
        else if (filter === 4) {
          const guess = left + up - corner
          const a = Math.abs(guess - left)
          const b = Math.abs(guess - up)
          const c = Math.abs(guess - corner)
          add = a <= b && a <= c ? left : b <= c ? up : corner
        }
        out[x] = (row[x] + add) & 0xff
      }
      data.set(out, y * width)
      previous = out
    }
    return { width, height, data }
  } catch {
    return null
  }
}

/** The map at another size, nearest neighbour. */
export function resizeMap(map: PaintMap, width: number, height: number): PaintMap {
  if (map.width === width && map.height === height) return map
  const out = emptyMap(width, height)
  for (let y = 0; y < height; y++) {
    const from = Math.min(map.height - 1, Math.floor(((y + 0.5) * map.height) / height)) * map.width
    for (let x = 0; x < width; x++) out.data[y * width + x] = map.data[from + Math.min(map.width - 1, Math.floor(((x + 0.5) * map.width) / width))]
  }
  return out
}

/** Where each part lies as cut lines: [from, to) shares of the frame along one side. */
function spans(shares: number[]) {
  const total = shares.reduce((sum, value) => sum + Math.max(0, value), 0) || 1
  let from = 0
  return shares.map((share) => {
    const start = from
    from += Math.max(0, share) / total
    return [start, from] as const
  })
}

/** Which part a point of the frame (shares 0..1) is in, for bands and a grid; -1 for none. */
export function partAt(regions: Regions, x: number, y: number): number {
  if (regions.layout === 'grid') {
    const [left, top] = gridFractions(regions)
    return (y < top ? 0 : 2) + (x < left ? 0 : 1)
  }
  const along = regions.across ? x : y
  const found = spans(regions.ratios).findIndex(([from, to]) => along >= from && along < to)
  return found < 0 ? regions.prompts.length - 1 : found
}

/** A grid's [left column, top row] shares, 0.1 to 0.9. */
export function gridFractions(regions: Regions): [number, number] {
  const [left = 0.5, top = 0.5] = regions.ratios
  return [left, top]
}

/** The map bands or a grid make: where a painting starts when the kind becomes Paint. */
export function mapFromSplit(regions: Regions, width: number, height: number): PaintMap {
  const map = emptyMap(width, height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) map.data[y * width + x] = partAt(regions, (x + 0.5) / width, (y + 0.5) / height) + 1
  return map
}

/** How many pixels each part has, parts 1..count. */
export function partCounts(map: PaintMap, count: number): number[] {
  const counts = Array(count).fill(0)
  for (const value of map.data) if (value >= 1 && value <= count) counts[value - 1] += 1
  return counts
}

/** The least share of the map a part must have painted (regions.LEAST_PAINTED). */
export const LEAST_PAINTED = 0.005

/** Each pixel of a map that lies on the edge of its part, by part: [index, x, y]. */
export function edges(map: PaintMap): [number, number, number][] {
  const { width, height, data } = map
  const found: [number, number, number][] = []
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const value = data[y * width + x]
      if (!value) continue
      const at = (dx: number, dy: number) => {
        const nx = x + dx
        const ny = y + dy
        return nx < 0 || ny < 0 || nx >= width || ny >= height ? -1 : data[ny * width + nx]
      }
      if (at(-1, 0) !== value || at(1, 0) !== value || at(0, -1) !== value || at(0, 1) !== value) found.push([value - 1, x, y])
    }
  return found
}

/** Each part's share of the map (parts 1 to 4), kept by the map's text for the checks before a
 * sheet (regions.unpaintedPart). */
export function rememberShares(text: string, map: PaintMap) {
  const total = map.width * map.height || 1
  paintedShares.set(text, partCounts(map, 4).map((count) => count / total))
}

/** A map read from its text, its shares remembered; null when it cannot be read. */
export async function readMap(text: string): Promise<PaintMap | null> {
  const map = await decodeMap(text)
  if (map) rememberShares(text, map)
  return map
}

/** A part's colour as red, green and blue, for drawing on a canvas. */
function regionRgb(index: number): [number, number, number] {
  const value = getComputedStyle(document.body).getPropertyValue(`--region-${(index % MOST_PARTS) + 1}`).trim()
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return [128, 128, 128]
  context.fillStyle = `hsl(${value.replace(/ /g, ', ')})`
  const hex = String(context.fillStyle)
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex)
  return match ? [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16)] : [128, 128, 128]
}

/** A painted map drawn on a canvas at its own size: each part in its colour at `fill`, its edge at `edge`. */
export function drawMap(canvas: HTMLCanvasElement, map: PaintMap, fill: number, edge: number) {
  canvas.width = map.width
  canvas.height = map.height
  const context = canvas.getContext('2d')
  if (!context) return
  const image = context.createImageData(map.width, map.height)
  const colors = Array.from({ length: MOST_PARTS }, (_, index) => regionRgb(index))
  map.data.forEach((value, at) => {
    if (!value) return
    const [r, g, b] = colors[(value - 1) % MOST_PARTS]
    image.data.set([r, g, b, Math.round(fill * 255)], at * 4)
  })
  if (edge > fill)
    for (const [index, x, y] of edges(map)) {
      const [r, g, b] = colors[index % MOST_PARTS]
      image.data.set([r, g, b, Math.round(edge * 255)], (y * map.width + x) * 4)
    }
  context.putImageData(image, 0, 0)
}

