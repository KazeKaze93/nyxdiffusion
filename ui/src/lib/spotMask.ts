import type { Stroke } from '@/types'

type Size = { width: number; height: number }

async function loaded(url: string) {
  const image = new Image()
  image.src = url
  await image.decode()
  return image
}

/** The mask as one black and white picture (a PNG data URL): what a click or a detector found,
 * then the strokes in the order they were drawn, an eraser's taking away; turned inside out when
 * asked. Colour strokes have no part in it. Empty when nothing is left of it. */
export async function spotMask(size: Size, strokes: Stroke[], found: string | null, inverted = false): Promise<string> {
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const pen = canvas.getContext('2d', { willReadFrequently: true })
  if (!pen) throw new Error('No canvas.')
  pen.fillStyle = '#000'
  pen.fillRect(0, 0, size.width, size.height)
  if (found) {
    pen.imageSmoothingEnabled = false
    pen.drawImage(await loaded(found), 0, 0, size.width, size.height)
  }
  pen.lineCap = pen.lineJoin = 'round'
  for (const stroke of strokes) {
    if (stroke.colour) continue
    pen.strokeStyle = pen.fillStyle = stroke.erase ? '#000' : '#fff'
    pen.lineWidth = stroke.width
    pen.beginPath()
    if (stroke.points.length > 1) {
      stroke.points.forEach(([x, y], index) => (index ? pen.lineTo(x, y) : pen.moveTo(x, y)))
      pen.stroke()
    } else {
      pen.arc(stroke.points[0][0], stroke.points[0][1], stroke.width / 2, 0, Math.PI * 2)
      pen.fill()
    }
  }
  // Black or white, nothing between: the edge is the server's to make.
  const picture = pen.getImageData(0, 0, size.width, size.height)
  let any = false
  for (let at = 0; at < picture.data.length; at += 4) {
    const on = picture.data[at] > 127 !== inverted
    any ||= on
    picture.data[at] = picture.data[at + 1] = picture.data[at + 2] = on ? 255 : 0
    picture.data[at + 3] = 255
  }
  if (!any) return ''
  pen.putImageData(picture, 0, 0)
  return canvas.toDataURL('image/png')
}

/** Whether the eraser's stroke goes over a stroke of colour: such a stroke is taken away whole. */
export function touches(eraser: Stroke, stroke: Stroke): boolean {
  const reach = (eraser.width + stroke.width) / 2
  return eraser.points.some(([x, y], index) => {
    const [fromX, fromY] = eraser.points[Math.max(0, index - 1)]
    return stroke.points.some(([toX, toY]) => {
      const [dx, dy] = [x - fromX, y - fromY]
      const along = dx || dy ? Math.min(1, Math.max(0, ((toX - fromX) * dx + (toY - fromY) * dy) / (dx * dx + dy * dy))) : 0
      return Math.hypot(fromX + along * dx - toX, fromY + along * dy - toY) <= reach
    })
  })
}
