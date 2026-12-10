import { useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Tag } from 'lucide-react'

import { cn } from '@/lib/utils'
import { tagsRead, useStore } from '@/store'
import { t } from '@/lib/i18n'

/** A words field that takes a picture's tags when a picture is dropped on it. While a file is
 * dragged over the page the field is outlined over the page's own drop sign (so it lies in a
 * layer of its own, over everything); with no tagger, a line under the field says why a drop
 * there adds a sheet instead. The negatives are not wrapped in this. */
export function TagDrop({ children }: { children: ReactNode }) {
  const dragging = useStore((state) => state.dragging)
  const tagger = useStore((state) => !!state.options?.tagger)
  const box = useRef<HTMLDivElement>(null)
  const [rect, setRect] = useState<DOMRect | null>(null)
  const [hot, setHot] = useState(false)
  const [reading, setReading] = useState<'' | 'first' | 'again'>('')
  const shown = (dragging && tagger) || reading !== ''

  useLayoutEffect(() => {
    if (shown) setRect(box.current?.getBoundingClientRect() ?? null)
    else setHot(false)
  }, [shown])

  const onOver = (event: DragEvent) => {
    event.preventDefault()
    event.stopPropagation()
    setHot(true)
  }
  const onDrop = (event: DragEvent) => {
    // The page's own drop (a sheet of one) does not take it: App checks defaultPrevented.
    event.preventDefault()
    event.stopPropagation()
    setHot(false)
    useStore.setState({ dragging: false })
    const files = Array.from(event.dataTransfer.files)
    const file = files.find((entry) => entry.type.startsWith('image/')) ?? files[0]
    if (!file) return
    setReading(tagsRead ? 'again' : 'first')
    void useStore
      .getState()
      .putTags(file)
      .finally(() => setReading(''))
  }

  // In view: a field with no size (a closed panel) has no target.
  const inView = !!rect && rect.width > 0 && rect.height > 0
  const place = inView ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : undefined
  return (
    <div ref={box} className="flex flex-col gap-1">
      {children}
      {dragging && !tagger && (
        <p className="text-[11px] leading-snug text-muted-foreground">
          {t('No tagger on disk: a picture dropped here is read, as anywhere on the page. Put a WD tagger’s folder (model.onnx and selected_tags.csv) into a Taggers folder beside the models to read its tags.')}</p>
      )}
      {shown &&
        inView &&
        createPortal(
          reading ? (
            <div
              className="fixed z-[60] flex items-center justify-center rounded-md bg-[hsl(var(--canvas)/0.6)] px-2 text-center text-xs text-foreground"
              style={place}
            >
              {t('Reading its tags…')}{reading === 'first' && t(' the first time takes a few seconds')}
            </div>
          ) : (
            <div
              data-tag-target
              onDragEnter={onOver}
              onDragOver={onOver}
              onDragLeave={() => setHot(false)}
              onDrop={onDrop}
              className={cn(
                'fixed z-[60] flex items-center justify-center gap-1.5 rounded-md px-2 text-center text-xs text-foreground',
                hot ? 'border-2 border-solid border-foreground bg-[hsl(var(--secondary)/0.9)]' : 'border-2 border-dashed border-[hsl(var(--foreground)/0.7)] bg-[hsl(var(--card)/0.85)]',
              )}
              style={place}
            >
              <Tag className="pointer-events-none size-4 shrink-0" aria-hidden />
              <span className="pointer-events-none">{t('Take its tags into the words')}</span>
            </div>
          ),
          document.body,
        )}
    </div>
  )
}
