/** How a picture is fitted to the room a station gives it: whole, and a small one made larger,
 * up to FIT_UP times its size, never more. */
export const FIT_UP = 4

/** The scale that fits `width` × `height` into the room; 0 while either is not known. */
export function fitScale(roomWidth: number, roomHeight: number, width: number, height: number, up = FIT_UP) {
  if (!(width > 0 && height > 0 && roomWidth > 0 && roomHeight > 0)) return 0
  return Math.min(roomWidth / width, roomHeight / height, up)
}

/** From twice its size up each pixel is drawn as a square, as editors do: pixel art stays sharp. */
export const crisp = (scale: number): 'pixelated' | 'auto' => (scale >= 2 ? 'pixelated' : 'auto')
