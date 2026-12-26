import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react'

import { useLit } from '@/lib/litChip'
import { placesOf, type Side } from '@/lib/pieces'
import { useStore } from '@/store'

const COPIED = ['font', 'letterSpacing', 'wordSpacing', 'textIndent', 'tabSize', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'] as const

/** The words of the chip pointed at, marked in the field over its text: the same text, unseen, laid on it to
 * the pixel. The marks are brought into view, and the field goes back to where it stood. */
export function LitWords({ side, area }: { side: Side; area: RefObject<HTMLTextAreaElement | null> }) {
  const key = useLit((state) => state.key)
  const request = useStore((state) => (key ? state.request : null))
  const places = useMemo(() => (key && request ? placesOf(request, side, key) : []), [key, request, side])
  if (!places.length || !request) return null
  return <Marks key={key} text={request[side]} places={places} area={area} side={side} />
}

function Marks({ text, places, area, side }: { text: string; places: { from: number; to: number }[]; area: RefObject<HTMLTextAreaElement | null>; side: Side }) {
  const layer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const [field, over] = [area.current, layer.current]
    if (!field || !over) return
    const style = getComputedStyle(field)
    for (const name of COPIED) over.style[name] = style[name]
    const follow = () => {
      over.style.left = `${field.offsetLeft + field.clientLeft}px`
      over.style.top = `${field.offsetTop + field.clientTop}px`
      over.style.width = `${field.clientWidth}px`
      over.style.height = `${field.clientHeight}px`
      over.scrollTop = field.scrollTop
    }
    follow()
    const was = field.scrollTop
    const mark = over.querySelector('mark')
    if (mark) {
      const [top, bottom] = [mark.offsetTop, mark.offsetTop + mark.offsetHeight]
      if (top < was || bottom > was + field.clientHeight) field.scrollTop = Math.max(0, top - (field.clientHeight - (bottom - top)) / 2)
    }
    follow()
    const set = field.scrollTop
    field.addEventListener('scroll', follow)
    const size = new ResizeObserver(follow)
    size.observe(field)
    return () => {
      field.removeEventListener('scroll', follow)
      size.disconnect()
      // Unless it was scrolled by hand meanwhile, or one went on writing there.
      if (field.scrollTop === set && document.activeElement !== field) field.scrollTop = was
    }
    // Once for a chip: the marks follow the text by themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  let at = 0
  return (
    <div ref={layer} aria-hidden data-lit={side} className="pointer-events-none absolute overflow-hidden whitespace-pre-wrap text-transparent [overflow-wrap:break-word]">
      {places.map(({ from, to }) => {
        const before = text.slice(at, from)
        at = to
        return [before, <mark key={from} className="rounded-[3px] bg-chosen/35 text-transparent">{text.slice(from, to)}</mark>]
      })}
      {`${text.slice(at)}\n`}
    </div>
  )
}
