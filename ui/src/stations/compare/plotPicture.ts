import { api } from '@/api'
import { headingOf, axisNamed } from '@/lib/axes'
import type { Matrix, Sheet } from '@/types'

/** The longest side the saved picture may have: the tiles are made smaller to keep to it. */
const MOST_SIDE = 16000
const MOST_PIXELS = 120e6

const load = (id: string) =>
  new Promise<HTMLImageElement>((done, fail) => {
    const image = new Image()
    image.onload = () => done(image)
    image.onerror = () => fail(new Error(id))
    image.src = api.imageUrl(id, 'full')
  })

/** A plot as one PNG with its headings, as A1111 saves its grids; the values of Z go under one another. */
export async function plotPicture(sheet: Sheet, matrix: Matrix): Promise<Blob> {
  const first = sheet.pictures[0]
  const across = matrix.xs.length
  const rows = matrix.ys.length ? matrix.ys : ['']
  const deep = matrix.zs?.length ? matrix.zs : ['']
  const size = (scale: number) => {
    const width = Math.round(first.width * scale)
    const height = Math.round(first.height * scale)
    const font = Math.max(12, Math.round(Math.min(width, height) / 18))
    const gap = Math.round(font / 2)
    const aside = matrix.ys.length ? Math.round(width / 3) : 0
    const above = font * 3
    const title = matrix.zs?.length ? font * 2.5 : 0
    const block = title + above + rows.length * (height + gap)
    return { width, height, font, gap, aside, above, title, block, W: aside + across * (width + gap) + gap, H: Math.ceil(deep.length * block + gap) }
  }
  let scale = 1
  for (let s = size(scale); s.W > MOST_SIDE || s.H > MOST_SIDE || s.W * s.H > MOST_PIXELS; s = size(scale)) scale *= 0.85
  const { width, height, font, gap, aside, above, title, block, W, H } = size(scale)
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const pen = canvas.getContext('2d')
  if (!pen) throw new Error('No canvas')
  pen.fillStyle = 'white'
  pen.fillRect(0, 0, W, H)
  pen.fillStyle = 'black'
  pen.textAlign = 'center'
  pen.textBaseline = 'middle'
  const write = (text: string, x: number, y: number, room: number, most: number) => {
    pen.font = `600 ${font}px "Segoe UI", system-ui, sans-serif`
    const lines: string[] = []
    let line = ''
    for (const word of text.split(' ')) {
      const longer = line ? `${line} ${word}` : word
      if (line && pen.measureText(longer).width > room) {
        lines.push(line)
        line = word
      } else line = longer
    }
    lines.push(line)
    const shown = lines.slice(0, most)
    shown.forEach((one, index) => pen.fillText(one, x, y + (index - (shown.length - 1) / 2) * font * 1.2, room))
  }
  deep.forEach((z, depth) => {
    const top = depth * block
    if (z) write(`${axisNamed(matrix.zname ?? '')}: ${headingOf('', z)}`, W / 2, top + title / 2, W - 2 * gap, 1)
    matrix.xs.forEach((x, at) => write(headingOf(matrix.xname, x), aside + gap + at * (width + gap) + width / 2, top + title + above / 2, width, 2))
    rows.forEach((y, at) => y && write(headingOf(matrix.yname, y), aside / 2, top + title + above + at * (height + gap) + height / 2, aside - gap, 6))
  })
  for (const picture of sheet.pictures) {
    const place = picture.params.matrix
    if (!place) continue
    pen.drawImage(await load(picture.id), aside + gap + place.x * (width + gap), (place.z ?? 0) * block + title + above + place.y * (height + gap), width, height)
  }
  return new Promise((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error('PNG'))), 'image/png'))
}
