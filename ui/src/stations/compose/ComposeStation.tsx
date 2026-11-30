import { useEffect, useRef, useState } from 'react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { FIELD, Labeled } from '@/components/Sheet'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Card, CardRef, Composed, Pack } from '@/types'

import { ChosenReferences, ReferenceGrid } from './References'

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/60'
const ROW = 'flex w-full items-baseline gap-2 rounded px-2 py-1 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

/** In place of a pack's file name: the reference pictures are shown instead of cards. */
const REFERENCES = '\u0000references'

const same = (a: CardRef, b: CardRef) => a.source === b.source && a.name === b.name
/** A pack is called by its file, without what every pack's file has. */
const packName = (source: string) => source.replace(/\.csv$/i, '').replace(/^styles[_-]?/i, '') || source

/** Which packs and categories there are; a pack unfolds into its categories when chosen. */
function PackList({
  packs,
  total,
  references,
  source,
  category,
  choose,
}: {
  packs: Pack[]
  total: number
  references: number
  source: string
  category: string
  choose: (source: string, category: string) => void
}) {
  const row = (label: string, count: number, on: boolean, onClick: () => void, inner = false) => (
    <button
      key={`${inner ? 'c' : 'p'}:${label}`}
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(ROW, inner && 'pl-5', on ? 'bg-primary/15 text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}
    >
      <span className="min-w-0 flex-1 truncate" title={label}>
        {label}
      </span>
      <span className="shrink-0 tabular-nums opacity-70">{count}</span>
    </button>
  )
  return (
    <nav aria-label="Packs of cards" className="scroll-thin flex w-52 shrink-0 flex-col gap-0.5 overflow-y-auto border-r bg-card p-2">
      {row('Reference pictures', references, source === REFERENCES, () => choose(REFERENCES, ''))}
      <hr className="my-1" />
      {row('All packs', total, source === '', () => choose('', ''))}
      {packs.map((pack) => (
        <div key={pack.source} className="flex flex-col gap-0.5">
          {row(packName(pack.source), pack.count, source === pack.source && category === '', () => choose(pack.source, ''))}
          {source === pack.source &&
            pack.categories.map((entry) =>
              row(entry.name, entry.count, category === entry.name, () => choose(pack.source, entry.name), true),
            )}
        </div>
      ))}
    </nav>
  )
}

function CardTile({ card, chosen, toggle }: { card: Card; chosen: boolean; toggle: () => void }) {
  const holdsBack = !card.prompt && !!card.negative
  return (
    <button
      type="button"
      aria-pressed={chosen}
      title={[card.prompt && `Adds: ${card.prompt}`, card.negative && `Holds back: ${card.negative}`].filter(Boolean).join('\n\n')}
      onClick={toggle}
      className={cn(
        'flex min-h-[76px] flex-col gap-1 rounded-md border bg-card p-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
        chosen ? 'border-chosen ring-1 ring-chosen' : 'hover:border-input hover:bg-accent/40',
      )}
    >
      <span className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{card.title}</span>
        {chosen && <span className="shrink-0 text-[11px] text-chosen">chosen</span>}
      </span>
      <span className="truncate text-[11px] text-muted-foreground">
        {card.category} · {packName(card.source)}
        {holdsBack ? ' · only holds back' : ''}
      </span>
      {(card.description || card.prompt) && (
        <span className="line-clamp-2 text-xs leading-snug text-muted-foreground">{card.description || card.prompt}</span>
      )}
    </button>
  )
}

/** The Compose station: the request put together from cards, with the text as the other way in. */
export function ComposeStation() {
  const request = useStore((state) => state.request)
  const { setRequest, toggleCard, makeSheet, goTo } = useStore.getState()
  const [packs, setPacks] = useState<Pack[] | null>(null)
  const [total, setTotal] = useState(0)
  const [source, setSource] = useState('')
  const [category, setCategory] = useState('')
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<{ total: number; cards: Card[] }>({ total: 0, cards: [] })
  const [composed, setComposed] = useState<Composed | null>(null)
  const [failed, setFailed] = useState('')
  const asked = useRef(0)
  const refCount = useStore((state) => state.refCards.length)

  useEffect(() => {
    void useStore.getState().loadReferences()
    api
      .cards()
      .then((answer) => {
        setPacks(answer.packs)
        setTotal(answer.total)
      })
      .catch((error: Error) => setFailed(error.message))
  }, [])

  // The cards shown follow the pack, the category and the search, a moment after the last change.
  useEffect(() => {
    const mine = ++asked.current
    if (source === REFERENCES) return
    const timer = window.setTimeout(() => {
      api
        .findCards(source, category, query, 0)
        .then((answer) => {
          if (mine === asked.current) setFound({ total: answer.total, cards: answer.cards })
        })
        .catch((error: Error) => setFailed(error.message))
    }, 180)
    return () => window.clearTimeout(timer)
  }, [source, category, query])

  const more = () => {
    const mine = asked.current
    void api.findCards(source, category, query, found.cards.length).then((answer) => {
      if (mine === asked.current) setFound((now) => ({ total: answer.total, cards: [...now.cards, ...answer.cards] }))
    })
  }

  // What the text and the cards give together, shown before a sheet is asked for.
  const prompt = request?.prompt ?? ''
  const negative = request?.negative ?? ''
  const cards = request?.cards ?? []
  const cardsKey = cards.map((card) => `${card.source}\n${card.name}`).join('\n\n')
  useEffect(() => {
    const timer = window.setTimeout(() => {
      api
        .compose(prompt, negative, cards)
        .then(setComposed)
        .catch((error: Error) => setFailed(error.message))
    }, 220)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prompt, negative, cardsKey])

  if (!request) return null
  const title = (card: CardRef) => composed?.used.find((entry) => same(entry, card))
  const ready = !!composed?.prompt.trim()

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {packs && (
        <PackList
          packs={packs}
          total={total}
          references={refCount}
          source={source}
          category={category}
          choose={(nextSource, nextCategory) => {
            setSource(nextSource)
            setCategory(nextCategory)
          }}
        />
      )}
      <main className="flex min-w-0 flex-1 flex-col">
        {failed && (
          <p role="alert" className="shrink-0 border-b bg-destructive/15 px-4 py-1.5 text-xs text-destructive">
            {failed}
          </p>
        )}
        {source === REFERENCES ? (
          <ReferenceGrid />
        ) : packs && packs.length === 0 ? (
          <div className="m-auto max-w-md p-8 text-center text-sm text-muted-foreground">
            <p className="text-foreground">No packs of cards found.</p>
            <p className="mt-2">
              A pack is a styles CSV file. Put packs into the <code>styles</code> folder of NyxxWorks, or beside the host&apos;s own{' '}
              <code>styles.csv</code>, and open this station again. The text on the right works without them.
            </p>
          </div>
        ) : (
          <>
            <div className="flex shrink-0 items-center gap-3 border-b px-4 py-2">
              <input
                type="search"
                aria-label="Find a card"
                className={cn(FIELD, 'max-w-sm')}
                value={query}
                placeholder="Find a card by its name, its description or its tags"
                spellCheck={false}
                onChange={(event) => setQuery(event.target.value)}
              />
              <span className="text-xs text-muted-foreground tabular-nums">
                {found.total} {found.total === 1 ? 'card' : 'cards'}
              </span>
            </div>
            <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-4">
              {packs && found.total === 0 ? (
                <p className="p-8 text-center text-sm text-muted-foreground">No card matches. Try fewer words or another pack.</p>
              ) : (
                <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))' }}>
                  {found.cards.map((card) => (
                    <CardTile
                      key={`${card.source}\n${card.name}`}
                      card={card}
                      chosen={cards.some((entry) => same(entry, card))}
                      toggle={() => toggleCard(card)}
                    />
                  ))}
                </div>
              )}
              {found.cards.length < found.total && (
                <div className="mt-3 flex justify-center">
                  <Button variant="outline" size="sm" onClick={more}>
                    Show more ({found.total - found.cards.length} left)
                  </Button>
                </div>
              )}
            </div>
          </>
        )}
      </main>
      <aside className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-l bg-card p-3">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline gap-2 text-xs text-muted-foreground">
            <span>Chosen cards</span>
            <span className="tabular-nums text-foreground">{cards.length}</span>
            {cards.length > 0 && (
              <button type="button" className="ml-auto hover:text-foreground hover:underline" onClick={() => setRequest({ cards: [] })}>
                Take all out
              </button>
            )}
          </div>
          {cards.length === 0 ? (
            <p className="text-xs leading-snug text-muted-foreground">None yet. Click a card to put it into the request; click it again to take it out.</p>
          ) : (
            <ul className="flex flex-wrap gap-1">
              {cards.map((card) => {
                const known = title(card)
                return (
                  <li key={`${card.source}\n${card.name}`}>
                    <button
                      type="button"
                      aria-label={`Take out ${known?.title ?? card.name}`}
                      title={`${known?.category ?? ''} · ${packName(card.source)}. Click to take out.`}
                      onClick={() => toggleCard(card)}
                      className="flex max-w-full items-center gap-1 rounded-full border border-chosen/60 bg-chosen/10 px-2 py-0.5 text-xs outline-none hover:bg-chosen/20 focus-visible:ring-2 focus-visible:ring-ring/60"
                    >
                      <span className="truncate">{known?.title ?? card.name}</span>
                      <span aria-hidden className="text-muted-foreground">
                        ×
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
        <ChosenReferences />
        <Labeled label="Your own words" hint="Go before the cards. Everything can be written here with no cards at all.">
          {(id) => (
            <textarea
              id={id}
              rows={4}
              className={AREA}
              value={request.prompt}
              spellCheck={false}
              placeholder="What the cards do not say: who, how many, what is happening"
              onChange={(event) => setRequest({ prompt: event.target.value })}
            />
          )}
        </Labeled>
        <Labeled label="Negative prompt">
          {(id) => (
            <textarea
              id={id}
              rows={2}
              className={AREA}
              value={request.negative}
              spellCheck={false}
              onChange={(event) => setRequest({ negative: event.target.value })}
            />
          )}
        </Labeled>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">The prompt as it will be</span>
          <p className="scroll-thin max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-secondary px-2 py-1.5 text-xs leading-snug">
            {composed?.prompt || <span className="text-muted-foreground">Nothing yet.</span>}
          </p>
          {composed?.negative && (
            <>
              <span className="mt-1 text-xs text-muted-foreground">Held back</span>
              <p className="scroll-thin max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-secondary px-2 py-1.5 text-xs leading-snug">
                {composed.negative}
              </p>
            </>
          )}
          {composed && composed.dropped.length > 0 && (
            <p className="text-[11px] leading-snug text-muted-foreground">
              Left out of the negative because the prompt asks for them: {composed.dropped.join(', ')}
            </p>
          )}
        </div>
        <Button
          disabled={!ready}
          onClick={() => {
            void makeSheet()
            goTo('pick')
          }}
          title="Makes the sheet and goes to Pick"
        >
          Make a sheet of {request.count}
        </Button>
        <p className="text-[11px] leading-snug text-muted-foreground">
          The model, the size, the steps and how many pictures are on Pick. Tags said twice are said once.
        </p>
      </aside>
    </div>
  )
}
