import { useLayoutEffect, useRef, useState, type Ref } from 'react'

import { SizeChip } from '@/components/ui/size-chip'
import { crisp, fitScale } from '@/lib/fit'

/** A picture fitted to all the room it is given: a small one made larger up to four times, sharp
 * from twice up; its own size and the scale in a chip at the corner. */
export function FittedPicture({ src, alt = '', imgRef, testId, label }: { src: string; alt?: string; imgRef?: Ref<HTMLImageElement>; testId?: string; label?: string }) {
  const room = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState({ width: 0, height: 0 })
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = room.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setBox({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const scale = fitScale(box.width, box.height, size.width, size.height)
  return (
    <div ref={room} className="relative flex h-full w-full items-center justify-center">
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        aria-label={label}
        data-testid={testId}
        draggable={false}
        onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        className={scale ? 'max-w-none' : 'max-h-full max-w-full object-contain'}
        style={scale ? { width: size.width * scale, height: size.height * scale, imageRendering: crisp(scale) } : undefined}
      />
      <SizeChip width={size.width} height={size.height} scale={scale} className="absolute bottom-0 right-0" />
    </div>
  )
}
