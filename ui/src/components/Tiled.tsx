import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { cn } from '@/lib/utils'

/** How many times across and down. */
export const TILES = 3

/** A picture laid three times across and down, to see whether its edges meet.
 *
 * Nine pictures laid side by side by the browser would show hairlines of their own wherever a tile does
 * not end on a whole pixel of the screen. So one canvas draws them, each at whole pixels of the screen and
 * all nine from the very same scaled copy: a line seen between them is in the picture.
 *
 * `tile`: the size of one on the page before the lens. */
export function Tiled({
  url,
  id,
  tile,
  lens,
  onSize,
  className,
}: {
  url: string
  id: string
  tile: { width: number; height: number } | null
  lens: { zoom: number; x: number; y: number }
  onSize?: (width: number, height: number) => void
  className?: string
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const scaled = useRef<{ url: string; copy: HTMLCanvasElement } | null>(null)
  const [image, setImage] = useState<{ url: string; element: HTMLImageElement } | null>(null)
  const [room, setRoom] = useState({ width: 0, height: 0 })

  useEffect(() => {
    let live = true
    const element = new Image()
    element.onload = () => {
      if (!live) return
      onSize?.(element.naturalWidth, element.naturalHeight)
      setImage({ url, element })
    }
    element.src = url
    return () => {
      live = false
    }
    // Once for a picture; who is told of its size does not load it anew.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])

  useLayoutEffect(() => {
    const element = canvas.current
    if (!element) return
    const measure = () => setRoom({ width: element.clientWidth, height: element.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    const element = canvas.current
    const context = element?.getContext('2d')
    // Until the next picture is there, the one before it stays.
    if (!element || !context || !tile || !room.width || image?.url !== url) return
    const dense = window.devicePixelRatio || 1
    const width = Math.round(room.width * dense)
    const height = Math.round(room.height * dense)
    if (element.width !== width) element.width = width
    if (element.height !== height) element.height = height
    const wide = Math.max(1, Math.round(tile.width * lens.zoom * dense))
    const high = Math.max(1, Math.round(tile.height * lens.zoom * dense))
    let source: HTMLImageElement | HTMLCanvasElement = image.element
    if (wide < image.element.naturalWidth) {
      let kept = scaled.current
      if (kept?.url !== url || kept.copy.width !== wide || kept.copy.height !== high) {
        const copy = document.createElement('canvas')
        copy.width = wide
        copy.height = high
        const small = copy.getContext('2d')
        if (small) {
          small.imageSmoothingQuality = 'high'
          small.drawImage(image.element, 0, 0, wide, high)
        }
        kept = scaled.current = { url, copy }
      }
      source = kept.copy
    } else scaled.current = null
    const left = Math.round(width / 2 + lens.x * dense - (wide * TILES) / 2)
    const top = Math.round(height / 2 + lens.y * dense - (high * TILES) / 2)
    context.clearRect(0, 0, width, height)
    context.imageSmoothingQuality = 'high'
    for (let row = 0; row < TILES; row += 1)
      for (let column = 0; column < TILES; column += 1) {
        const x = left + column * wide
        const y = top + row * high
        if (x < width && y < height && x + wide > 0 && y + high > 0) context.drawImage(source, x, y, wide, high)
      }
    element.dataset.drawn = `${left},${top},${wide},${high}`
  }, [url, image, room, tile?.width, tile?.height, lens.zoom, lens.x, lens.y])

  return <canvas ref={canvas} data-tiled={id} className={cn('absolute inset-0 size-full', className)} />
}

/** Whether a point of the page lies on the tiles, and not beside them. */
export function onTiles(canvas: HTMLCanvasElement, clientX: number, clientY: number) {
  const [left, top, wide, high] = (canvas.dataset.drawn ?? '').split(',').map(Number)
  if (!wide) return false
  const box = canvas.getBoundingClientRect()
  const x = ((clientX - box.left) * canvas.width) / box.width
  const y = ((clientY - box.top) * canvas.height) / box.height
  return x >= left && y >= top && x < left + wide * TILES && y < top + high * TILES
}
