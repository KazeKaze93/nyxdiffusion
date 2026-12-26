import { useEffect, useRef, useState, type FocusEvent, type MouseEvent, type ReactNode } from 'react'
import { Popover } from 'radix-ui'

import { api } from '@/api'
import { categoryColor } from '@/lib/category'
import { packName } from '@/lib/packName'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Card, CardPictureKind, CardRef } from '@/types'
import { storedLanguage, t } from '@/lib/i18n'

/** What a mark or a hover picture needs of a card: where its picture is from and its version. */
export type Pictured = CardRef & {
  picture?: CardPictureKind
  pv?: number
  pictureAt?: string
  pictureModel?: string
  pictureSeed?: number
  pictureFrom?: string
}

const REST_MS = 500

/** The side of what was rested on that the picture shows on. */
type Side = 'right' | 'bottom' | 'left' | 'top'

/** A day as `8 Dec`. */
const day = (iso?: string) => {
  const date = iso ? new Date(iso) : null
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString(storedLanguage() === 'en' ? 'en-GB' : storedLanguage(), { day: 'numeric', month: 'short' }) : ''
}

export const shortModel = (name: string) =>
  name
    .replace(/\s*\[[0-9a-f]+\]$/, '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.replace(/\.(safetensors|ckpt)$/, '') ?? ''

/** Where the picture a card shows is from, in words. `full` adds how a made one was made. */
export function pictureFrom(card: Pictured | Card, full = false) {
  if (card.pictureFrom && card.picture) return t('the preview of the same style in {0}', packName(card.pictureFrom))
  const when = day(card.pictureAt)
  if (card.picture === 'stylegrid') return t('Style Grid’s picture')
  if (card.picture === 'chosen') return when ? t('chosen from a picture of {0}', when) : t('chosen for it')
  if (card.picture === 'made') {
    const how = full
      ? [card.pictureModel && shortModel(card.pictureModel), card.pictureSeed !== undefined && t('seed {0}', card.pictureSeed), t('the main prompt of then')]
          .filter(Boolean)
          .join(', ')
      : ''
    return t('made for it{0}{1}', when ? `, ${when}` : '', how ? `, ${how}` : '')
  }
  return t('no picture')
}

/** The picture of the card rested on, beside what was rested on, with where it is from under it. */
export function HoverPicture({ card, anchor, side = 'right' }: { card: Pictured | null; anchor: DOMRect | null; side?: Side }) {
  const open = !!card?.picture && !!anchor
  return (
    <Popover.Root open={open}>
      {anchor && <Popover.Anchor virtualRef={{ current: { getBoundingClientRect: () => anchor } }} />}
      <Popover.Portal>
        <Popover.Content
          side={side}
          align="start"
          sideOffset={8}
          collisionPadding={8}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className="pointer-events-none z-50 flex w-[194px] flex-col gap-1.5 rounded-lg border bg-card p-1.5 shadow-lg outline-none"
        >
          {card?.picture && (
            <>
              <img src={api.cardPictureUrl(card, card.pv)} alt="" decoding="async" className="h-[240px] w-[180px] rounded-[5px] object-cover" />
              {(card.picture !== 'stylegrid' || card.pictureFrom) && <span className="px-0.5 text-2xs leading-snug text-muted-foreground">{pictureFrom(card)}</span>}
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** Rest the pointer (or the keyboard focus) on an element for half a second: the picture shows. */
function useRest(card: Pictured | null, side: Side = 'right') {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const timer = useRef<number | null>(null)
  const stop = () => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
    setAnchor(null)
  }
  useEffect(() => stop, [])
  const start = (element: Element) => {
    if (!card?.picture) return
    stop()
    timer.current = window.setTimeout(() => setAnchor(element.getBoundingClientRect()), REST_MS)
  }
  const events = {
    onMouseEnter: (event: MouseEvent) => start(event.currentTarget),
    onMouseLeave: stop,
    onFocus: (event: FocusEvent) => start(event.currentTarget),
    onBlur: stop,
  }
  return { events, hover: <HoverPicture card={anchor ? card : null} anchor={anchor} side={side} /> }
}

/** A card's mark outside the grid: its picture in a 20 px circle, or a 10 px dot in the colour
 * of its category when it has none. Resting on a picture shows it larger. */
export function CardMark({
  card,
  category,
  focusable = false,
  side = 'right',
  className,
}: {
  card: Pictured
  category: string
  focusable?: boolean
  /** Where the larger picture shows: away from the words beside the mark. */
  side?: Side
  className?: string
}) {
  const { events, hover } = useRest(card, side)
  return (
    <>
      <span
        aria-hidden={!focusable}
        tabIndex={focusable && card.picture ? 0 : undefined}
        {...(card.picture ? events : {})}
        className={cn('inline-flex size-5 shrink-0 items-center justify-center rounded-full outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', className)}
      >
        {card.picture ? (
          <img src={api.cardPictureUrl(card, card.pv)} alt="" loading="lazy" decoding="async" className="size-5 rounded-full object-cover" />
        ) : (
          <span className="size-2.5 rounded-full" style={{ background: categoryColor(category) }} />
        )}
      </span>
      {hover}
    </>
  )
}

/** A card's name in a list to read (Recipes, Statistics): with a dotted underline when it has a
 * picture, which shows on resting on it. */
export function CardName({ card, children }: { card: Pictured | undefined; children: ReactNode }) {
  const { events, hover } = useRest(card ?? null)
  if (!card?.picture) return <>{children}</>
  return (
    <>
      <span tabIndex={0} {...events} className="cursor-default underline decoration-dotted underline-offset-[3px] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
        {children}
      </span>
      {hover}
    </>
  )
}

/** The pictures of a list of cards, asked for once per list and kept in the store by card:
 * a change made on this page (make, choose, remove, hide) asks again, so every mark of the
 * card changes at once. Returns the lookup. */
export function useCardMarks(cards: CardRef[]) {
  const stamp = useStore((state) => state.cardPictureStamp)
  const marks = useStore((state) => state.cardMarks)
  const key = cards.map((card) => `${card.source}\n${card.name}`).join('\t')
  const seen = useRef(stamp)
  useEffect(() => {
    const again = seen.current !== stamp
    seen.current = stamp
    if (cards.length) void useStore.getState().markCards(cards, again)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, stamp])
  return (card: CardRef) => marks[`${card.source}\n${card.name}`]
}
