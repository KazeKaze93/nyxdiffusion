import { useEffect, useState } from 'react'

import { api } from '@/api'

export interface PictureSize {
  width: number
  height: number
}

/** The size of a picture read from its own file. The last one stands until the next is read, so
 * the canvas does not jump between two pictures of one size. null: none read yet. */
export function usePictureSize(id: string | null | undefined): PictureSize | null {
  const [size, setSize] = useState<PictureSize | null>(null)
  useEffect(() => {
    if (!id) return
    let live = true
    const image = new Image()
    image.onload = () => {
      if (live) setSize((was) => (was?.width === image.naturalWidth && was.height === image.naturalHeight ? was : { width: image.naturalWidth, height: image.naturalHeight }))
    }
    image.src = api.imageUrl(id, 'full')
    return () => {
      live = false
    }
  }, [id])
  return id ? size : null
}
