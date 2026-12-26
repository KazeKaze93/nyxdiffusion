import { useEffect, useRef, useState, type ReactNode } from 'react'
import { areaOf, objectsOf, objectToCome, ownEffect, type LetterObject } from '../objects'
import { chosenKey, useStore, worded } from '../store'
import { Button, Icon, IconButton } from './controls'
import { ObjectPanel } from './ObjectPanel'
import { RowText } from './TextBox'
import { InsertLine, useOrdering, type Ordering } from '@/lib/ordering'
import { t } from '@/lib/i18n'


const SHAPES: Record<LetterObject['kind'] | 'text' | 'painted' | 'box', ReactNode> = {
  bubble: <path d="M8 2.5c3.300 0 5.800 2 5.800 4.500s-2.500 4.500-5.800 4.500c-.6 0-1.200-.1-1.700-.2L3.400 13.500l.7-2.900C2.900 9.800 2.200 8.500 2.200 7c0-2.500 2.500-4.500 5.800-4.500z" />,
  caption: <path d="M3 4h10M3 8h10M3 12h6" />,
  sfx: <path d="M8 1.500l1.600 3.700 3.900-1.200-1.700 3.700 3 2.600-3.900.7.100 3.900L8 12.300l-3 2.600.1-3.900-3.900-.7 3-2.600L2.500 4l3.900 1.200z" />,
  text: <path d="M3.500 4V3h9v1M8 3v10M6.500 13h3" />,
  painted: <path d="M10.500 2.500l3 3-5.600 5.600-3-3zM4.600 9.200c-1.600.5-2.200 2-2.200 4.200 2.200 0 3.800-.5 4.300-2.100" />,
  box: <rect x="2.500" y="4" width="11" height="8" rx="1" />,
  area: <rect x="2.500" y="4" width="11" height="8" rx="1" />,
}

function shapeOf({ kind, region }: LetterObject) {
  if (!region) return SHAPES[kind]
  if (region.kind === 'text') return region.fill === 'none' ? SHAPES.text : SHAPES.bubble
  if (region.kind === 'sfx' || region.kind === 'mark') return SHAPES.sfx
  return region.kind === 'voice' || region.kind === 'card' || region.kind === 'narration' ? SHAPES.box : SHAPES.painted
}

const EYE = (
  <>
    <path d="M1.500 8s2.500-4.500 6.500-4.500S14.500 8 14.500 8 12 12.500 8 12.500 1.500 8 1.500 8z" />
    <circle cx="8" cy="8" r="2" />
  </>
)
const LOCK = (
  <>
    <rect x="3.500" y="7" width="9" height="6.500" rx="1" />
    <path d="M5.500 7V5a2.500 2.500 0 0 1 5 0v2" />
  </>
)

/** One object: what it is, its text to type in, lock and hide; its settings under it while it is picked. */
function Row({ object, index, count, chosen, fresh, ordering }: { object: LetterObject; index: number; count: number; chosen: boolean; fresh?: boolean; ordering: Ordering }) {
  const row = useRef<HTMLLIElement>(null)
  // Picked on the picture: its row is brought into sight.
  useEffect(() => {
    if (chosen) row.current?.scrollIntoView({ block: 'nearest' })
  }, [chosen])
  const [naming, setNaming] = useState<string | null>(null)
  const { choose, setFlag, setHover } = useStore.getState()
  const id = areaOf(object.key)
  const label = object.label || t('No text')
  const named = () => {
    // The name of an object is its text; a name of its own goes when it is emptied.
    // Left as it was, it goes on following the text.
    if (naming !== null && naming.trim() !== object.label) setFlag(object.key, { name: naming.trim() || undefined })
    setNaming(null)
  }
  return (
    <li
      ref={row}
      aria-label={label}
      className={`relative border-b border-cl-border ${chosen ? 'bg-cl-raised/60 shadow-[inset_3px_0_0_hsl(var(--chosen))]' : ''} ${ordering.dragged === index ? 'opacity-40' : ''}`}
      {...ordering.item(index)}
      onPointerEnter={() => setHover(id)}
      onPointerLeave={() => setHover(null)}
    >
      <InsertLine side={ordering.side(index)} axis="y" />
      <div className="flex min-h-9 items-start gap-1 px-2 py-1">
        {naming === null ? (
          <button
            type="button"
            aria-pressed={chosen}
            aria-label={`${object.sort}: ${label}`}
            title={id ? t('Double-click to rename, drag to change the order') : t('Double-click to rename')}
            {...ordering.handle(index, label, 'li')}
            draggable={id !== null}
            onClick={() => choose(object.key)}
            onDoubleClick={() => setNaming(object.label)}
            onKeyDown={(event) => {
              if (event.key === 'F2') setNaming(object.label)
              else ordering.keys(index, count)(event)
            }}
            className={`flex h-7 w-24 xl:w-28 shrink-0 items-center gap-1.5 rounded px-1 text-left text-xs outline-none hover:bg-cl-raised focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring ${object.hidden ? 'text-cl-muted' : 'text-cl-text'}`}
          >
            <span className="shrink-0 text-cl-muted">
              <Icon size={14}>{shapeOf(object)}</Icon>
            </span>
            <span className="min-w-0 truncate">{object.name || object.sort}</span>
          </button>
        ) : (
          <input
            autoFocus
            aria-label={t('Name')}
            value={naming}
            onFocus={(event) => event.target.select()}
            onChange={(event) => setNaming(event.target.value)}
            onBlur={named}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === 'Enter') named()
              if (event.key === 'Escape') setNaming(null)
            }}
            className="h-7 w-24 xl:w-28 shrink-0 rounded border border-cl-accent bg-cl-raised px-1.5 text-xs text-cl-text outline-none"
          />
        )}
        {object.region && !worded(object.region) ? (
          <span className="min-w-0 flex-1" />
        ) : (
          <RowText id={object.key} sort={object.sort} chosen={chosen} dim={object.hidden} autoFocus={fresh} />
        )}
        {!fresh && (
          <span className="flex h-7 shrink-0 items-center">
            <IconButton small active={object.locked} label={object.locked ? t('Unlock {0}', label) : t('Lock {0}', label)} onClick={() => setFlag(object.key, { locked: !object.locked })}>
              <Icon size={14}>{LOCK}</Icon>
            </IconButton>
            <IconButton small active={object.hidden} label={object.hidden ? t('Show {0}', label) : t('Hide {0}', label)} onClick={() => setFlag(object.key, { hidden: !object.hidden })}>
              <Icon size={14}>
                {EYE}
                {object.hidden && <path d="M2.5 13.5l11-11" />}
              </Icon>
            </IconButton>
          </span>
        )}
      </div>
      {chosen && (
        <div className="border-t border-cl-border bg-cl-bg/40 px-3 pb-3 pt-1">
          <ObjectPanel />
        </div>
      )}
    </li>
  )
}

/** Everything that stands on the picture as a table, the front one first: the text is typed in
 * the row, and the settings of the one picked unfold under it. */
export function ObjectList() {
  const slot = useStore((state) => state.slots[state.source])
  const text = useStore((state) => state.text)
  const spill = useStore((state) => Boolean(state.settings.spill))
  const chosen = useStore(chosenKey)
  const { setTool, choose, orderRegion } = useStore.getState()
  const drawn = slot ? objectsOf(slot, text, spill) : []
  const coming = chosen && !drawn.some((object) => object.key === chosen) ? objectToCome(chosen) : null
  // The caption stands behind the effects; a new effect in front of all.
  const at = coming?.kind === 'caption' ? drawn.filter((object) => object.kind === 'sfx').length : 0
  const objects = coming ? [...drawn.slice(0, at), coming, ...drawn.slice(at)] : drawn
  // The front one is first here and last among the areas. Only an area trades places, and with areas.
  const place = (index: number) => slot?.regions.findIndex((region) => region === objects[index]?.region) ?? -1
  const ordering = useOrdering({
    axis: 'y',
    may: (from, to) => place(from) >= 0 && place(to) >= 0,
    onMove: (from, to) => {
      const id = areaOf(objects[from].key)
      if (id) orderRegion(id, place(to))
    },
  })
  if (!slot) return null
  const effects = slot.items.filter(ownEffect).length
  return (
    <section aria-labelledby="cl-objects">
      <div className="flex min-h-10 flex-wrap items-center gap-1 border-b border-cl-border px-3 py-1">
        <h2 id="cl-objects" className="mr-auto text-sm font-semibold text-cl-text">{t('Objects')}</h2>
        <Button variant="quiet" onClick={() => setTool('bubble')} title={t('Drag on the image where the bubble goes, or just click.')}>
          {t('+ Bubble')}
        </Button>
        <Button variant="quiet" onClick={() => choose('caption')} title={t('Text on the art, outside the bubbles.')}>
          {t('+ Caption')}
        </Button>
        <Button variant="quiet" onClick={() => choose(`sfx:${effects}`)} title={t('A loud word drawn on the art: SLAP, BOOM')}>
          {t('+ Effect')}
        </Button>
      </div>
      {objects.length > 0 ? (
        <ul aria-label={t('Objects')} {...ordering.list}>
          {objects.map((object, index) => (
            <Row
              index={index}
              count={objects.length}
              key={object.key}
              object={object}
              chosen={object.key === chosen}
              fresh={object === coming}
              ordering={ordering}
            />
          ))}
        </ul>
      ) : (
        <p className="p-3 text-xs leading-snug text-cl-muted">{t('Nothing here yet: no bubbles were found in the picture. Add one.')}</p>
      )}
    </section>
  )
}
