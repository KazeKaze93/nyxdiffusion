import { ChevronDown, ChevronRight, ChevronsUpDown } from 'lucide-react'
import type { ReactNode } from 'react'

import { GROUP_NAMES } from '@/components/Sheet'
import { REQUEST_GROUP, REQUEST_GROUPS, REQUEST_HALF, columnsOf, shown } from '@/lib/layout'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import type { Setup } from '@/types'

import { names } from './names'

/* A small copy of a panel: every block at its own height and width, drawn by what it is (a field, a
 * list, a switch, chips, a block that folds), all to one scale. The words alone are larger than the
 * scale, to be read. The heights are those of the page; a test holds them to it ([UI-113]). */

const SCALE = 0.6
/** A length of the page, in its copy: in rem, so that it grows with the size of the page's text. */
const long = (px: number) => `${(px * SCALE) / 16}rem`

const BOX = 'flex shrink-0 items-center rounded-sm border border-input'
const SIGN = 'size-2.5 shrink-0 text-muted-foreground'

type Kind = 'area' | 'number' | 'list' | 'model' | 'choices' | 'slider' | 'switch' | 'bar' | 'fold' | 'opens' | 'chips' | 'pictures' | 'tool' | 'section'
/** What each part is and how high it stands on the page, in pixels: the usual state of a field, and of
 * the chips and the reference images one in use (with none, those images take no place at all). */
const DRAWN: Record<string, [Kind, number]> = {
  words: ['area', 160], negative: ['area', 100], cards: ['chips', 62], references: ['pictures', 122], guides: ['fold', 28], regions: ['fold', 28], prompt: ['opens', 26],
  model: ['model', 150], vae: ['list', 54], width: ['number', 54], height: ['number', 54], count: ['number', 54], batch: ['number', 54], transparent: ['switch', 48], asWritten: ['switch', 48], seamless: ['choices', 54],
  steps: ['number', 54], cfg: ['number', 54], guidance: ['number', 54], sampler: ['list', 54], scheduler: ['list', 54], seed: ['number', 54], shift: ['number', 54], prediction: ['list', 54],
  clipSkip: ['number', 54], likeness: ['slider', 40], sampling: ['bar', 32], early: ['switch', 48], turbo: ['switch', 48],
  tool: ['tool', 202], guide: ['section', 41], draft: ['section', 41], strength: ['section', 41], run: ['section', 41],
}

const Label = ({ children, strong }: { children: ReactNode; strong?: boolean }) => (
  <span className={cn('-my-0.5 min-w-0 shrink-0 truncate py-0.5 text-2xs leading-none', strong ? 'font-semibold text-foreground' : 'text-muted-foreground')}>{children}</span>
)
const Choices = ({ count, whole }: { count: number; whole?: boolean }) => (
  <span className={cn('flex shrink-0 gap-px rounded-sm bg-secondary p-px', !whole && 'w-3/5')} style={{ height: long(32) }}>
    {Array.from({ length: count }, (_, index) => <span key={index} className={cn('flex-1 rounded-[2px]', index === 0 && 'bg-muted-foreground/40')} />)}
  </span>
)
const Slider = () => (
  <span className="relative flex h-2 shrink-0 items-center">
    <span className="h-[2px] w-full rounded-full bg-muted-foreground/40" />
    <span className="absolute left-1/3 size-2 rounded-full bg-muted-foreground" />
  </span>
)
/** A line of words that is not read, only seen. */
const Line = ({ width }: { width: string }) => <span className="h-[3px] shrink-0 rounded-full bg-muted-foreground/30" style={{ width }} />
const List = () => <span className={cn(BOX, 'justify-between px-1')} style={{ height: long(32) }}><Line width="45%" /><ChevronDown className={SIGN} /></span>

function shape(kind: Kind, label: string): ReactNode {
  if (kind === 'area')
    return (
      <>
        <Label strong>{label}</Label>
        <span className="mt-1 flex min-h-0 flex-1 flex-col gap-1.5 rounded-sm border border-input p-1.5"><Line width="85%" /><Line width="60%" /></span>
      </>
    )
  if (kind === 'number') return <><Label>{label}</Label><span className={cn(BOX, 'justify-between px-1')} style={{ height: long(32) }}><Line width="25%" /><ChevronsUpDown className={SIGN} /></span></>
  if (kind === 'list') return <><Label>{label}</Label><List /></>
  if (kind === 'model') return <><Label>{label}</Label><List /><Line width="55%" /><Label>{t('A second model')}</Label><Choices count={3} whole /></>
  if (kind === 'choices') return <><Label>{label}</Label><Choices count={3} /></>
  if (kind === 'slider') return <><Label>{label}</Label><Slider /></>
  if (kind === 'switch')
    return <><Label>{label}</Label><span className="flex w-5 shrink-0 items-center rounded-full bg-muted-foreground/40 p-[2px]"><span className="size-2 rounded-full bg-background" /></span></>
  if (kind === 'bar') return <span className={cn(BOX, 'h-full justify-between px-1')}><Label>{label}</Label><ChevronDown className={SIGN} /></span>
  if (kind === 'fold') return <span className="flex h-full items-center justify-between"><Label strong>{label}</Label><ChevronRight className={SIGN} /></span>
  if (kind === 'opens' || kind === 'section') return <span className="flex h-full items-center gap-1"><ChevronRight className={SIGN} /><Label strong>{label}</Label></span>
  if (kind === 'chips')
    return (
      <>
        <Label strong>{label}</Label>
        <span className="flex shrink-0 gap-1" style={{ height: long(26) }}>
          {['34%', '24%', '28%'].map((width) => <span key={width} className="flex items-center rounded-full border px-1.5" style={{ width }}><Line width="100%" /></span>)}
        </span>
      </>
    )
  if (kind === 'pictures')
    return (
      <>
        <Label strong>{label}</Label>
        <span className="flex shrink-0 gap-1.5 rounded-sm border p-1" style={{ height: long(92) }}>
          <span className="w-9 shrink-0 rounded-sm bg-secondary" />
          <span className="flex min-w-0 flex-1 flex-col justify-around"><List /><Slider /></span>
        </span>
      </>
    )
  // The tool of Anatomy: its choices, its width, and the button that clears the marks.
  return <><Label strong>{label}</Label><Choices count={3} /><Slider /><span className="w-2/5 shrink-0 rounded-sm border" style={{ height: long(28) }} /></>
}

/** The foot of a panel, which no setting changes: `rows` of its lines, and the main button. */
const Foot = ({ children }: { children: ReactNode }) => (
  <span className="flex flex-col border-t px-2.5 py-2" style={{ gap: long(8) }}>
    {children}
    <span className="rounded-sm bg-primary" style={{ height: long(36) }} />
  </span>
)
const Head = ({ children }: { children: ReactNode }) => <span className="truncate text-xs font-semibold">{children}</span>

export function PanelCopy({ place, setup, lit, litClass }: { place: 'compose' | 'request' | 'fixPanel'; setup: Setup | null | undefined; lit: string; litClass: string }) {
  const named = names()
  const ids = shown(place, setup)
  const block = (id: string, className?: string) => {
    const [kind, height] = DRAWN[id] ?? ['fold', 28]
    return (
      <span key={id} data-preview={id} data-kind={kind} className={cn('flex min-w-0 flex-col justify-between', className, lit === id && litClass)} style={{ height: long(height) }}>
        {shape(kind, named[id]?.[0] ?? id)}
      </span>
    )
  }
  const frame = 'flex flex-col overflow-hidden rounded-lg border bg-card'
  if (place === 'request') {
    const two = columnsOf('request', setup) === 2
    return (
      <div className={frame} style={{ width: long(420) }}>
        <span className="flex items-center border-b px-2.5" style={{ height: long(44) }}><Head>{t('Generation settings')}</Head></span>
        <span className="flex flex-col px-2.5">
          {REQUEST_GROUPS.map((group) => {
            const fields = ids.filter((id) => REQUEST_GROUP[id] === group)
            const side = fields.filter((id) => id === 'width' || id === 'height').at(-1)
            return fields.length === 0 ? null : (
              <span key={group} className="flex flex-col border-b last:border-b-0" style={{ paddingBlock: long(8) }}>
                <span className="flex items-center justify-between" style={{ height: long(28) }}><Label strong>{GROUP_NAMES[group]}</Label><ChevronDown className={SIGN} /></span>
                <span className={cn('grid', two && 'grid-cols-2')} style={{ gap: `${long(12)} ${long(8)}`, paddingBlock: long(4) }}>
                  {fields.map((id) => [
                    block(id, !REQUEST_HALF.includes(id) ? 'col-span-full' : undefined),
                    // The ratios and the usual sizes stand under the last of the two sides.
                    id === side && <span key="sizes" className="col-span-full flex gap-1" style={{ height: long(32) }}>{['8%', '8%', '34%', '50%'].map((width, index) => <span key={index} className="rounded-sm border border-input" style={{ width }} />)}</span>,
                  ])}
                </span>
              </span>
            )
          })}
        </span>
      </div>
    )
  }
  if (place === 'fixPanel')
    return (
      <div className={frame} style={{ width: long(360) }}>
        {ids.map((id) => <span key={id} className="border-t px-2.5 first:border-t-0" style={id === 'tool' ? { paddingBlock: long(12) } : undefined}>{block(id)}</span>)}
        <Foot><span className="flex justify-end" style={{ height: long(32) }}><span className="w-1/3 rounded-sm border border-input" /></span></Foot>
      </div>
    )
  return (
    <div className={frame} style={{ width: long(360) }}>
      <span className="flex flex-col px-2.5 pb-2 pt-1.5" style={{ gap: long(12) }}>
        <Head>{t('Prompt and settings')}</Head>
        {ids.map((id) => block(id))}
      </span>
      <Foot>
        <span className={cn(BOX, 'justify-between px-1.5')} style={{ height: long(46) }}><Label>{t('Generation settings')}</Label><ChevronDown className={SIGN} /></span>
        <span className="flex gap-2" style={{ height: long(32) }}><span className="w-1/4 rounded-sm border border-input" /><span className="w-1/4 rounded-sm border border-input" /></span>
      </Foot>
    </div>
  )
}
