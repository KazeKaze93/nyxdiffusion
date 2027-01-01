/* The sizes of a frame, worked out as the server works them (app/server/src/frame.rs): flips,
 * quarter turns clockwise, straightening by an angle (the largest rectangle of the picture's own
 * shape inside the turned picture), then a crop in shares of that. */

export type Crop = [number, number, number, number]

export interface Frame {
  flip_x: boolean
  flip_y: boolean
  turns: 0 | 1 | 2 | 3
  angle: number
  crop: Crop
  /** The colour (#rrggbb) of what the crop holds past the picture; without it the crop stays inside. */
  fill?: string
}

export const WHOLE: Crop = [0, 0, 1, 1]
export const NEUTRAL: Frame = { flip_x: false, flip_y: false, turns: 0, angle: 0, crop: WHOLE }
/** The smallest side a crop may leave, or the picture's own when it is smaller. */
export const LEAST = 64

export type Size = { width: number; height: number }

export function turnedSize(size: Size, turns: number): Size {
  return turns % 2 === 1 ? { width: size.height, height: size.width } : size
}

export function straightenedSize(size: Size, angle: number): Size {
  if (angle === 0) return size
  const radians = (angle * Math.PI) / 180
  const sin = Math.abs(Math.sin(radians))
  const cos = Math.abs(Math.cos(radians))
  const { width: w, height: h } = size
  const scale = Math.min(w / (w * cos + h * sin), h / (w * sin + h * cos))
  return { width: Math.max(1, Math.floor(w * scale + 1e-9)), height: Math.max(1, Math.floor(h * scale + 1e-9)) }
}

/** The picture a frame crops: turned and straightened. */
export function baseSize(size: Size, frame: Frame): Size {
  return straightenedSize(turnedSize(size, frame.turns), frame.angle)
}

/** The crop in pixels of the straightened picture, as the server rounds it. */
export function cropBox(base: Size, crop: Crop) {
  const side = (start: number, span: number, whole: number) => {
    // Past the picture, with a colour there: as it is, only rounded.
    if (start < 0 || start + span > 1 + 1e-9) return [Math.round(start * whole), Math.max(Math.round(span * whole), 1)]
    const from = Math.min(Math.round(start * whole), whole - 1)
    return [from, Math.min(Math.max(Math.round(span * whole), 1), whole - from)]
  }
  const [left, width] = side(crop[0], crop[2], base.width)
  const [top, height] = side(crop[1], crop[3], base.height)
  return { left, top, width, height }
}

export function framedSize(size: Size, frame: Frame): Size {
  const box = cropBox(baseSize(size, frame), frame.crop)
  return { width: box.width, height: box.height }
}

export function changesNothing(frame: Frame) {
  return !frame.flip_x && !frame.flip_y && frame.turns === 0 && frame.angle === 0 && frame.crop.every((value, index) => value === WHOLE[index])
}

/** The largest crop of `ratio` (width / height) in the middle of the straightened picture. */
export function centred(base: Size, ratio: number): Crop {
  const wide = base.width / base.height > ratio
  const w = wide ? (base.height * ratio) / base.width : 1
  const h = wide ? 1 : base.width / ratio / base.height
  return [(1 - w) / 2, (1 - h) / 2, w, h]
}

/** The least share of each side a crop may keep. */
export function leastShares(base: Size): [number, number] {
  return [Math.min(LEAST, base.width) / base.width, Math.min(LEAST, base.height) / base.height]
}

export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw' | 'move'

/** How far past the picture a crop is pulled by hand where a colour fills it: once its size on each side. */
const PAST = 1
/** From where to where a crop may reach: the picture, or with a colour past it, and always as far as it does now. */
const reach = (start: number, span: number, past: boolean): [number, number] => (past ? [Math.min(-PAST, start), Math.max(1 + PAST, start + span)] : [0, 1])

/** A crop with one handle dragged by (dx, dy) in shares, kept inside (with `past`, within reach) and at least the least
 * size; with a ratio (width / height of the picture's pixels), kept to it from the opposite
 * corner or side. */
export function dragged(start: Crop, handle: Handle, dx: number, dy: number, base: Size, ratio: number | null, past = false): Crop {
  let [x, y, w, h] = start
  const [leastW, leastH] = leastShares(base)
  if (handle === 'move') {
    // Past the picture, but never beside it altogether.
    if (past) return [Math.min(Math.max(x + dx, leastW - w), 1 - leastW), Math.min(Math.max(y + dy, leastH - h), 1 - leastH), w, h]
    return [Math.min(Math.max(x + dx, 0), 1 - w), Math.min(Math.max(y + dy, 0), 1 - h), w, h]
  }
  const [lowX, highX] = reach(x, w, past)
  const [lowY, highY] = reach(y, h, past)
  const right = x + w
  const bottom = y + h
  if (handle.includes('w')) x = Math.min(Math.max(x + dx, lowX), right - leastW)
  if (handle.includes('n')) y = Math.min(Math.max(y + dy, lowY), bottom - leastH)
  w = handle.includes('w') ? right - x : handle.includes('e') ? Math.min(Math.max(w + dx, leastW), highX - x) : w
  h = handle.includes('n') ? bottom - y : handle.includes('s') ? Math.min(Math.max(h + dy, leastH), highY - y) : h
  if (ratio === null) return [x, y, w, h]
  // Shares to pixels: the ratio in shares is ratio * height / width of the base.
  const shareRatio = (ratio * base.height) / base.width
  const sideOnly = handle.length === 1
  let width = w
  let height = h
  if (sideOnly && (handle === 'n' || handle === 's')) width = height * shareRatio
  else if (sideOnly) height = width / shareRatio
  else if (width / height > shareRatio) width = height * shareRatio
  else height = width / shareRatio
  // Kept inside from the fixed corner or side.
  const anchorX = handle.includes('w') ? right : handle.includes('e') ? x : x + w / 2
  const anchorY = handle.includes('n') ? bottom : handle.includes('s') ? y : y + h / 2
  const roomX = handle.includes('w') ? anchorX - lowX : handle.includes('e') ? highX - anchorX : 2 * Math.min(anchorX - lowX, highX - anchorX)
  const roomY = handle.includes('n') ? anchorY - lowY : handle.includes('s') ? highY - anchorY : 2 * Math.min(anchorY - lowY, highY - anchorY)
  const shrink = Math.min(1, roomX / width, roomY / height)
  width *= shrink
  height *= shrink
  const nx = handle.includes('w') ? anchorX - width : handle.includes('e') ? anchorX : anchorX - width / 2
  const ny = handle.includes('n') ? anchorY - height : handle.includes('s') ? anchorY : anchorY - height / 2
  return [nx, ny, width, height]
}

/** The crop kept to a ratio after the picture under it changed (a turn, an angle): the
 * largest of the ratio, centred where the crop was. Free: the crop as it was, kept inside. */
export function refitted(crop: Crop, base: Size, ratio: number | null): Crop {
  if (ratio === null) {
    const w = Math.min(crop[2], 1)
    const h = Math.min(crop[3], 1)
    return [Math.min(Math.max(crop[0], 0), 1 - w), Math.min(Math.max(crop[1], 0), 1 - h), w, h]
  }
  return centred(base, ratio)
}

/** A crop with sides or corner typed in pixels of the straightened picture: kept inside it, no
 * smaller than the least, and to the ratio (width / height) when there is one. */
export function typed(crop: Crop, base: Size, change: Partial<{ left: number; top: number; width: number; height: number }>, ratio: number | null, past = false): Crop {
  const now = { ...cropBox(base, crop), ...change }
  const leastW = Math.min(LEAST, base.width)
  const leastH = Math.min(LEAST, base.height)
  const [mostW, mostH] = past ? [base.width * (1 + 2 * PAST), base.height * (1 + 2 * PAST)] : [base.width, base.height]
  let width = Math.min(Math.max(now.width, leastW), mostW)
  let height = Math.min(Math.max(now.height, leastH), mostH)
  if (ratio !== null) {
    if (change.height !== undefined && change.width === undefined) width = height * ratio
    else height = width / ratio
    // Too large for the picture one way or the other: the largest of the ratio that fits.
    const shrink = Math.min(1, mostW / width, mostH / height)
    width *= shrink
    height *= shrink
  }
  const left = past ? Math.min(Math.max(now.left, leastW - width), base.width - leastW) : Math.min(Math.max(now.left, 0), base.width - width)
  const top = past ? Math.min(Math.max(now.top, leastH - height), base.height - leastH) : Math.min(Math.max(now.top, 0), base.height - height)
  return [left / base.width, top / base.height, width / base.width, height / base.height]
}
