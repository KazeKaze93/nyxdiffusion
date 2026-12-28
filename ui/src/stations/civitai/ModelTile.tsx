import { memo, useState, type ReactNode } from 'react'
import { EyeOff, ImageOff, Star } from 'lucide-react'

import { FOCUS } from '@/components/ui/button'
import { TILE_WIDTH, outside, sized } from '@/lib/civitai'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

import { useHoverClip } from './HoverClip'

/* The tile of a model at every tab of the Catalog: its picture, its name, two or three lines of what
 * matters there, and, for the updates, its buttons. */

/** The columns of a grid of these tiles. */
export const TILE_GRID = 'grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-3'
export const WIDE_GRID = 'grid grid-cols-[repeat(auto-fill,minmax(236px,1fr))] gap-3'

export const BADGE = 'max-w-full truncate rounded bg-[hsl(var(--canvas)/0.85)] px-1.5 py-0.5 text-2xs font-semibold text-foreground shadow-[inset_0_0_0_1px_hsl(var(--foreground)/0.6)]'
export const BADGE_HERE = 'max-w-full truncate rounded bg-chosen px-1.5 py-0.5 text-2xs font-semibold text-chosen-foreground'
export const BADGE_WARNING = 'max-w-full truncate rounded bg-warning px-1.5 py-0.5 text-2xs font-semibold text-warning-foreground'

/** How many columns a grid has on the screen now. */
export const columnsOf = (grid: HTMLElement | null) => (grid ? Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').length) : 1)

export interface ModelTileProps {
  id: string
  name: string
  /** Its picture's address, '' for none. */
  picture: string
  /** What is said in the place of a picture that is not shown (one for adults). */
  hidden?: string
  /** In the place of a picture it does not have: a large letter instead of `No preview`. */
  letter?: string
  wide?: boolean
  favourite?: boolean
  /** On the picture, at its foot. */
  badges?: ReactNode
  lines: ReactNode[]
  selected?: boolean
  onSelect?: (id: string) => void
  children?: ReactNode
}

export const ModelTile = memo(function ModelTile({ id, name, picture: given, hidden, letter, wide, favourite, badges, lines, selected, onSelect, children }: ModelTileProps) {
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading')
  const [tries, setTries] = useState(0)
  const picture = hidden ? '' : given
  const motion = useHoverClip(picture, TILE_WIDTH)
  const empty = 'flex h-full w-full flex-col items-center justify-center gap-1.5 px-3 text-center text-2xs text-muted-foreground'
  return (
    <div
      role={onSelect ? 'option' : 'listitem'}
      aria-selected={onSelect ? !!selected : undefined}
      aria-label={name}
      data-item={id}
      onClick={onSelect && (() => onSelect(id))}
      className={cn('relative flex min-w-0 flex-col overflow-hidden rounded-panel border border-border bg-raised shadow-elevation-1', onSelect && 'cursor-pointer transition-colors hover:border-foreground/40 hover:bg-accent')}
    >
      <div className={cn('relative w-full shrink-0 overflow-hidden bg-secondary', wide ? 'aspect-[16/9]' : 'aspect-[5/6]')} {...motion.handlers}>
        {hidden ? (
          <span className={empty}>
            <EyeOff className="size-5" aria-hidden />
            {hidden}
          </span>
        ) : !picture && letter ? (
          <span aria-hidden className="flex h-full w-full items-center justify-center font-display text-[40px] font-semibold uppercase text-faint">{letter}</span>
        ) : !picture ? (
          <span className={empty}>
            <ImageOff className="size-5" aria-hidden />
            {t('No preview')}
          </span>
        ) : state === 'failed' && letter ? (
          <span aria-hidden className="flex h-full w-full items-center justify-center font-display text-[40px] font-semibold uppercase text-faint">{letter}</span>
        ) : state === 'failed' ? (
          <span className={empty}>
            <ImageOff className="size-5" aria-hidden />
            {t('The preview did not load')}
            <button
              type="button"
              className={cn('text-xs underline-offset-2 hover:text-foreground hover:underline', FOCUS)}
              onClick={(event) => {
                event.stopPropagation()
                setState('loading')
                setTries(tries + 1)
              }}
            >
              {t('Try again')}</button>
          </span>
        ) : (
          <>
            {state === 'loading' && <span aria-hidden data-loading className="absolute inset-0 animate-pulse bg-accent" />}
            <img
              key={tries}
              src={outside(sized(picture, TILE_WIDTH))}
              alt=""
              loading="lazy"
              decoding="async"
              onLoad={() => setState('shown')}
              onError={() => setState('failed')}
              className="relative h-full w-full object-cover"
            />
            {motion.video}
          </>
        )}
        {favourite && (
          <span role="img" aria-label={t('Favourite')} title={t('Favourite')} className="absolute right-1.5 top-1.5 flex size-5 items-center justify-center rounded bg-[hsl(var(--canvas)/0.85)]">
            <Star className="size-3 fill-current" aria-hidden />
          </span>
        )}
        {badges && <span className="absolute inset-x-1.5 bottom-1.5 flex flex-col items-start gap-1">{badges}</span>}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 px-2.5 py-2">
        <span className="truncate text-xs font-semibold" title={name}>{name}</span>
        {lines.map((line, at) => (
          <span key={at} className="min-h-[1lh] truncate text-2xs text-muted-foreground">{line}</span>
        ))}
        {children}
      </div>
      {selected && <span aria-hidden className="pointer-events-none absolute -inset-px rounded-panel border-2 border-chosen" />}
    </div>
  )
})

/** The places of the tiles that are on their way, so that the list does not end in nothing. */
export function TilePlaces({ count, wide }: { count: number; wide?: boolean }) {
  return (
    <>
      {Array.from({ length: count }, (_, at) => (
        <div key={at} aria-hidden data-place className="flex flex-col overflow-hidden rounded-panel border border-border/60 bg-raised/50">
          <div className={cn('w-full bg-secondary/60', wide ? 'aspect-[16/9]' : 'aspect-[5/6]')} />
          <div className="flex flex-col gap-2 px-2.5 py-3">
            <span className="h-2.5 w-3/4 rounded bg-secondary" />
            <span className="h-2 w-1/2 rounded bg-secondary/70" />
          </div>
        </div>
      ))}
    </>
  )
}
