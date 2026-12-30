import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/* A description as its author wrote it: Civitai gives HTML. It is read into a document that runs
 * nothing and loads nothing, and only its paragraphs, lists, links and emphasis are drawn. */

const DROPPED = new Set(['script', 'style', 'iframe', 'object', 'embed', 'img', 'video', 'audio', 'svg', 'template', 'noscript', 'form', 'input', 'button'])
const LINE = 'mt-1.5 first:mt-0'

const webAddress = (href: string | null) => {
  try {
    const url = new URL(href ?? '')
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null
  } catch {
    return null
  }
}

function drawn(node: Node, key: number): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent
  if (node.nodeType !== Node.ELEMENT_NODE) return null
  const element = node as Element
  const name = element.tagName.toLowerCase()
  if (DROPPED.has(name)) return null
  if (name === 'br') return <br key={key} />
  if (name === 'hr') return <hr key={key} className="my-2 border-border" />
  const inside = [...element.childNodes].map(drawn)
  const empty = !element.textContent?.trim()
  switch (name) {
    case 'p':
    case 'div':
    case 'blockquote':
    case 'pre':
      return empty ? null : <div key={key} className={LINE}>{inside}</div>
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6':
      return empty ? null : <div key={key} className={cn(LINE, 'font-semibold text-foreground')}>{inside}</div>
    case 'ul':
      return <ul key={key} className={cn(LINE, 'list-disc pl-4')}>{inside}</ul>
    case 'ol':
      return <ol key={key} className={cn(LINE, 'list-decimal pl-5')}>{inside}</ol>
    case 'li':
      return <li key={key}>{inside}</li>
    case 'b':
    case 'strong':
      return <strong key={key} className="font-semibold">{inside}</strong>
    case 'i':
    case 'em':
      return <em key={key}>{inside}</em>
    case 'code':
      return <code key={key}>{inside}</code>
    case 'a': {
      const url = webAddress(element.getAttribute('href'))
      if (!url || empty) return <span key={key}>{inside}</span>
      const words = element.textContent!.trim()
      // An address written out is told by its site: the whole of it is in the tooltip.
      const bare = /^(https?:\/\/|www\.)\S+$/i.test(words)
      return (
        <a key={key} href={url.href} title={url.href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">
          {bare ? url.hostname.replace(/^www\./, '') : inside}
        </a>
      )
    }
    default:
      return <span key={key}>{inside}</span>
  }
}

/** The description, its first lines until `More` is pressed. */
export function Described({ text }: { text: string }) {
  const [more, setMore] = useState(false)
  const [long, setLong] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const parts = useMemo(() => [...new DOMParser().parseFromString(text, 'text/html').body.childNodes].map(drawn), [text])
  useLayoutEffect(() => {
    const element = box.current
    if (element && !more) setLong(element.scrollHeight > element.clientHeight + 1)
  }, [parts, more])
  return (
    <div className="flex flex-col items-start gap-0.5">
      <div ref={box} className={cn('w-full whitespace-pre-line text-xs leading-[1.4] text-foreground/85 [overflow-wrap:anywhere]', !more && 'max-h-[5.6em] overflow-hidden')}>
        {parts}
      </div>
      {long && (
        <button type="button" aria-expanded={more} className="text-xs text-muted-foreground hover:text-foreground hover:underline" onClick={() => setMore(!more)}>
          {more ? t('Show less') : t('More')}
        </button>
      )}
    </div>
  )
}
