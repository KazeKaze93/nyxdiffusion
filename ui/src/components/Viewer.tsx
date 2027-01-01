import { FOCUS, SMALL_GHOST, SMALL_OUTLINE } from '@/components/ui/button'
import { Cutout } from '@/components/Cutout'
import { Mockup } from '@/components/Mockup'
import { EditElsewhere } from '@/components/EditElsewhere'
import { openExport } from '@/components/ExportDialog'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent, type ReactNode, type WheelEvent } from 'react'
import { ArrowUpToLine, Check, ChevronDown, ChevronLeft, ChevronRight, Columns2, Copy, Download, Eye, EyeOff, FileOutput, Grid3x3, History, Sparkles, Trash2, Wand2, X } from 'lucide-react'
import { Kbd } from '@/components/ui/kbd'

import { api } from '@/api'
import { lasting } from '@/lib/axes'
import { RegionChip, RegionsSection } from '@/components/RegionMark'
import { SplitView } from '@/components/SplitView'
import { onTiles, Tiled, TILES } from '@/components/Tiled'
import { ownSeed } from '@/lib/captions'
import { useClosing } from '@/lib/closing'
import { categoryName } from '@/lib/category'
import { alreadySeen, arrive } from '@/lib/motion'
import { drawMap, mapFromSplit, mapSize, readMap, type PaintMap } from '@/lib/paintmap'
import { detailsOn, finishingSentence, plainWhy } from '@/lib/loras'
import { layoutOf } from '@/lib/regions'
import { keyOf } from '@/lib/keyOf'
import { deletePictures } from '@/lib/deletePictures'
import { canShow, copyPicture, savePictures, showPicture } from '@/lib/saving'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import { SECTIONS } from '@/stations/adjust/sections'
import { CardMark, useCardMarks } from '@/components/CardMark'
import { PanoramaView } from '@/components/PanoramaView'
import { chooseCardPicture } from '@/stations/compose/CardPictures'
import type { CardRef, Picture, Regions, Sheet, Version } from '@/types'
import { fromServer, t } from '@/lib/i18n'
import { ControlsMade } from '@/components/ControlMark'
import { mergeWords } from '@/lib/merge'
import { predictionWords } from '@/lib/sampling'

interface Lens {
  zoom: number
  x: number
  y: number
}

const START: Lens = { zoom: 1, x: 0, y: 0 }
const MAX_ZOOM = 8
/** The bar under the picture, when the picture leaves no room at its sides. */
const STRIP = 40
/** The room under a picture alone: its bar floats there, centred under it. */
const FLOAT = 64

/** Each part of a picture's regions as the outline of its mask, in its colour: bands, a grid
 * and painted parts alike. */
function PartOutlines({ regions, width, height }: { regions: Regions; width: number; height: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const painted = layoutOf(regions) === 'paint' ? regions.map : undefined
  useEffect(() => {
    let live = true
    const size = mapSize(width || 1024, height || 1024)
    const draw = (map: PaintMap | null) => {
      if (live && map && canvas.current) drawMap(canvas.current, map, 0, 1)
    }
    if (painted) readMap(painted).then(draw)
    else draw(mapFromSplit(regions, size.width, size.height))
    return () => {
      live = false
    }
  }, [regions, painted, width, height])
  return <canvas ref={canvas} className="absolute inset-0 size-full" />
}

/** One picture in a pane. Every pane is moved by the same lens, so two pictures side by side
 * always show the same spot at the same size. Nothing is drawn over the picture, except the
 * parts of its regions while the pointer is over the section that tells of them (`parts`). */
function Pane({
  id,
  lens,
  onSize,
  parts,
  tag,
  tagAt = 'left',
  tile,
}: {
  id: string
  lens: Lens
  onSize?: (width: number, height: number) => void
  parts?: Regions | null
  /** A name in the pane's top corner. */
  tag?: ReactNode
  tagAt?: 'left' | 'right'
  /** Shown as tiles, one of them of this size; null while that is not known yet. */
  tile?: { width: number; height: number } | null
}) {
  const picture = useRef<HTMLImageElement>(null)
  // A picture shown half-way is loaded anew once it is whole.
  const early = useStore((state) => state.sheets.some((sheet) => sheet.pictures.some((one) => one.id === id && one.early)))
  const transform = `translate(${lens.x}px, ${lens.y}px) scale(${lens.zoom})`
  const image = picture.current
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-canvas">
      {tile !== undefined ? <Tiled id={id} url={api.imageUrl(id, 'full', early)} tile={tile} lens={lens} onSize={onSize} /> : <img
        ref={picture}
        src={api.imageUrl(id, 'full', early)}
        alt=""
        draggable={false}
        data-viewed={id}
        onLoad={(event) => {
          onSize?.(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)
          // The next or the previous picture: a short fade at the fitted view, none under a zoom.
          if (lens.zoom === 1 && lens.x === 0 && lens.y === 0) arrive(event.currentTarget, `view:${id}`, 'instant', 0.85)
          else alreadySeen(`view:${id}`)
        }}
        className="max-h-full max-w-full select-none"
        style={{ transform, transformOrigin: 'center' }}
      />}
      {parts && image && tile === undefined && (
        // Over the picture as it lies on the page, moved by the same lens.
        <div
          aria-hidden
          className="pointer-events-none absolute"
          style={{ left: image.offsetLeft, top: image.offsetTop, width: image.offsetWidth, height: image.offsetHeight, transform, transformOrigin: 'center' }}
        >
          <PartOutlines regions={parts} width={image.naturalWidth} height={image.naturalHeight} />
        </div>
      )}
      {tag && <span className={cn(TAG, tagAt === 'left' ? 'left-2' : 'right-2')}>{tag}</span>}
    </div>
  )
}

const TAG = 'pointer-events-none absolute top-2 max-w-[45%] truncate rounded-md bg-[hsl(var(--canvas)/0.85)] px-2 py-0.5 text-2xs'

/** The tools of Fix by the names its bar gives them. */
const TOOLS: Record<string, string> = { anatomy: t('Anatomy'), text: t('Text'), repaint: t('Inpaint'), extend: t('Outpaint'), redraw: t('img2img'), instruct: t('Change'), relight: t('Relight'), frame: t('Crop'), edit: t('Another program'), addon_tool: t('Add-on') }
const toolName = (tool: string) => TOOLS[tool] ?? (tool ? tool[0].toUpperCase() + tool.slice(1) : '')

/** Each version's name, as the menu and the tags give it; a name met again gets `· 2`, `· 3`. */
function versionNames(list: Version[]) {
  const seen: Record<string, number> = {}
  const names: Record<string, string> = {}
  for (const version of list) {
    const tool = toolName(version.tool)
    const name =
      version.made === 'draft'
        ? t('Draft')
        : version.made === 'finished'
          ? t('Hires fix')
          : version.made === 'fixed'
            ? tool
              ? t('Fixed · {0}', tool)
              : t('Fixed')
            : version.made === 'adjusted'
              ? version.look
                ? t('Adjusted · {0}', version.look)
                : t('Adjusted')
              : t('Lettered')
    seen[name] = (seen[name] ?? 0) + 1
    names[version.id] = seen[name] > 1 ? `${name} · ${seen[name]}` : name
  }
  return names
}

/** What made a version and its size, under its name in the menu. */
function versionLine(version: Version) {
  const made =
    version.made === 'draft'
      ? t('Generated')
      : version.made === 'finished'
        ? version.tool === 'enlarge'
          ? t('Enlarged only')
          : t('Hires fix')
        : version.made === 'fixed'
          ? t('Fix · {0}', toolName(version.tool))
          : version.made === 'adjusted'
            ? t('Adjust')
            : t('Letter')
  return [made, version.again && t('put on top again'), `${version.width} × ${version.height}`, version.took ? lasting(version.took) : ''].filter(Boolean).join(' · ')
}

/** The version put beside the one on show when before is turned on: the one it was made from,
 * or else the newest before it; none for the first. */
function beforeOf(list: Version[] | undefined, here: string): string | null {
  if (!list) return null
  const at = list.findIndex((version) => version.id === here)
  if (at <= 0) return null
  // One put on top again: what it was put over.
  if (list[at].again) return list[at - 1].id
  const from = list[at].from
  return list.slice(0, at).some((version) => version.id === from) ? from : list[at - 1].id
}

/** Split shows two pictures in one place: only two of one shape. Finish enlarges a picture, so
 * a draft and its finished versions differ in size but not in shape; Extend changes the shape. */
function oneShape(list: Version[] | undefined, one: string, other: string) {
  const a = list?.find((version) => version.id === one)
  const b = list?.find((version) => version.id === other)
  if (!a || !b || !a.height || !b.height) return false
  const shape = a.width / a.height
  return Math.abs(shape - b.width / b.height) <= shape * 0.005
}

/** A window, not one of the viewer's own panels (those hang on their buttons). */
const WINDOW_OVER = '[role=dialog][data-state=open]:not([data-radix-popper-content-wrapper] *), [role=alertdialog]'
const MODE_KEY = 'nyxdiffusion.beforeMode'
type Mode = 'side' | 'split'
function storedMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === 'split' ? 'split' : 'side'
  } catch {
    return 'side'
  }
}

/** The list of a picture's versions, to choose the one put beside it. */
function VersionMenu({
  list,
  names,
  shown,
  chosen,
  open,
  setOpen,
  onChoose,
}: {
  list: Version[]
  names: Record<string, string>
  shown: string
  chosen: string
  open: boolean
  setOpen: (open: boolean) => void
  onChoose: (id: string) => void
}) {
  const rows = useRef<(HTMLButtonElement | null)[]>([])
  const [working, setWorking] = useState(false)
  // The older of the two on show: the one chosen, or the one on the right when the newest is beside it.
  const newest = list.at(-1)?.id
  const older = [chosen, shown].find((id) => id !== newest && names[id])
  const made = list.find((version) => version.id === shown)?.from
  useEffect(() => {
    if (open) rows.current[list.findIndex((version) => version.id === chosen)]?.focus()
    // Only on opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const onKey = (event: ReactKeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    event.stopPropagation()
    const live = rows.current.filter((row): row is HTMLButtonElement => !!row && !row.disabled)
    const at = live.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'ArrowDown' ? Math.min(live.length - 1, at + 1) : Math.max(0, at < 0 ? 0 : at - 1)
    live[next]?.focus()
  }
  return (
    <>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn(CHIP, 'min-w-0 border border-input font-semibold', open && 'bg-accent')}
      >
        <span className="truncate">{names[chosen] ?? t('Draft')}</span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </button>
      {open && (
        <div role="menu" aria-label={t('Put beside it')} onKeyDown={onKey} className="absolute bottom-full left-2 z-10 mb-2 flex w-[400px] flex-col gap-0.5 rounded-lg border bg-card p-2 shadow-lg">
          <p className="px-2 pb-1 text-xs text-muted-foreground">{t('Put beside it, in the order they were made')}</p>
          {list.map((version, index) => {
            const here = version.id === shown
            return (
              <button
                key={version.id}
                ref={(row) => {
                  rows.current[index] = row
                }}
                type="button"
                role="menuitemradio"
                aria-checked={version.id === chosen}
                disabled={here}
                onClick={() => {
                  setOpen(false)
                  onChoose(version.id)
                }}
                className="flex h-[52px] w-full items-center gap-2.5 rounded-md px-2 text-left text-sm outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:cursor-default disabled:hover:bg-transparent"
              >
                <span className="flex w-4 shrink-0 justify-center">{version.id === chosen && <Check className="size-3.5" strokeWidth={3} aria-hidden />}</span>
                <img src={api.imageUrl(version.id, 'thumb')} alt="" draggable={false} className="h-[50px] w-10 shrink-0 rounded-[4px] bg-secondary object-cover" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn('truncate font-semibold', here && 'text-muted-foreground')}>{names[version.id]}</span>
                  <span className="truncate text-xs tabular-nums text-muted-foreground">{versionLine(version)}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{here ? t('on the right') : version.id === made ? t('it was made from this') : ''}</span>
              </button>
            )
          })}
          {older && (
            <button
              ref={(row) => {
                rows.current[list.length] = row
              }}
              type="button"
              role="menuitem"
              disabled={working}
              onClick={() => {
                setWorking(true)
                void useStore.getState().makeCurrent(older, t('{0} is the current version again. Nothing was deleted.', names[older])).finally(() => {
                  setWorking(false)
                  setOpen(false)
                })
              }}
              className="mt-1 flex w-full items-start gap-2.5 rounded-b-md border-t px-2 pb-1.5 pt-2.5 text-left text-sm outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:text-disabled-foreground"
            >
              <ArrowUpToLine className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="flex min-w-0 flex-col">
                <span className="font-semibold">{t('Make “{0}” the current version', names[older])}</span>
                <span className="text-xs text-muted-foreground">{t('It goes on top as a new version; the others stay.')}</span>
              </span>
            </button>
          )}
        </div>
      )}
    </>
  )
}

/** A key, in a small box. */
/** The seed, copied in one press. */
function SeedCopy({ seed }: { seed: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])
  return (
    <button
      type="button"
      aria-label={copied ? t('Copied') : t('Copy the seed {0}', seed)}
      title={t('Copy the seed')}
      onClick={() => void navigator.clipboard?.writeText(seed).then(() => setCopied(true), () => undefined)}
      className="flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs tabular-nums text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
    >
      {t('seed')} {seed}
      {copied ? <Check className="size-3" aria-hidden /> : <Copy className="size-3" aria-hidden />}
    </button>
  )
}

function Key({ children }: { children: ReactNode }) {
  return <Kbd className="shrink-0">{children}</Kbd>
}

/** Picked or rejected, as a pill; nothing for a picture that is neither. */
function State({ picture, small }: { picture: Picture | undefined; small?: boolean }) {
  if (!picture || (!picture.picked && !picture.rejected)) return null
  return (
    <span
      data-state-chip
      className={cn(
        'flex shrink-0 items-center gap-1 self-start rounded-full px-2.5 text-xs font-semibold',
        small ? 'h-[22px] self-center' : 'h-7',
        picture.picked ? 'bg-chosen text-chosen-foreground' : 'bg-secondary font-normal text-muted-foreground',
      )}
    >
      {picture.picked && <Check className="size-3.5" strokeWidth={3} aria-hidden />}
      {picture.picked ? t('Picked') : t('Rejected')}
    </span>
  )
}

/** A card's name as its title: what follows its category, as the packs are read. */
const cardTitle = (name: string) => (name.includes('_') ? name.split('_').slice(1).join(' ') : name.includes('-') ? name.split('-').slice(1).join(' ') : name)
const modelName = (name: string) =>
  name
    .replace(/^.*[\\/]/, '')
    .replace(/\s*\[[0-9a-f]+\]$/i, '')
    .replace(/\.(safetensors|sft|ckpt)$/i, '')
const seedOf = (picture: Picture | undefined) => (picture ? String(ownSeed(picture.params) ?? '') : '')

/** How a picture was made, to read: its own words, its cards in their order, its settings, its
 * sheet. What the picture does not say of itself is left out. */
/** What Adjust changed, by the names of its sections, Parts last. */
function adjustedLine(stack: unknown) {
  const given = (stack ?? {}) as { steps?: { op: string; on?: boolean }[]; parts?: { on?: boolean }[] }
  const ops = (given.steps ?? []).filter((step) => step.on !== false).map((step) => step.op)
  const names = SECTIONS.filter((section) => section.ops.some((op) => ops.includes(op))).map((section) => section.title)
  if ((given.parts ?? []).some((part) => part.on !== false)) names.push(t('Parts'))
  return names.join(' · ') || t('Nothing changed')
}

const NO_STEPS: { name: string }[] = []

function Made({ picture, sheet, finished, shown }: { picture: Picture | undefined; sheet: Sheet | undefined; finished?: Version; shown: string }) {
  const names = useStore((state) => state.options?.names)
  const steps = useStore((state) => state.options?.detail ?? NO_STEPS)
  // The pictures of its cards, for their marks.
  const markOf = useCardMarks([...(picture?.params.cards ?? []), ...(picture?.params.drawn ?? [])])
  if (!picture) return null
  const params = picture.params
  /** A sampler or a schedule under the name the statistics count it by. */
  const named = (key: 'sampler' | 'scheduler') => {
    const value = params[key] ?? ''
    return names?.[key]?.[value] ?? value
  }
  const how = finished?.finish && finished.finish.scale !== undefined ? finished.finish : null
  const words = (params.own?.prompt ?? params.prompt ?? '').trim()
  const cards = params.cards ?? []
  const drawn = params.drawn ?? []
  const settings = [
    params.model ? modelName(params.model) : '',
    params.width && params.height ? `${params.width} × ${params.height}` : `${picture.width} × ${picture.height}`,
    params.steps ? t('{0} {0|step|steps}', params.steps) : '',
    params.cfg !== undefined ? `CFG ${params.cfg}` : '',
    params.guidance ? `Distilled CFG ${params.guidance}` : '',
    params.clipSkip ? t('clip skip {0}', params.clipSkip) : '',
    params.variation && params.subseed !== undefined ? t('variation seed {0}, strength {1}', String(params.subseed), params.variation) : '',
    params.shift ? t('shift {0}', params.shift) : '',
    params.prediction ? predictionWords(params.prediction) : '',
    params.vae ? `VAE ${modelName(params.vae)}` : '',
    named('sampler'),
    params.ownSchedule ? '' : named('scheduler'),
  ]
    .filter(Boolean)
    .join(' · ')
  const block = (label: string, body: ReactNode) => (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      {body}
    </div>
  )
  return (
    <div className="flex flex-col gap-3 text-sm leading-snug">
      <h2 className="text-sm font-semibold">{t('How it was made')}</h2>
      {words && block(t('Prompt'), <p className="whitespace-pre-wrap break-words">{words}</p>)}
      {!!params.unread?.length && block(t('Not used of the prompt'), <p className="break-words">{params.unread.map(fromServer).join(' ')}</p>)}
      {params.caption && block(t('Caption the model read'), <p className="whitespace-pre-wrap break-words">{params.caption}</p>)}
      {cards.length > 0 &&
        block(
          t('Styles, in prompt order'),
          <ul className="flex flex-wrap gap-1">
            {cards.map((card) => (
              <li key={`${card.source}\n${card.name}`} className="flex h-6 items-center gap-1.5 rounded-full border border-input pl-0.5 pr-2 text-xs" title={card.name}>
                <CardMark card={markOf(card) ?? card} category={markOf(card)?.category ?? ''} />
                {cardTitle(card.name)}
              </li>
            ))}
          </ul>,
        )}
      {drawn.length > 0 &&
        block(
          t('Drawn for this picture'),
          <>
            <ul className="flex flex-wrap gap-1">
              {drawn.map((card, index) => (
                <li key={`${index}:${card.source}\n${card.name}`} title={card.source} className="flex h-6 items-center gap-1.5 rounded-md border border-input pl-0.5 pr-2 text-xs">
                  <CardMark card={markOf(card) ?? card} category={markOf(card)?.category ?? card.category} />
                  <span>
                    {card.region !== undefined && `${card.region + 1} · `}
                    {categoryName(card.category)} → {cardTitle(card.name)}
                  </span>
                </li>
              ))}
            </ul>
            {params.own?.prompt && <p className="break-words text-2xs text-muted-foreground">{t('Its prompt as written:')}{' '}{params.own.prompt}</p>}
          </>,
        )}
      {settings && block(t('Settings'), <p className="tabular-nums">{settings}</p>)}
      {params.merge && block(t('Made on a merge that was not saved'), <p className="break-words tabular-nums">{mergeWords(params.merge)}</p>)}
      <ControlsMade picture={picture} id={shown} />
      {how &&
        block(
          t('Hires fix'),
          <p className="tabular-nums">
            {finishingSentence({
              upscaler: how.upscaler,
              scale: how.scale,
              denoise: how.denoise,
              steps: how.hires_steps,
              enlargeOnly: how.enlarge_only,
              tiles: how.tiles,
              details: detailsOn(how, steps),
              poseKept: how.pose,
            })}
            {how.tiles_not && <span className="text-muted-foreground"> {' '}{t('· not in tiles: it has')}{' '}{plainWhy(how.tiles_not)}</span>}
            {how.look && ` · ${t('character followed')}`}
            {how.look_not && <span className="text-muted-foreground"> · {t('character not followed: {0}', fromServer(how.look_not))}</span>}
          </p>,
        )}
      {picture.adjusted && block(t('Adjusted'), <p>{adjustedLine(picture.adjusted.stack)}</p>)}
      {sheet &&
        block(
          t('Batch'),
          <p className="tabular-nums">
            {new Date(sheet.created * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · {t('{0} {0|picture|pictures}', sheet.pictures.length)}
          </p>,
        )}
    </div>
  )
}

const ROW = 'flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

/** `Use as a card's picture`: a picture made with cards shown on a card's tile in Compose. With
 * one card it acts at once; with several, the user says which one. */
function CardPictureAction({ id, cards, menu = false, onDone }: { id: string; cards: CardRef[]; menu?: boolean; onDone?: () => void }) {
  const [open, setOpen] = useState(false)
  if (!cards.length) return null
  const use = (card: CardRef) => {
    setOpen(false)
    onDone?.()
    void chooseCardPicture(card, id, cardTitle(card.name))
  }
  return (
    <>
      <button
        type="button"
        role={menu ? 'menuitem' : undefined}
        aria-expanded={cards.length > 1 ? open : undefined}
        onClick={() => (cards.length === 1 ? use(cards[0]) : setOpen(!open))}
        title={t('Show this picture on the style\'s tile')}
        className={ROW}
      >
        {t('Use as a style’s preview')}{cards.length > 1 && <ChevronDown className={cn('ml-auto size-3.5 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden />}
      </button>
      {open && (
        <div role="group" aria-label={t('Which style')} className="ml-2 flex flex-col gap-0.5 border-l pl-2">
          <p className="px-2 py-1 text-xs text-muted-foreground">{t('It was made with')}{' '}{cards.length} {' '}{t('styles: which one')}</p>
          {cards.map((card) => (
            <button
              key={`${card.source}\n${card.name}`}
              type="button"
              role={menu ? 'menuitem' : undefined}
              onClick={() => use(card)}
              className={cn(ROW, 'h-auto flex-col items-start gap-0 py-1.5')}
            >
              <span>{cardTitle(card.name)}</span>
              <span className="text-xs text-muted-foreground">
                {[card.name.includes('_') ? card.name.split('_')[0].toUpperCase() : '', card.source.replace(/\.csv$/i, '')].filter(Boolean).join(' · ')}
              </span>
            </button>
          ))}
        </div>
      )}
    </>
  )
}
/** The steps through a sheet, at the sides of the picture; a key does the same (← →). */
const STEP =
  'absolute top-1/2 z-10 flex size-10 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-overlay/40 hover:text-on-overlay focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:text-disabled-foreground disabled:hover:bg-transparent'

const CHIP = cn(SMALL_GHOST, 'px-2 font-normal')

/** A picture large, over the whole page. The wheel zooms, a drag moves, the arrows step through
 * the sheet. C keeps the picture on the left and the arrows then bring others beside it.
 *
 * What is said about the picture and what can be done with it stands beside it when it leaves
 * room at both sides, and in a bar under it when it does not, or when two are shown. */
const earlyWords = () => t('It is still shown at halfway and has no file yet. It is finished when the queue is free.')
/** A key that has nothing to save or copy yet says so. */
const sayEarly = () => useStore.setState({ notice: earlyWords(), noticeUndo: null })

/** Save the picture on show: the very version seen. */
const saveShown = (id: string) => {
  const { draftOf, tray, versions } = useStore.getState()
  const picture = draftOf(id) ?? tray.find((entry) => entry.id === id || entry.final === id) ?? tray.find((entry) => versions[id]?.some((version) => version.id === entry.id))
  if (picture?.early && picture.id === id) return sayEarly()
  void savePictures([picture ?? ({ id, params: {} } as Picture)], id)
}

/** Whether the picture on show is still a small early look with no file of its own. */
const earlyShown = (id: string) => {
  const picture = useStore.getState().draftOf(id)
  return !!picture?.early && picture.id === id
}
const copyShown = (id: string) => void (earlyShown(id) ? sayEarly() : copyPicture(id))

/** The picture on show deleted; the next one is shown after it. */
const deleteShown = (id: string) => {
  const { draftOf, tray, versions } = useStore.getState()
  if (draftOf(id) || versions[id]?.some((one) => one.id === id) || tray.some((entry) => entry.id === id || entry.final === id)) deletePictures([id])
}

/** Tab goes round inside the view: what lies under it cannot be seen. */
function keepFocus(event: ReactKeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'Tab' || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return
  const stops = [...event.currentTarget.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex="0"]')].filter((one) => !one.hasAttribute('disabled') && one.tabIndex >= 0 && one.offsetParent !== null)
  const [first, last] = [stops[0], stops[stops.length - 1]]
  const from = document.activeElement
  if (!first || (event.shiftKey ? from !== first && from !== event.currentTarget : from !== last)) return
  event.preventDefault()
  ;(event.shiftKey ? last : first).focus()
}

export function Viewer() {
  const viewing = useStore((state) => state.viewing)
  const shelf = useStore((state) => state.shelf)
  const sheets = useStore((state) => state.sheets)
  const tray = useStore((state) => state.tray)
  const tagger = useStore((state) => !!state.options?.tagger)
  const captioner = useStore((state) => !!state.options?.captioners?.length)
  const [lens, setLens] = useState<Lens>(START)
  const [box, setBox] = useState({ width: window.innerWidth, height: window.innerHeight })
  const [loaded, setLoaded] = useState<{ id: string; width: number; height: number } | null>(null)
  const [made, setMade] = useState(false) // "How it was made", open over the picture
  const [menu, setMenu] = useState(false)
  // The pointer over the section `The regions`: its parts are drawn on the picture.
  const [pointing, setPointing] = useState(false)
  // Before and after: how the two are shown, the line's place in Split, the menu.
  const [mode, setMode] = useState<Mode>(storedMode)
  const [at, setAt] = useState(0.5)
  const [choosing, setChoosing] = useState(false)
  // A 360° panorama looked round in, over the viewer.
  const [round, setRound] = useState(false)
  // Three by three of the same picture (T), to see whether its edges meet.
  const [tiled, setTiled] = useState(false)
  // The bar put away (H): the picture has the whole window.
  const [bare, setBare] = useState(false)
  const madeInside = useRef<HTMLDivElement>(null)
  const menuInside = useRef<HTMLDivElement>(null)
  const choosingInside = useRef<HTMLDivElement>(null)
  const over = useRef(false) // a panel lies over the picture: Esc closes it first
  over.current = made || menu || choosing || round
  const drag = useRef<{ x: number; y: number; lens: Lens } | null>(null)
  // Where the last press began: a click that did not move closes the view on the backdrop.
  const press = useRef<{ x: number; y: number } | null>(null)
  // Until a press of its own begins: the second click of the double click that opened the view presses nothing in it.
  const opening = useRef(false)
  useLayoutEffect(() => {
    opening.current = !!viewing
  }, [!!viewing])
  // The keyboard is in the view while it is open, and back where it was after it.
  const dialog = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!viewing) return
    const before = document.activeElement as HTMLElement | null
    dialog.current?.focus({ preventScroll: true })
    return () => {
      const now = document.activeElement
      if ((!now || now === document.body) && before?.isConnected) before.focus({ preventScroll: true })
    }
  }, [!!viewing])
  const id = viewing ? viewing.ids[viewing.index] : null
  const versions = useStore((state) => (id ? state.versions[id] : undefined))
  useClosing(made, () => setMade(false), madeInside)
  useClosing(menu, () => setMenu(false), menuInside)
  useClosing(choosing, () => setChoosing(false), choosingInside)

  // The bar fits whatever the window and the language: first its keys go (they stay in the hints),
  // then the words of what has an icon. What was put away comes back only with another room.
  const bar = useRef<HTMLSpanElement>(null)
  const [tight, setTight] = useState(0)
  const roomKey = `${box.width} ${!!viewing} ${viewing?.beside !== null} ${!!viewing?.before}`
  const roomed = useRef(roomKey)
  useLayoutEffect(() => {
    if (roomed.current !== roomKey) {
      roomed.current = roomKey
      if (tight) return setTight(0)
    }
    const line = bar.current?.parentElement
    if (!line || tight >= 2) return
    const cut = (element: Element) => element.scrollWidth > element.clientWidth + 1
    if (cut(line) || Array.from(line.children).some((child) => child !== bar.current && child.clientWidth > 0 && cut(child))) setTight(tight + 1)
  })

  /** Side by side or Split, kept for the next time. */
  const switchMode = () =>
    setMode((now) => {
      const next = now === 'split' ? 'side' : 'split'
      try {
        localStorage.setItem(MODE_KEY, next)
      } catch {
        // Kept for this opening only.
      }
      return next
    })

  /** The spot one looked at is another in the other layout: it begins at the whole again. */
  const switchTiled = () => {
    setTiled((was) => !was)
    setLens(START)
  }

  // The versions of the picture on show, once for each picture.
  useEffect(() => {
    if (id) void useStore.getState().loadVersions(id)
    setChoosing(false)
  }, [id])

  // Opened from the tray, the version before is the one the picture was made from: known once
  // its versions are.
  useEffect(() => {
    const now = useStore.getState().viewing
    if (!now || now.before !== '' || !versions || now.ids[now.index] !== id) return
    useStore.getState().view({ ...now, before: beforeOf(versions, id ?? '') })
  }, [versions, id])

  useEffect(() => {
    const onResize = () => setBox({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    if (!viewing) return
    // Each opening starts at the whole picture; stepping through a sheet keeps the spot.
    setLens(START)
    setMade(false)
    setMenu(false)
    setPointing(false)
    setRound(false)
    setTiled(false)
    setBare(false)
    const onKey = (event: KeyboardEvent) => {
      // A window over the viewer (Export and the like) has the keys to itself.
      if (document.querySelector(WINDOW_OVER)) return
      // So has the panorama; Escape it hears itself, the rest is for nobody.
      if (document.querySelector('[data-panorama]')) {
        if (event.key !== 'Escape') event.stopPropagation()
        return
      }
      const state = useStore.getState()
      const now = state.viewing
      if (now && !state.pictureMenu && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && keyOf(event) === 's') {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) saveShown(now.ids[now.index])
        return
      }
      // Chosen words are copied as words.
      if (now && !state.pictureMenu && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && keyOf(event) === 'c') {
        if (window.getSelection()?.toString() || (event.target as HTMLElement | null)?.closest?.('input, textarea, [contenteditable="true"]')) return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) copyShown(now.ids[now.index])
        return
      }
      if (!now || state.pictureMenu || event.ctrlKey || event.metaKey || event.altKey) return
      const here = now.ids[now.index]
      const picture = state.draftOf(here)
      const key = keyOf(event)
      // Space presses the button the keyboard stands on.
      if (key === ' ' && (event.target as HTMLElement | null)?.matches?.('button:focus-visible, [role^="menuitem"]:focus-visible')) return
      if (key === 'escape') {
        // A panel over the picture closes first (it hears the key itself); the viewer on the next press.
        if (over.current) return
        state.view(null)
      } else if (key === 'arrowright' || key === 'arrowleft') {
        // The line of Split moves with them while its knob has the focus.
        if ((event.target as HTMLElement | null)?.closest?.('[role="slider"]')) return
        const index = now.index + (key === 'arrowright' ? 1 : -1)
        // Each picture has versions of its own: before is turned off.
        if (index >= 0 && index < now.ids.length) state.view({ ...now, index, before: null })
      } else if (key === 'c') state.view({ ...now, beside: now.beside === null ? here : null, before: null })
      else if (key === 'b') {
        if (now.before || now.before === '') state.view({ ...now, before: null })
        else {
          const before = beforeOf(state.versions[here], here)
          if (!before) return
          state.view({ ...now, before, beside: null })
        }
      } else if (key === 's') {
        if (!now.before || now.beside !== null || !oneShape(state.versions[here], now.before, here)) return
        switchMode()
      } else if (key === 'v') {
        // The key that opens it closes it, whatever lies over the picture; held down, it does not flicker.
        if (!event.repeat) state.view(null)
      } else if (key === '0') setLens(START)
      else if (key === 't') {
        if (!event.repeat) switchTiled()
      }
      else if (key === 'h' && now.beside === null && !now.before) setBare((was) => !was)
      else if (picture && (key === 'p' || key === ' ')) {
        // Held down, a key marks or asks once.
        if (!event.repeat) void state.mark(picture.id, { picked: !picture.picked })
      } else if (picture && key === 'x') {
        if (!event.repeat) void state.mark(picture.id, { rejected: !picture.rejected })
      } else if (picture && key === 'm') {
        if (!event.repeat) void state.moreLike(picture.id)
      }
      else if (picture && key === 'f') void state.sendTo(picture.id, 'fix')
      else if (key === 'delete') {
        if (!event.repeat) deleteShown(here)
      }
      else return
      // The page under the viewer must not hear the same key.
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
    // One listener for as long as the viewer is open; it reads the store each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewing !== null])

  if (!viewing || !id) return null
  const { view, mark, moreLike, recipeFrom, referenceFrom, putTags, putDescription } = useStore.getState()
  const find = (picture: string) => {
    for (const sheet of sheets) {
      const found = sheet.pictures.find((entry) => entry.id === picture || entry.final === picture)
      if (found) return found
    }
    return shelf.find((entry) => entry.id === picture || entry.final === picture)
  }

  /** The picture on show, when it is one of a sheet or of the Library: only such a one can be picked or rejected. */
  const current = find(id)
  const beside = viewing.beside !== null && viewing.beside !== id ? viewing.beside : null
  const kept = beside ? find(beside) : undefined
  // Before and after: the versions of the picture on show, and the one put beside it.
  const list = versions ?? []
  const names = versionNames(list)
  const shownVersion = list.find((version) => version.id === id)
  // How it was finished: the version on show when it is a finished one, else the newest finished.
  const finishedVersion = shownVersion?.made === 'finished' ? shownVersion : [...list].reverse().find((version) => version.made === 'finished')
  const firstBefore = beforeOf(versions, id)
  const before =
    !beside && viewing.before && viewing.before !== id && list.some((version) => version.id === viewing.before) ? viewing.before : null
  const pending = !beside && viewing.before === ''
  const fits = !!before && oneShape(versions, before, id)
  const split = !!before && fits && mode === 'split'
  const two = !!beside || (!!before && !split)
  // Only a picture alone goes without its bar: two need theirs to say which is which.
  const hidden = bare && !beside && !before
  const toggleBefore = () => view(before || pending ? { ...viewing, before: null } : { ...viewing, before: firstBefore, beside: null })
  const chooseBefore = (chosen: string) => view({ ...viewing, before: chosen, beside: null })
  // A finished, fixed or lettered picture is not on a sheet: what is known of it is its draft's.
  const draft = current ?? tray.find((entry) => entry.final === id || entry.id === id) ?? kept
  const sheet = draft ? sheets.find((entry) => entry.id === draft.sheet) : undefined
  const finished = !current && !!draft // opened from the tray: the newest version of a picked picture

  // The size of the picture: as the page knows it, or as the file says once it is there.
  const size =
    loaded && loaded.id === id
      ? { width: loaded.width, height: loaded.height }
      : current?.id === id
        ? { width: current.width, height: current.height }
        : shownVersion
          ? { width: shownVersion.width, height: shownVersion.height }
          : null
  const times = tiled ? TILES : 1
  const fitted = (width: number, height: number) => (size ? Math.min(width / size.width / times, height / size.height / times, 1) : 1)
  // Two pictures share a strip of their bar; a picture alone has its bar floating under it.
  const fit = fitted(two ? (box.width - 1) / 2 : box.width, box.height - (two ? STRIP : hidden ? 0 : FLOAT))
  const scale = fit * lens.zoom
  // Nine of a large picture are small: they can be brought to the actual size all the same.
  const most = tiled ? Math.max(MAX_ZOOM, 2 / fit) : MAX_ZOOM
  /** One tile before the lens. A version of the same shape is laid just as large, so that the two show the same spot. */
  const tile = size ? { width: size.width * fit, height: size.height * fit } : null
  const tileOf = (other: string) => {
    if (!tiled) return undefined
    const own = list.find((version) => version.id === other) ?? find(other)
    if (!tile || !own?.width || !own.height) return tile
    const share = Math.min(tile.width / own.width, tile.height / own.height)
    return { width: own.width * share, height: own.height * share }
  }
  const one = Math.abs(scale - 1) < 0.005
  const of = size ? ` · ${size.width} × ${size.height}` : ''
  const scaleLine = `${one ? 100 : Math.round(scale * 100)}%${of}`
  /** One picture pixel on one pixel of the page; the middle of the view stays where it is. */
  const oneToOne = () => {
    const zoom = Math.min(most, Math.max(1, 1 / fit))
    // Of tiles, where four of them meet: that is what they are laid out for.
    if (tile && tiled && !lens.x && !lens.y) return setLens({ zoom, x: (tile.width * zoom) / 2, y: (tile.height * zoom) / 2 })
    if (zoom === 1) return setLens(START)
    setLens({ zoom, x: (lens.x * zoom) / lens.zoom, y: (lens.y * zoom) / lens.zoom })
  }

  const onWheel = (event: WheelEvent) => {
    const zoom = Math.min(most, Math.max(1, lens.zoom * Math.pow(1.0015, -event.deltaY)))
    // Back at the whole picture, it sits in the middle again.
    setLens(zoom === 1 ? START : { ...lens, zoom })
  }
  const onDown = (event: PointerEvent<HTMLDivElement>) => {
    press.current = { x: event.clientX, y: event.clientY }
    if (lens.zoom === 1 || (event.target as HTMLElement).closest('[data-panel]')) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX, y: event.clientY, lens }
  }
  const onMove = (event: PointerEvent) => {
    const from = drag.current
    if (from) setLens({ ...from.lens, x: from.lens.x + event.clientX - from.x, y: from.lens.y + event.clientY - from.y })
  }
  const onUp = () => {
    drag.current = null
  }

  const position = viewing.ids.length > 1 ? `${viewing.index + 1} / ${viewing.ids.length}` : ''
  const seed = seedOf(draft)
  // Its own time: a version made by Hires fix or Fix has another than its draft.
  const seconds = shownVersion?.took ?? (current?.id === id ? current.took : undefined)
  const took = seconds ? lasting(seconds) : ''
  const pick = () => current && void mark(current.id, { picked: !current.picked })
  const reject = () => current && void mark(current.id, { rejected: !current.rejected })
  const compare = () => view({ ...viewing, beside: viewing.beside === null ? id : null, before: null })
  // The tray's newest version is named so on its tag.
  const newest = tray.some((entry) => entry.final === id)
  const shownName = names[id] ? (newest ? t('{0} · the newest', names[id]) : names[id]) : newest ? t('The newest') : ''
  const oneButton = (
    <button
      type="button"
      onClick={oneToOne}
      title={t('Actual size')}
      className={cn(SMALL_OUTLINE, 'text-muted-foreground')}
    >
      1 : 1
    </button>
  )
  // In the bar, the words of M and C go first when the room is short, then "How it was made".
  const paired = !!beside || !!before
  const room = paired ? box.width / 2 : box.width
  const words = tight < 2 && room >= (paired ? 700 : 1000)
  const madeInBar = !paired && box.width >= 980

  // A picked picture and its versions can be edited in another program, and a file edited
  // elsewhere dropped on it comes back as its newest version.
  const editable = !!current?.picked || !!shownVersion
  const stage = (
    <div
      className="relative flex min-h-0 flex-1 gap-px bg-border"
      style={{ cursor: lens.zoom > 1 ? 'grab' : 'default', touchAction: 'none' }}
      onDragOver={(event) => {
        if (!editable || !event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.stopPropagation()
      }}
      onDrop={(event) => {
        const file = event.dataTransfer.files[0]
        if (!editable || !file) return
        // The page's own drop (reading a file) does not take it.
        event.preventDefault()
        event.stopPropagation()
        useStore.setState({ dragging: false })
        void useStore.getState().takeEdit(id, file)
      }}
      onWheel={onWheel}
      onClick={(event) => {
        // A click beside the picture closes the view, as the dark around a picture does
        // elsewhere; not on the picture, its buttons, a drag that panned, or two pictures side by side.
        const from = press.current
        const moved = !from || Math.hypot(event.clientX - from.x, event.clientY - from.y) > 4
        const target = event.target as HTMLElement
        if (event.detail > 1) return
        if (target instanceof HTMLCanvasElement && target.dataset.tiled && !moved && !paired && !onTiles(target, event.clientX, event.clientY)) return view(null)
        if (moved || paired || split || target.closest('img, canvas, video, button, a, input, [data-panel]')) return
        view(null)
      }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      {viewing.ids.length > 1 && !paired && (
        <>
          <button
            type="button"
            data-panel
            aria-label={t('The picture before')}
            title={t('Step through the pictures')}
            disabled={viewing.index === 0}
            onClick={() => view({ ...viewing, index: viewing.index - 1, before: null })}
            className={cn(STEP, 'left-3')}
          >
            <ChevronLeft className="size-5" aria-hidden />
          </button>
          <button
            type="button"
            data-panel
            aria-label={t('The picture after')}
            title={t('Step through the pictures')}
            disabled={viewing.index === viewing.ids.length - 1}
            onClick={() => view({ ...viewing, index: viewing.index + 1, before: null })}
            className={cn(STEP, 'right-3')}
          >
            <ChevronRight className="size-5" aria-hidden />
          </button>
        </>
      )}
      {split && before ? (
        <SplitView
          before={api.imageUrl(before, 'full')}
          after={api.imageUrl(id, 'full')}
          at={at}
          onAt={setAt}
          leftTag={t('Before · {0}', names[before])}
          rightTag={shownName}
          transform={`translate(${lens.x}px, ${lens.y}px) scale(${lens.zoom})`}
          tiles={tiled && tile ? {
            before: <Tiled id={before} url={api.imageUrl(before, 'full')} tile={tile} lens={lens} />,
            after: <Tiled id={id} url={api.imageUrl(id, 'full')} tile={tile} lens={lens} onSize={(width, height) => setLoaded({ id, width, height })} />,
            width: tile.width * TILES,
            height: tile.height * TILES,
          } : undefined}
        />
      ) : (
        <>
          {beside !== null && <Pane id={beside} lens={lens} tile={tileOf(beside)} />}
          {before && <Pane id={before} lens={lens} tile={tileOf(before)} tag={t('Before · {0}', names[before])} />}
          <Pane
            id={id}
            lens={lens}
            onSize={(width, height) => setLoaded({ id, width, height })}
            parts={pointing && !paired ? draft?.params.regions : null}
            tag={before ? shownName : undefined}
            tagAt="right"
            tile={tiled ? tile : undefined}
          />
        </>
      )}
    </div>
  )

  /** The check's chip in the bar: a click opens the section `The regions` where `How it was made` opens. */
  const chip = draft?.params.region_check && !paired && (
    <button
      type="button"
      title={t('The regions: how each region held')}
      onClick={() => (madeInBar ? setMade(true) : setMenu(true))}
      className="shrink-0 rounded-[11px] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
    >
      <RegionChip picture={draft} />
    </button>
  )

  /** The buttons of the bar: what can be done with the picture the keys act on. */
  const actions = (
    <span ref={bar} data-bar className={cn('ml-auto flex shrink-0 items-center gap-0.5', tight > 0 && '[&_kbd]:hidden')}>
      {current && (
        <>
          <button
            type="button"
            onClick={pick}
            aria-pressed={current.picked}
            title={current.picked ? t('Picked · press to take back') : t('Pick')}
            className={cn(CHIP, 'aria-pressed:bg-chosen aria-pressed:font-semibold aria-pressed:text-chosen-foreground [&[aria-pressed=true]:not(:disabled)_svg]:text-chosen-foreground')}
          >
            {current.picked && <Check className="size-3.5" strokeWidth={3} aria-hidden />}
            {current.picked ? t('Picked') : t('Pick')}
            <Key>P</Key>
          </button>
          <button type="button" onClick={reject} aria-pressed={current.rejected} title={`${current.rejected ? t('Rejected') : t('Reject')} (X)`} className={CHIP}>
            <X className="size-3.5" aria-hidden />
            {current.rejected ? t('Rejected') : t('Reject')}
            <Key>X</Key>
          </button>
          <button type="button" onClick={() => void moreLike(current.id)} title={t('More like this')} aria-label={t('More like this')} className={CHIP}>
            <Sparkles className="size-3.5" aria-hidden />
            {words && t('More like this')}
            <Key>M</Key>
          </button>
          <button type="button" onClick={() => void useStore.getState().sendTo(current.id, 'fix')} title={t('Send to Fix (F)')} className={CHIP}>
            <Wand2 className="size-3.5" aria-hidden />
            {t('Fix')}
            <Key>F</Key>
          </button>
        </>
      )}
      <button type="button" onClick={compare} title={beside ? t('Stop comparing') : t('Keep beside the next ones')} aria-label={beside ? t('Stop comparing') : t('Keep beside')} className={CHIP}>
        <Columns2 className="size-3.5" aria-hidden />
        {(words || finished) && (beside ? t('Stop comparing') : t('Keep beside'))}
        <Key>C</Key>
      </button>
      {firstBefore && (
        <button
          type="button"
          onClick={toggleBefore}
          aria-pressed={!!before}
          title={before ? t('Remove the previous version') : t('Put the version before beside it')}
          className={CHIP}
        >
          <History className="size-3.5" aria-hidden />
          {t('Before')}
          <Key>B</Key>
        </button>
      )}
      {(tiled || !!draft?.params.seamless) && (
        <button type="button" onClick={switchTiled} aria-pressed={tiled} title={tiled ? t('Show the picture once again (T)') : t('Lay the picture 3 × 3, to see whether its edges meet (T)')} aria-label={t('Tiled 3 × 3')} className={cn(CHIP, 'aria-pressed:bg-selected aria-pressed:text-selected-foreground')}>
          <Grid3x3 className="size-3.5" aria-hidden />
          3 × 3
          <Key>T</Key>
        </button>
      )}
      <button type="button" onClick={() => saveShown(id)} aria-disabled={earlyShown(id) || undefined} title={earlyShown(id) ? earlyWords() : t('Download as PNG with its settings (Ctrl+S)')} aria-label={t('Download')} className={cn(CHIP, 'aria-disabled:text-disabled-foreground')}>
        <Download className="size-3.5" aria-hidden />
        {words && t('Download')}
      </button>
      <button type="button" onClick={() => openExport([id])} title={t('Export with options')} aria-label={t('Export…')} className={CHIP}>
        <FileOutput className="size-3.5" aria-hidden />
        {words && t('Export…')}
      </button>
      {draft && madeInBar && (
        <div ref={madeInside} className="flex">
          <button type="button" aria-expanded={made} onClick={() => setMade(!made)} className={cn(CHIP, made && 'bg-accent')}>
            {t('How it was made')}</button>
          {made && (
            <div
              role="dialog"
              aria-label={t('How it was made')}
              className="nx-rise scroll-thin absolute bottom-full right-2 z-10 mb-2 flex max-h-[calc(100vh-80px)] w-[320px] flex-col gap-4 overflow-y-auto rounded-lg border bg-card p-4 shadow-lg"
            >
              <RegionsSection picture={draft} onPoint={setPointing} />
              <Made picture={draft} sheet={sheet} finished={finishedVersion} shown={id} />
            </div>
          )}
        </div>
      )}
      {(current || shownVersion || (draft && !madeInBar)) && (
        <div ref={menuInside} className="flex">
          <button type="button" aria-label={t('More')} aria-expanded={menu} title={t('More')} onClick={() => setMenu(!menu)} className={cn(CHIP, 'tracking-widest', menu && 'bg-accent')}>
            ···
          </button>
          {menu && (
            <div role="menu" className="scroll-thin absolute bottom-full right-2 z-10 mb-2 flex max-h-[calc(100vh-80px)] w-[320px] flex-col gap-0.5 overflow-y-auto rounded-lg border bg-card p-2 shadow-lg">
              {current && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className={ROW}
                    title={t('Save as recipe')}
                    onClick={() => {
                      setMenu(false)
                      void recipeFrom(current.id, draft?.params.merge)
                    }}
                  >
                    {t('Save as a recipe')}</button>
                  <button
                    type="button"
                    role="menuitem"
                    className={ROW}
                    title={t('Use as reference')}
                    onClick={() => {
                      setMenu(false)
                      void referenceFrom(id)
                    }}
                  >
                    {t('Use as a reference')}</button>
                  <CardPictureAction id={id} cards={draft?.params.cards ?? []} menu onDone={() => setMenu(false)} />
                  {tagger && (
                    <button
                      type="button"
                      role="menuitem"
                      className={ROW}
                      title={t("Read its booru tags and add them to the end of the prompt")}
                      onClick={() => {
                        setMenu(false)
                        void putTags({ id })
                      }}
                    >
                      {t('Add its tags to the prompt')}</button>
                  )}
                  {captioner && (
                    <button
                      type="button"
                      role="menuitem"
                      className={ROW}
                      title={t("Describe it in sentences and add them to the end of the prompt")}
                      onClick={() => {
                        setMenu(false)
                        void putDescription({ id })
                      }}
                    >
                      {t('Add its description to the prompt')}</button>
                  )}
                </>
              )}
              {editable && <EditElsewhere id={id} row={ROW} onDone={() => setMenu(false)} />}
              {editable && <Cutout id={id} row={ROW} onDone={() => setMenu(false)} />}
              {editable && <Mockup id={id} row={ROW} onDone={() => setMenu(false)} />}
              <button type="button" role="menuitemcheckbox" aria-checked={tiled} className={cn(ROW, 'justify-between')}
                title={t('Lay the picture 3 × 3, to see whether its edges meet (T)')}
                onClick={() => {
                  setMenu(false)
                  switchTiled()
                }}
              >
                <span className="flex items-center gap-2">{tiled && <Check className="size-3.5" strokeWidth={3} aria-hidden />}{t('Tiled 3 × 3')}</span>
                <span className="text-xs text-muted-foreground">T</span></button>
              {draft?.params.seamless === 'across' && (
                <button
                  type="button"
                  onClick={() => {
                    setMenu(false)
                    setRound(true)
                  }}
                  title={t('Look round in 360°')}
                  className={ROW}
                >
                  {t('Look round in 360°')}</button>
              )}
              {(current || shownVersion) && !earlyShown(id) && (
                <>
                  <button type="button" role="menuitem" className={cn(ROW, 'flex items-center justify-between')}
                    onClick={() => {
                      setMenu(false)
                      copyShown(id)
                    }}
                  >
                    {t('Copy picture')}
                    <span className="text-xs text-muted-foreground">{t('Ctrl+C')}</span></button>
                  {canShow() && (
                    <button type="button" role="menuitem" className={ROW}
                      onClick={() => {
                        setMenu(false)
                        showPicture(id)
                      }}
                    >
                      {t('Show in folder')}</button>
                  )}
                </>
              )}
              {(current || shownVersion) && <span aria-hidden className="mx-1 my-1 h-px shrink-0 bg-border" />}
              {(current || shownVersion) && (
                <button type="button" role="menuitem" title={t('Delete key does the same')} className={cn(ROW, 'flex items-center gap-2 text-destructive')}
                  onClick={() => {
                    setMenu(false)
                    deleteShown(id)
                  }}
                >
                  <Trash2 className="size-4" aria-hidden />
                  {t('Delete')}</button>
              )}
              {draft && !madeInBar && (
                <div className={cn('flex flex-col gap-4 p-2', current && 'mt-1 border-t pt-3')}>
                  <RegionsSection picture={draft} onPoint={setPointing} />
                  <Made picture={draft} sheet={sheet} finished={finishedVersion} shown={id} />
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <span aria-hidden className="mx-1 h-5 w-px bg-divider" />
      <button type="button" onClick={() => view(null)} className={CHIP}>
        {t('Close')}
        <Key>{t('Esc')}</Key>
      </button>
    </span>
  )

  return (
    <div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={t('Picture, large')}
      tabIndex={-1}
      onKeyDown={keepFocus}
      className="nx-enter absolute inset-0 z-30 flex flex-col bg-canvas outline-none"
      onMouseDownCapture={(event) => {
        if (event.detail < 2) opening.current = false
      }}
      onClickCapture={(event) => {
        if (!opening.current || event.detail < 2) return
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      {stage}
      {hidden && (
        <button
          type="button"
          data-panel
          onClick={() => setBare(false)}
          aria-label={t('Show the bar')}
          title={t('Show the bar (H)')}
          className="absolute bottom-2 left-1/2 z-10 flex size-8 -translate-x-1/2 items-center justify-center rounded-md bg-card/70 text-muted-foreground opacity-40 outline-none hover:opacity-100 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
        >
          <Eye className="size-4" aria-hidden />
        </button>
      )}
      <div data-panel hidden={hidden} className={cn('relative shrink-0 text-sm', !hidden && 'flex', paired ? 'h-10 bg-card' : 'h-16 bg-canvas')}>
        {before ? (
          <>
            <div ref={choosingInside} className="flex min-w-0 flex-1 items-center gap-2 border-r px-3">
              <span className="shrink-0 text-2xs text-muted-foreground">{t('Before')}</span>
              <VersionMenu list={list} names={names} shown={id} chosen={before} open={choosing} setOpen={setChoosing} onChoose={chooseBefore} />
              <span role="group" aria-label={t('How the two are shown')} className="flex shrink-0 items-center gap-1">
                <span className="flex rounded-md border border-input p-0.5">
                  {(['side', 'split'] as const).map((item) => {
                    const on = item === 'split' ? split : !split
                    return (
                      <button
                        key={item}
                        type="button"
                        aria-pressed={on}
                        disabled={item === 'split' && !fits}
                        title={item === 'split' && !fits ? t('Split needs two pictures of the same aspect ratio') : undefined}
                        onClick={() => !on && switchMode()}
                        className={cn(
                          'flex h-6 items-center rounded-[4px] px-2 text-xs disabled:cursor-not-allowed disabled:text-disabled-foreground',
                          FOCUS,
                          on ? 'bg-selected font-semibold text-selected-foreground' : 'text-muted-foreground enabled:hover:bg-accent enabled:hover:text-foreground',
                        )}
                      >
                        {item === 'split' ? t('Split') : t('Side by side')}
                      </button>
                    )
                  })}
                </span>
                <Key>S</Key>
              </span>
              <span className="ml-auto min-w-0 truncate text-xs tabular-nums text-muted-foreground">
                {lens.zoom === 1 ? t('fits the window, {0}%', Math.round(scale * 100)) : one ? '1 : 1' : `${Math.round(scale * 100)}%`}
              </span>
              {oneButton}
            </div>
            <div className="flex min-w-0 flex-1 items-center gap-3 px-3">
              <span className="shrink-0 font-semibold">{names[id] ?? (finished ? t('Hires fix') : position)}</span>
              <span className="min-w-0 truncate text-xs tabular-nums text-muted-foreground">
                {seed && t('seed {0}', seed)}
                {took && ` · ${took}`}
                {of && ` · ${size?.width} × ${size?.height}`}
              </span>
              {/* Its state is the first of the actions: no second chip saying it. */}
              {actions}
            </div>
          </>
        ) : beside ? (
          <>
            <div className="flex min-w-0 flex-1 items-center gap-3 border-r px-3">
              <span className="shrink-0 font-semibold">{finished ? t('Draft') : t('Kept')}</span>
              {seedOf(kept) && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{t('seed')}{' '}{seedOf(kept)}</span>}
              <State picture={kept} small />
              <span className="ml-auto min-w-0 truncate text-xs tabular-nums text-muted-foreground">
                {t('Both halves zoom and move together ·')}{' '}{lens.zoom === 1 ? t('fits the window, {0}%', Math.round(scale * 100)) : one ? '1 : 1' : `${Math.round(scale * 100)}%`}
              </span>
              {oneButton}
            </div>
            <div className="flex min-w-0 flex-1 items-center gap-3 px-3">
              <span className="shrink-0 font-semibold tabular-nums">{finished ? t('Hires fix') : position}</span>
              <span className="min-w-0 truncate text-xs tabular-nums text-muted-foreground">
                {seed && t('seed {0}', seed)}
                {took && ` · ${took}`}
                {finished ? of && ` · ${size?.width} × ${size?.height}` : t(' · shortcuts apply to this one')}
              </span>
              {/* Its state is the first of the actions: no second chip saying it. */}
              {actions}
            </div>
          </>
        ) : (
          // A picture alone: one bar floating centred under it, its state the first button.
          <div className="flex min-w-0 flex-1 items-center justify-center px-3">
            <div className="relative flex h-11 min-w-0 max-w-full items-center gap-2 rounded-panel border bg-popover px-2 shadow-elevation-3">
              {position && <span className="shrink-0 pl-1 text-xs font-semibold tabular-nums">{position}</span>}
              {seed && <SeedCopy key={seed} seed={seed} />}
              {took && <span data-took title={t('How long it took to make')} className="shrink-0 text-xs tabular-nums text-muted-foreground">{took}</span>}
              <span title={t('Wheel zooms, drag moves, 0 resets')} className="min-w-0 truncate text-xs tabular-nums text-muted-foreground">{scaleLine}</span>
              {oneButton}
              {chip}
              <span aria-hidden className="h-5 w-px shrink-0 bg-divider" />
              {actions}
              <button type="button" onClick={() => setBare(true)} aria-label={t('Hide the bar')} title={t('Hide the bar: H shows it again')} className={CHIP}>
                <EyeOff className="size-3.5" aria-hidden />
                <Key>H</Key>
              </button>
            </div>
          </div>
        )}
      </div>
      {round && <PanoramaView url={api.imageUrl(id, 'full')} onClose={() => setRound(false)} />}
    </div>
  )
}
