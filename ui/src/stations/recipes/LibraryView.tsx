import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useFamilies } from '@/lib/families'
import { NO_BASE } from '@/lib/loras'
import { Popover } from 'radix-ui'
import { Check, ChevronDown, FileSearch, Layers, Library, SlidersHorizontal, Trash2, X } from 'lucide-react'

import { api } from '@/api'
import { MoreOnScroll } from '@/components/ui/more'
import { NearTiles, useNear } from '@/components/ui/near'
import { Button, SMALL_OUTLINE } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty'
import { ExportDialog } from '@/components/ExportDialog'
import { Field, Input, Select, TileSizes, ToggleGroup } from '@/components/ui/controls'
import { ClearFilter, DateRangeChip, dayKey, FilterChip } from '@/components/ui/filter'
import { CAPTION_FIELDS, captionOf, seedOf, type CaptionField } from '@/lib/captions'
import { cn } from '@/lib/utils'
import { SearchField } from '@/components/ui/search'
import { storedLanguage, t } from '@/lib/i18n'
import { withMore } from '@/components/PicturePicker'
import { arrive } from '@/lib/motion'
import { useWatching } from '@/lib/watching'
import { deletePictures } from '@/lib/deletePictures'
import { useMade } from '@/lib/deleteMade'
import { menuOf } from '@/components/PictureMenu'
import { fail, useStore } from '@/store'
import type { LibraryFound, LibraryQuery } from '@/types'
import { TILE_WIDTH, TILES, useLibraryLook } from './libraryLook'
import { ReadAnew, useReadAnew } from './ReadAnew'

type Found = LibraryFound['pictures'][number]
type Mark = NonNullable<LibraryQuery['mark']>

const MARKS: { value: Mark | 'all'; label: string; hint: string }[] = [
  { value: 'all', label: t('All'), hint: t('Picked, rejected and not marked') },
  { value: 'picked', label: t('Picked'), hint: t('Only picked pictures') },
  { value: 'rejected', label: t('Rejected'), hint: t('Only rejected pictures') },
  { value: 'unmarked', label: t('Not marked'), hint: t('Neither picked nor rejected') },
]
const SORTS = [
  { value: 'newest', label: t('Newest first') },
  { value: 'oldest', label: t('Oldest first') },
  { value: 'edited', label: t('Last edited') },
  { value: 'model', label: t('By checkpoint') },
  { value: 'resolution', label: t('By resolution') },
  { value: 'size', label: t('By file size') },
]
const GROUPS = [
  { value: 'none', label: t('No groups') },
  { value: 'day', label: t('By day') },
  { value: 'batch', label: t('By batch') },
]
export const SOURCE_WORDS: Record<string, string> = { sheet: t('Generate'), plot: 'X/Y/Z plot', similar: t('Similar'), imported: t('Imported'), watched: t('Watched folder'), here: t('Made here') }
const SHAPES: Record<string, string> = { portrait: t('Portrait'), landscape: t('Landscape'), square: t('Square') }
const STAGES: Record<string, string> = { draft: t('Draft only'), finished: t('Hires fix done'), fixed: t('Edited') }

/** The time of day a picture was made at, in the order of the day. */
export const TIMES: Record<string, string> = { morning: t('Morning'), day: t('Daytime'), evening: t('Evening'), night: t('Night') }

/** The filters beyond the first row, each with its name; the value as it is said. */
type MoreKey = 'shape' | 'size' | 'stage' | 'source' | 'sampler' | 'scheduler' | 'steps' | 'cfg' | 'seed' | 'time'
const MORE: { key: MoreKey; name: string; say: (value: string) => string }[] = [
  { key: 'shape', name: t('Orientation'), say: (value) => SHAPES[value] ?? value },
  { key: 'size', name: t('Size'), say: (value) => value.replace('x', ' × ') },
  { key: 'stage', name: t('Stage'), say: (value) => STAGES[value] ?? value },
  { key: 'source', name: t('Made with'), say: (value) => SOURCE_WORDS[value] ?? value },
  { key: 'sampler', name: t('Sampler'), say: (value) => value },
  { key: 'scheduler', name: t('Schedule type'), say: (value) => value },
  { key: 'steps', name: t('Steps'), say: (value) => value },
  { key: 'cfg', name: 'CFG', say: (value) => value },
  { key: 'seed', name: t('Seed'), say: (value) => value },
  { key: 'time', name: t('Time of day'), say: (value) => TIMES[value] ?? value },
]
/** The most pictures one export takes (the server's export.rs MOST). */
const MOST = 2000
/** The most pictures one search answers with (the server's library.rs MOST). */
const PART = 200

/** A day as 'YYYY-MM-DD' as seconds since 1970, at the start of that day here; with
 * `next`, the start of the day after it. */
export const dayOf = (day: string, next = false) => {
  if (!day) return null
  const at = new Date(`${day}T00:00:00`)
  if (Number.isNaN(at.getTime())) return null
  if (next) at.setDate(at.getDate() + 1)
  return at.getTime() / 1000
}

interface Filters {
  base: string
  /** The checkpoints of that family, as the pictures name them. */
  models: string[]
  model: string
  lora: string
  card: string
  from: string
  to: string
  mark: Mark | 'all'
  more: Partial<Record<MoreKey, string>>
}
const NONE: Filters = { base: '', models: [], model: '', lora: '', card: '', from: '', to: '', mark: 'all', more: {} }

/** What another page asked the library to show (a row of Statistics), as the filters say it. */
function filtersOf(ask: LibraryQuery | null): Filters {
  if (!ask) return NONE
  const more: Filters['more'] = {}
  for (const { key } of MORE) if (ask[key]) more[key] = ask[key]
  const day = (seconds?: number | null, before = 0) => (seconds ? dayKey(new Date((seconds - before) * 1000)) : '')
  return {
    ...NONE,
    base: ask.base ?? '',
    models: ask.models ?? [],
    model: ask.model ?? '',
    lora: ask.lora ?? '',
    card: ask.card ? `${ask.card.source}\n${ask.card.name}` : '',
    from: day(ask.since),
    to: day(ask.until, 1),
    mark: ask.mark || 'all',
    more,
  }
}

const PRESSED = 'flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-input bg-sunken px-2.5 text-sm text-muted-foreground outline-none hover:border-foreground/40 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const PANEL = 'z-50 rounded-panel border bg-popover p-3 text-sm text-popover-foreground shadow-elevation-3 outline-none'
const EXPORT = cn(SMALL_OUTLINE, 'h-8 px-3')

const WIDE = '(min-width: 1200px)'
/** Whether the window has room for a column of filters beside the pictures. */
function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches)
  useEffect(() => {
    const media = window.matchMedia(WIDE)
    const change = () => setWide(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
  return wide
}

/** The library: every picture of the batches still kept, found by its words, styles, checkpoint,
 * LoRAs, date, marks and settings. A picked one shows its newest version, as in the tray. */
export function LibraryView() {
  const [ask] = useState(() => useStore.getState().libraryAsk)
  const [words, setWords] = useState('')
  const [asked, setAsked] = useState('') // the words, once typing has paused
  const [filters, setFilters] = useState<Filters>(() => filtersOf(ask))
  const [look, setLook] = useLibraryLook()
  const [found, setFound] = useState<LibraryFound | null>(null)
  const [more, setMore] = useState(false)
  const [stopped, setStopped] = useState(false) // the next part did not come
  // Folded in a small window until asked for; in a wide one as it was left.
  const wide = useWide()
  const [narrow, setNarrow] = useState(false)
  const open = wide ? look.filters : narrow
  const [failed, setFailed] = useState('')
  const [again, setAgain] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const last = useRef('') // the tile a Shift+click counts from
  const asking = useRef(0)
  const moved = useRef(0) // how many marks were made since the search
  const marks = useStore((state) => state.marks)
  useEffect(() => void (moved.current += 1), [marks])
  // Marked in the menu, or in the large view: shown so here too.
  const marked = useStore((state) => state.marked)
  useEffect(() => {
    if (marked) setFound((now) => (now ? { ...now, pictures: now.pictures.map((one) => (one.id === marked.id ? { ...one, picked: marked.picked, rejected: marked.rejected } : one)) } : now))
  }, [marked])
  // The large view and the menu know the pictures shown here, whatever their batch.
  useEffect(() => useStore.setState({ shelf: found?.pictures ?? [] }), [found])
  useEffect(() => () => useStore.setState({ shelf: [] }), [])
  const scroll = useRef<HTMLDivElement>(null)
  const near = useNear(scroll)
  const change = (next: Partial<Filters>) => setFilters((was) => ({ ...was, ...next }))
  const changeMore = (key: MoreKey, value: string) => setFilters((was) => ({ ...was, more: { ...was.more, [key]: value || undefined } }))

  // Asked for once: coming back to the library later shows it whole.
  useEffect(() => useStore.setState({ libraryAsk: null }), [])

  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(words.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [words])

  const query = (offset: number): LibraryQuery => {
    const [source, name] = filters.card.split('\n')
    return {
      ...filters.more,
      words: asked,
      model: filters.model,
      ...(filters.base ? { models: filters.models } : {}),
      lora: filters.lora,
      card: !filters.card ? null : { source, name },
      since: dayOf(filters.from),
      until: dayOf(filters.to, true),
      mark: filters.mark === 'all' ? '' : filters.mark,
      sort: look.sort,
      offset,
    }
  }

  useEffect(() => {
    const number = ++asking.current
    moved.current = 0
    setFailed('')
    setStopped(false)
    setSelected(new Set())
    before.current = []
    api
      .searchLibrary(query(0))
      .then((answer) => number === asking.current && setFound(answer))
      .catch((error: Error) => number === asking.current && setFailed(error.message))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, filters, look.sort, again])

  // While those of the watched folder are looked at, the new ones come in by themselves: what is
  // selected and how far one has scrolled stay.
  const arrived = useWatching((state) => state.told?.done ?? 0)
  const met = useRef(arrived)
  useEffect(() => {
    if (arrived === met.current) return
    met.current = arrived
    if (!found || filters.more.source !== 'watched') return
    const number = asking.current
    api
      .searchLibrary({ ...query(0), limit: found.pictures.length + 1 })
      .then((answer) => number === asking.current && setFound((now) => ({ ...answer, pictures: withMore(answer.pictures, now?.pictures ?? []) })))
      .catch(() => undefined) // the next one that arrives asks again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrived])

  // Pictures made while the top of the list is looked at come in by themselves too. Further down
  // they would move what is looked at: they are there the next time the library is asked.
  const takeIn = useRef<(more: number) => void>(() => undefined)
  takeIn.current = (more) => {
    if (!found || (scroll.current?.scrollTop ?? 0) > 8) return
    const number = asking.current
    api
      .searchLibrary({ ...query(0), limit: Math.min(200, found.pictures.length + more) })
      .then((answer) => number === asking.current && setFound((now) => ({ ...answer, pictures: withMore(answer.pictures, now?.pictures ?? []) })))
      .catch(() => undefined) // the next one that lands asks again
  }
  // Told by their ids: only the newest batches are listed there, so as one comes another goes, and the number stays.
  useEffect(() => {
    const idsOf = (sheets: ReturnType<typeof useStore.getState>['sheets']) => new Set(sheets.flatMap((sheet) => sheet.pictures.map((picture) => picture.id)))
    let had = idsOf(useStore.getState().sheets)
    return useStore.subscribe((state, was) => {
      if (state.sheets === was.sheets) return
      const now = idsOf(state.sheets)
      const more = [...now].filter((id) => !had.has(id)).length
      had = now
      if (more) takeIn.current(more)
    })
  }, [])

  /** What was shown before each deletion, and where the page stood, for its Undo. */
  const before = useRef<{ top: number; pictures: Found[] }[]>([])
  /** Which of the fillings up is the last one: an earlier answer knows less. */
  const filling = useRef(0)
  /** The picture the keys go to once the list is there anew. */
  const focus = useRef('')
  // Some deleted or brought back: only what fills the list up is asked for, the rest stays as it is loaded.
  // Their data read anew, or what is shown does not add up: all of them asked for again, each in its place.
  // What is selected and is still there stays.
  const reread = useReadAnew((state) => state.changed)
  const made = useMade((state) => state.changed)
  const seen = useRef(`${reread} ${made}`)
  useEffect(() => {
    if (`${reread} ${made}` === seen.current) return
    const deleted = !seen.current.endsWith(` ${made}`)
    seen.current = `${reread} ${made}`
    const number = asking.current
    const { back, gone } = useMade.getState()
    const shownNow = found?.pictures ?? []
    let many = shownNow.length
    let top: number | null = null
    let kept: Found[] | null = null
    // The parts of the list whose pictures lost a version: they stay, with another one shown.
    const parts = new Set<number>()
    if (deleted && back) {
      const was = before.current.pop()
      if (was) {
        const now = new Map(shownNow.map((one) => [one.id, one]))
        const there = new Set(was.pictures.map((one) => one.id))
        const first = shownNow.findIndex((one) => there.has(one.id))
        // Made meanwhile, at the top; then as it was; then what had filled the list up.
        kept = withMore([...shownNow.slice(0, Math.max(0, first)), ...was.pictures.map((one) => now.get(one.id) ?? one)], shownNow)
        many = kept.length
        top = was.top
      }
    } else if (deleted && gone.length) {
      before.current.push({ top: scroll.current?.scrollTop ?? 0, pictures: shownNow })
      const away = new Set(gone)
      setSelected((now) => new Set([...now].filter((id) => !away.has(id))))
      kept = shownNow.filter((one) => !away.has(one.id))
      kept.forEach((one, at) => (away.has(one.final) || one.made?.some((id) => away.has(id))) && parts.add(Math.floor(at / PART)))
      const left = kept
      setFound((now) => (now ? { ...now, pictures: left, total: now.total - (shownNow.length - left.length) } : now))
      // By its versions a picture is found, or has its place: it may stand elsewhere now, or nowhere.
      if (parts.size && (filters.more.stage || look.sort === 'edited')) kept = null
    }
    const all = async () => {
      const fresh: Found[] = []
      let answer: LibraryFound
      do {
        answer = await api.searchLibrary({ ...query(fresh.length), limit: PART })
        fresh.push(...answer.pictures)
      } while (fresh.length < many && fresh.length < answer.total && answer.pictures.length > 0)
      return { ...answer, pictures: withMore([], fresh) }
    }
    const some = async (stay: Found[]) => {
      const news = new Map<string, Found>()
      for (const part of parts) for (const one of (await api.searchLibrary({ ...query(part * PART), limit: PART })).pictures) news.set(one.id, one)
      const answer = await api.searchLibrary({ ...query(stay.length), limit: Math.min(PART, stay.length ? Math.max(1, many - stay.length) : 60) })
      const pictures = withMore(stay.map((one) => news.get(one.id) ?? one), answer.pictures)
      return pictures.length > answer.total ? all() : { ...answer, pictures }
    }
    const turn = ++filling.current
    void (kept ? some(kept) : all()).then((answer) => {
      if (number !== asking.current || turn !== filling.current) return
      setFound((now) => {
        if (!kept || !now) return answer
        // While this was asked for some came in at the top or further down, and some were marked.
        const there = new Map(now.pictures.map((one) => [one.id, one]))
        const had = new Set(kept.map((one) => one.id))
        const above = now.pictures.slice(0, Math.max(0, now.pictures.findIndex((one) => had.has(one.id))))
        const pictures = answer.pictures.map((one) => {
          const { picked, rejected } = there.get(one.id) ?? one
          return { ...one, picked, rejected }
        })
        return { ...answer, pictures: withMore([...above.filter((one) => !had.has(one.id)), ...pictures], now.pictures) }
      })
      if (top !== null) requestAnimationFrame(() => scroll.current?.scrollTo({ top: top! }))
    }).catch((error: Error) => useStore.setState({ error: error.message }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reread, made])
  useEffect(() => {
    if (!focus.current || (document.activeElement && document.activeElement !== document.body)) return
    const next = document.querySelector<HTMLElement>(`[data-found="${focus.current}"] button`)
    focus.current = ''
    next?.focus({ preventScroll: true })
  }, [found])
  /** Whose data is read anew: the ids chosen, or 'all'; null while it is not asked for. */
  const [readAnew, setReadAnew] = useState<string[] | 'all' | null>(null)
  const closeReadAnew = useCallback(() => setReadAnew(null), [])

  const showMore = () => {
    if (!found) return
    const number = asking.current
    setMore(true)
    setStopped(false)
    const further = async () => {
      // Marked since, a picture may no longer be among those searched for, and the rest have moved up: asked for again from before them.
      let at = Math.max(0, found.pictures.length - moved.current)
      for (;;) {
        const answer = await api.searchLibrary(query(at))
        if (number !== asking.current) return
        const all = withMore(found.pictures, answer.pictures)
        if (all.length > found.pictures.length || all.length >= answer.total) return setFound((now) => ({ ...answer, pictures: withMore(now?.pictures ?? [], answer.pictures) }))
        if (!answer.pictures.length) break
        at += answer.pictures.length // made since, others stand above: these are shown already
      }
      // The end, and some are still not shown: those made since, at the top.
      let above: Found[] = []
      for (;;) {
        const answer = await api.searchLibrary(query(above.length))
        if (number !== asking.current) return
        const had = above.length
        above = withMore(above, answer.pictures)
        const all = withMore(above, found.pictures)
        if (all.length >= answer.total || above.length === had) return setFound((now) => ({ ...answer, total: Math.min(answer.total, all.length), pictures: withMore(above, now?.pictures ?? []) }))
      }
    }
    further()
      // Those shown stay, and the button asks again.
      .catch((error: Error) => {
        if (number !== asking.current) return
        setStopped(true)
        useStore.setState({ error: error.message })
      })
      .finally(() => setMore(false))
  }

  const choices = found?.choices
  const families = useFamilies(choices?.models)
  const inUse = MORE.filter(({ key }) => filters.more[key])
  const filtered = !!asked || !!filters.base || !!filters.model || !!filters.lora || !!filters.card || !!filters.from || !!filters.to || filters.mark !== 'all' || inUse.length > 0
  const nothing = !!found && found.total === 0 && !filtered && !found.gone
  const styles = (choices?.cards ?? []).map((one) => ({ value: `${one.source}\n${one.name}`, label: one.title, count: one.count }))
  const said = (from: string, to: string) => (from && to && from !== to ? `${from} – ${to}` : from || to)
  // Named over the pictures while the column that holds them is folded.
  const used = [
    { name: t('Prompt'), said: asked, off: () => (setWords(''), setAsked('')) },
    { name: t('Marked as'), said: filters.mark === 'all' ? '' : MARKS.find((one) => one.value === filters.mark)!.label, off: () => change({ mark: 'all' }) },
    { name: t('Model family'), said: families.options.find((one) => one.value === filters.base)?.label ?? (filters.base === NO_BASE ? t('not stated') : filters.base), off: () => change({ base: '', models: [] }) },
    { name: t('Checkpoint'), said: filters.model, off: () => change({ model: '' }) },
    { name: 'LoRA', said: filters.lora, off: () => change({ lora: '' }) },
    { name: t('Styles'), said: styles.find((one) => one.value === filters.card)?.label ?? filters.card.split('\n').pop()!, off: () => change({ card: '' }) },
    { name: t('Date'), said: said(filters.from, filters.to), off: () => change({ from: '', to: '' }) },
    ...inUse.map(({ key, name, say }) => ({ name, said: say(filters.more[key]!), off: () => changeMore(key, '') })),
  ].filter((one) => one.said)
  const clear = () => {
    setWords('')
    setAsked('')
    setFilters(NONE)
  }

  /** The picture shown for a found one: its newest version when picked. */
  const shown = (picture: Found) => picture.final || picture.id
  const picked = (id: string) => setFound((now) => (now ? { ...now, pictures: now.pictures.map((one) => (one.id === id ? { ...one, picked: true, rejected: false } : one)) } : now))

  const pictures = found?.pictures ?? NO_PICTURES
  const groups = useMemo(() => grouped(pictures, look.group), [pictures, look.group])
  const inOrder = useMemo(() => groups.flatMap((group) => group.pictures), [groups])
  /** In the page wherever one is: the ends, for Tab from outside, and the one that takes the keys after a deletion. */
  const also = [inOrder[0]?.id, inOrder.at(-1)?.id, focus.current].filter((id) => !!id) as string[]

  /** Selected for what is done to several at once; it has nothing to do with being picked. */
  const select = (id: string, range: boolean) => {
    const next = new Set(selected)
    const from = inOrder.findIndex((one) => one.id === last.current)
    const to = inOrder.findIndex((one) => one.id === id)
    if (range && from >= 0 && to >= 0) for (const one of inOrder.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(one.id)
    else if (!next.delete(id)) next.add(id)
    last.current = id
    setSelected(next)
  }
  /** All that is found, once it was selected: also those further down than are shown. */
  const every = useRef<{ id: string; shown: string; imported: boolean }[]>([])
  const selectEvery = () => {
    const number = asking.current
    api.libraryIds(query(0)).then((answer) => {
      if (number !== asking.current) return
      const imported = new Set(answer.imported)
      every.current = answer.drafts.map((id, at) => ({ id, shown: answer.ids[at], imported: imported.has(at) }))
      setSelected(new Set(answer.drafts))
    }, fail)
  }
  const here = new Set(inOrder.map((one) => one.id))
  const known = [...selected].every((id) => here.has(id)) ? pictures.map((one) => ({ id: one.id, shown: one.final || one.id, imported: one.params.imported !== undefined })) : every.current
  /** Those selected, in the order of Sort: the groups on the page change with what is loaded, and the numbers of an export with them. */
  const chosen = known.filter((one) => selected.has(one.id))
  /** The selected ones, or the one with the keys; the next one takes the keys after it. */
  const remove = (ids: string[]) =>
    deletePictures(ids, (gone) => {
      const away = new Set(gone)
      const last = inOrder.findLastIndex((one) => away.has(one.id))
      focus.current = (inOrder.slice(last + 1).find((one) => !away.has(one.id)) ?? inOrder.slice(0, Math.max(0, last)).findLast((one) => !away.has(one.id)))?.id ?? ''
    })
  const keys = useRef<(event: KeyboardEvent) => void>(() => undefined)
  keys.current = (event) => {
    const at = event.target as HTMLElement
    if (event.defaultPrevented || at.closest?.('input, textarea, [contenteditable], [role="dialog"], [role="alertdialog"], [role="listbox"]') || useStore.getState().viewing || document.querySelector('[role="dialog"], [role="alertdialog"]')) return
    if ((event.ctrlKey || event.metaKey) && event.code === 'KeyA') {
      event.preventDefault()
      setSelected(new Set(inOrder.map((one) => one.id)))
    } else if (event.key === 'Escape' && selected.size) {
      event.preventDefault()
      setSelected(new Set())
    } else if (event.key === 'Delete' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && !event.repeat) {
      const one = at.closest?.<HTMLElement>('[data-found]')?.dataset.found
      if (!selected.size && !one) return
      event.preventDefault()
      remove(selected.size ? chosen.map((each) => each.id) : [one!])
    }
  }
  useEffect(() => {
    const listen = (event: KeyboardEvent) => keys.current(event)
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [])

  // Ctrl and the wheel: the next size of the tiles, not the page's zoom.
  const resize = useRef<(step: number) => void>(() => undefined)
  resize.current = (step) => setLook({ tiles: TILES[Math.min(TILES.length - 1, Math.max(0, TILES.indexOf(look.tiles) + step))] })
  useEffect(() => {
    const box = scroll.current
    let gone = 0
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      // A touchpad sends many small ones: a size for each full notch.
      gone += event.deltaY
      if (Math.abs(gone) < 60) return
      resize.current(gone < 0 ? 1 : -1)
      gone = 0
    }
    box?.addEventListener('wheel', wheel, { passive: false })
    return () => box?.removeEventListener('wheel', wheel)
  }, [])

  const ids = inOrder.map(shown)
  const imported = chosen.filter((one) => one.imported).map((one) => one.id)
  const now = useRef({ open: (_id: string) => undefined as void, picked, select })
  now.current = { open: (id) => useStore.getState().view({ ids, index: Math.max(0, inOrder.findIndex((one) => one.id === id)), beside: null }), picked, select }
  // The same functions at every drawing, so that a tile whose picture did not change stays.
  const [tileDo] = useState(() => ({
    open: (id: string) => now.current.open(id),
    picked: (id: string) => now.current.picked(id),
    select: (id: string, range: boolean) => now.current.select(id, range),
  }))
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-12 flex-wrap items-center gap-2 border-b border-divider px-4 py-2">
        <button type="button" aria-expanded={open} aria-controls="library-filters" className={cn(PRESSED, open && 'bg-selected text-foreground')} onClick={() => (wide ? setLook({ filters: !open }) : setNarrow(!open))}>
          <SlidersHorizontal className="size-3.5" aria-hidden />
          {t('Filters')}
          {used.length > 0 && <span className="tabular-nums text-chosen-text">{used.length}</span>}
        </button>
        <p className="mr-auto min-w-0 text-sm text-muted-foreground" title={found && found.gone > 0 ? t('{0} more matched, but were deleted with their old batches. Pick drafts to protect them from cleanup.', found.gone) : undefined}>
          {found && !nothing && (found.total === 0 ? t('No saved picture matches.') : t('{0} {0|picture|pictures}', found.total))}
          {found && found.gone > 0 && ` · ${t('{0} deleted with old batches', found.gone)}`}
        </p>
        {found && !nothing && (
          <>
            <Select label={t('Sort')} value={look.sort} onValueChange={(sort) => setLook({ sort })} items={SORTS} className="w-auto" />
            <Select label={t('Groups')} value={look.group} onValueChange={(group) => setLook({ group: group as typeof look.group })} items={GROUPS} className="w-auto" />
            <CaptionMenu fields={look.caption} onChange={(caption) => setLook({ caption })} />
            <TileSizes label={t('Size of the tiles')} value={look.tiles} sizes={TILES} onChange={(tiles) => setLook({ tiles })} title={(size) => t('Tiles at least {0} pixels wide. Ctrl and the wheel change it too.', TILE_WIDTH[size])} />
          </>
        )}
        {choices?.sources?.some((one) => one.name === 'imported' || one.name === 'watched') && (
          <button type="button" className={cn(SMALL_OUTLINE, 'h-8 px-2')} aria-label={t('Reread the metadata of all imported pictures')}
            title={t('Reread the metadata of all imported pictures: prompt, sampler, schedule type and the rest, where an earlier version read them wrong')} onClick={() => setReadAnew('all')}>
            <FileSearch className="size-4" aria-hidden />
          </button>
        )}
        {found && pictures.length > 0 && (
          <ExportDialog
            // Always in the server's order, the one chosen under Sort (the newest first unless another is chosen), whatever the
            // groups and however much was scrolled: `{index}` gives a picture the same number each time.
            ids={() => api.libraryIds(query(0)).then((answer) => answer.ids.slice(0, MOST))}
            label={found.total > MOST ? t('Export the first {0} found', MOST) : t('Export all found ({0})', found.total)}
            hint={t('Export the newest version of every picture found, also those further down. To export a few, select them: click with Ctrl or Shift, or Ctrl+A for all shown.')}
            row={EXPORT}
          />
        )}
      </div>
      {!open && used.length > 0 && (
        <div role="group" aria-label={t('Filters in use')} className="flex flex-wrap items-center gap-1.5 border-b border-divider px-4 py-1.5">
          {used.map(({ name, said, off }) => (
            <button
              key={name}
              type="button"
              aria-label={t('Clear the filter {0}', name)}
              title={t('Clear the filter {0}', name)}
              onClick={off}
              className="flex h-6 min-w-0 items-center gap-1 rounded-full border border-chosen bg-chosen-soft px-2 text-xs outline-none hover:border-foreground/40 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
            >
              <span className="shrink-0 text-muted-foreground">{name}</span>
              <span className="max-w-56 truncate font-semibold">{said}</span>
              <X className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            </button>
          ))}
          <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={clear}>
            {t('Reset all')}</Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
      {open && (
        <aside id="library-filters" role="search" aria-label={t('Search the library')} className="flex w-72 shrink-0 flex-col border-r border-divider">
          <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
            <SearchField aria-label={t('Prompt')} placeholder={t('Prompt or negative prompt')} value={words} onChange={setWords} type="text" wrapClass="shrink-0" />
            <ToggleGroup value={filters.mark} onValueChange={(mark) => change({ mark })} items={MARKS} columns={2} />
            {(families.options.length > 1 || !!filters.base) && (
              <Field label={t('Model family')}>
                <FilterChip field name={t('Model family')} value={filters.base} options={families.options}
                  // A checkpoint of another family would leave nothing.
                  onChange={(base) => change({ base, models: families.names(base), ...(base && !families.names(base).includes(filters.model) ? { model: '' } : {}) })} />
              </Field>
            )}
            <Field label={t('Checkpoint')}>
              <FilterChip field name={t('Checkpoint')} value={filters.model} onChange={(model) => change({ model })}
                options={(choices?.models ?? []).filter((one) => !filters.base || filters.models.includes(one.name)).map((one) => ({ value: one.name, label: one.name, count: one.count }))} />
            </Field>
            <Field label="LoRA">
              <FilterChip field name="LoRA" value={filters.lora} onChange={(lora) => change({ lora })}
                options={(choices?.loras ?? []).map((one) => ({ value: one.name, label: one.name, count: one.count }))} />
            </Field>
            <Field label={t('Styles')}>
              <FilterChip field name={t('Styles')} value={filters.card} onChange={(card) => change({ card })} options={styles} />
            </Field>
            <Field label={t('Date')}>
              <DateRangeChip field name={t('Date')} from={filters.from} to={filters.to} onChange={(from, to) => change({ from, to })} />
            </Field>
            <MoreFilters filters={filters.more} choices={choices} onChange={changeMore} />
          </div>
          {filtered && (
            <div className="border-t border-divider px-3 py-2">
              <Button variant="ghost" size="sm" onClick={clear}>{t('Reset all')}</Button>
            </div>
          )}
        </aside>
      )}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div ref={scroll} data-pictures={pictures.length} className={cn('scroll-thin min-h-0 flex-1 overflow-y-auto px-4 pt-4 [overflow-anchor:none]', selected.size > 0 ? 'pb-20' : 'pb-6')}>
        {failed ? (
          <p role="alert" className="flex items-center gap-3 text-sm text-destructive">
            {failed}
            <Button variant="outline" size="sm" className="text-foreground" onClick={() => setAgain(again + 1)}>{t('Try again')}</Button>
          </p>
        ) : !found ? (
          <p className="text-sm text-muted-foreground">{t('Looking…')}</p>
        ) : nothing ? (
          <EmptyState
            className="h-full"
            icon={Library}
            title={t('The library is empty')}
            action={
              <Button variant="secondary" onClick={() => useStore.getState().showResults()}>
                {t('Go to Results')}</Button>
            }
          >
            {t('The pictures you pick in the results come here.')}
          </EmptyState>
        ) : (
          <>
            {groups.map((group) => (
              <section key={group.key} aria-label={group.title || undefined}>
                {group.title && (
                  <h2 className="mb-2 mt-4 flex items-baseline gap-2 text-sm font-semibold first:mt-0">
                    {group.title}
                    <span className="text-xs font-normal tabular-nums text-muted-foreground">{group.pictures.length}</span>
                  </h2>
                )}
                <NearTiles near={near} items={group.pictures} idOf={idOf} min={TILE_WIDTH[look.tiles]} gap={8} tall={tallOf} also={also} className="group/list" data-selecting={selected.size > 0 || undefined}>
                  {(picture) => (
                    <FoundTile
                      picture={picture}
                      large={look.tiles === 'XL'}
                      fields={look.caption}
                      withDay={look.group !== 'day'}
                      onOpen={tileDo.open}
                      onPicked={tileDo.picked}
                      selected={selected.has(picture.id)}
                      onSelect={tileDo.select}
                    />
                  )}
                </NearTiles>
              </section>
            ))}
            {pictures.length < found.total && (
              <MoreOnScroll onMore={showMore} loading={more} failed={stopped} shown={pictures.length} left={found.total - pictures.length} />
            )}
          </>
        )}
      </div>
      {selected.size > 0 && (
        <div role="toolbar" data-selection-bar aria-label={t('Selected pictures')} className="absolute bottom-4 left-1/2 flex w-max max-w-[calc(100%-32px)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 whitespace-nowrap rounded-panel border bg-popover p-2 shadow-elevation-3">
          <Button variant="ghost" size="sm" className="h-8" onClick={() => setSelected(new Set())}>
            {t('Clear the selection')}</Button>
          {found && found.total > selected.size && (
            <Button variant="ghost" size="sm" className="h-8" onClick={selectEvery} title={t('Select every picture found, also those further down')}>
              {t('Select all ({0})', found.total)}</Button>
          )}
          <ExportDialog
            ids={chosen.slice(0, MOST).map((one) => one.shown)}
            label={chosen.length > MOST ? t('Export the first {0} selected', MOST) : t('Export selected ({0})', selected.size)}
            hint={t('Export the newest version of each selected picture')}
            row={cn(EXPORT, 'border-foreground/60 font-semibold')}
          />
          {imported.length > 0 && (
            <Button variant="outline" size="sm" className="h-8" onClick={() => setReadAnew(imported)} title={t('Reread the prompt, sampler, schedule type and the rest from the files of the selected imported pictures')}>
              {t('Reread metadata ({0})', imported.length)}</Button>
          )}
          <span aria-hidden className="mx-1 h-5 w-px bg-divider" />
          <Button variant="outline" size="sm" className="h-8" onClick={() => remove(chosen.map((one) => one.id))} title={t('Delete the selected pictures with all their versions. The Delete key does the same.')}>
            <Trash2 className="size-3.5 text-destructive" aria-hidden />
            {t('Delete ({0})', selected.size)}</Button>
        </div>
      )}
      </div>
      </div>
      {readAnew && <ReadAnew ids={readAnew === 'all' ? undefined : readAnew} onClose={closeReadAnew} />}
    </div>
  )
}

const NO_PICTURES: Found[] = []
const idOf = (picture: Found) => picture.id
/** A tile: the picture, and the line under it. */
const tallOf = (picture: Found, width: number) => (width * picture.height) / picture.width + 20

/** The pictures in their groups, both in the order they came. */
function grouped(pictures: Found[], by: 'none' | 'day' | 'batch'): { key: string; title: string; pictures: Found[] }[] {
  if (by === 'none') return [{ key: 'all', title: '', pictures }]
  const groups = new Map<string, Found[]>()
  for (const picture of pictures) {
    const key = by === 'day' ? dayKey(new Date(picture.created * 1000)) : picture.sheet
    groups.set(key, [...(groups.get(key) ?? []), picture])
  }
  const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(storedLanguage(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  return [...groups].map(([key, list]) => {
    if (by === 'day') return { key, title: day(list[0].created), pictures: list }
    const words = list[0].params.own?.prompt || list[0].params.prompt || t('No prompt')
    return { key, title: words.length > 90 ? `${words.slice(0, 90)}…` : words, pictures: list }
  })
}

/** The filters beyond the first four, two in a row; one in use is blue, with an × beside it. */
function MoreFilters({ filters, choices, onChange }: { filters: Filters['more']; choices?: LibraryFound['choices']; onChange: (key: MoreKey, value: string) => void }) {
  const field = (key: MoreKey, items?: { value: string; label: string }[]) => {
    const { name, say } = MORE.find((one) => one.key === key)!
    const value = filters[key] ?? ''
    const look = value ? 'rounded-r-none border-chosen bg-chosen-soft font-semibold' : undefined
    // One set from Statistics is offered even when the list does not hold it.
    const known = !value || !items || items.some((item) => item.value === value)
    return (
      <Field key={key} label={name}>
        <div className="flex min-w-0">
          {items ? (
            <Select label={name} value={value} className={look} onValueChange={(next) => onChange(key, next)}
              items={[{ value: '', label: t('Any') }, ...items, ...(known ? [] : [{ value, label: say(value) }])]} />
          ) : (
            <Input value={value} inputMode="decimal" aria-label={name} placeholder={t('Any')} className={look} onChange={(event) => onChange(key, event.target.value.replace(/[^\d.]/g, ''))} />
          )}
          {value && <ClearFilter name={name} onClear={() => onChange(key, '')} />}
        </div>
      </Field>
    )
  }
  const words = (table: Record<string, string>) => Object.entries(table).map(([value, label]) => ({ value, label }))
  const counted = (list: { name: string; count: number }[] | undefined, say = (name: string) => name) => (list ?? []).map((one) => ({ value: one.name, label: `${say(one.name)} (${one.count})` }))
  return (
    <div className="grid grid-cols-2 gap-3 border-t border-divider pt-3">
      {field('shape', words(SHAPES))}
      {field('size', counted(choices?.sizes, (name) => name.replace('x', ' × ')))}
      {field('stage', words(STAGES))}
      {field('source', counted(choices?.sources, (name) => SOURCE_WORDS[name] ?? name))}
      {field('sampler', counted(choices?.samplers))}
      {field('seed')}
      {field('steps')}
      {field('cfg')}
      {field('time', words(TIMES))}
      {filters.scheduler && field('scheduler', [])}
    </div>
  )
}

/** What the line under each picture says. */
function CaptionMenu({ fields, onChange }: { fields: CaptionField[] | null; onChange: (fields: CaptionField[] | null) => void }) {
  const row = (label: string, on: boolean, onClick: () => void, hint?: string): ReactNode => (
    <button key={label} type="button" role="menuitemcheckbox" aria-checked={on} title={hint} onClick={onClick} className="relative flex h-8 w-full items-center rounded-sm pl-7 pr-2 text-left outline-none hover:bg-accent focus-visible:bg-accent">
      {on && <Check className="absolute left-2 size-3.5" aria-hidden />}
      {label}
    </button>
  )
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className={PRESSED} title={t('Choose what appears below each thumbnail')}>
          {t('Thumbnail details')}
          <ChevronDown className="size-3.5" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={4} role="menu" aria-label={t('Thumbnail details')} className={cn(PANEL, 'w-[240px] p-1.5')}>
          {row(t('Automatic'), fields === null, () => onChange(null), t('Axis values for plots; otherwise the seed, checkpoint and time'))}
          <div className="my-1 h-px bg-border" />
          {CAPTION_FIELDS.map(({ value, label }) =>
            row(label, !!fields?.includes(value), () => {
              const next = CAPTION_FIELDS.map((one) => one.value).filter((one) => (one === value ? !fields?.includes(one) : fields?.includes(one)))
              onChange(next.length ? next : null)
            }),
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** One picture found: a click opens it large, Ctrl or Shift selects; what can be done with it on resting.
 * Drawn again only when what it shows changes: with ten thousand loaded, selecting one took seconds. */
const FoundTile = memo(function FoundTile({
  picture,
  fields,
  withDay,
  large,
  onOpen,
  onPicked,
  selected,
  onSelect,
}: {
  picture: Found
  /** What the line under it says (`captionOf`). */
  fields: CaptionField[] | null
  withDay: boolean
  large: boolean
  onOpen: (id: string) => void
  onPicked: (id: string) => void
  selected: boolean
  onSelect: (id: string, range: boolean) => void
}) {
  const { view, mark, openFix, readFiles } = useStore.getState()
  const id = picture.final || picture.id
  const seed = seedOf(picture)
  const [busy, setBusy] = useState(false)
  const takeSettings = () => {
    setBusy(true)
    fetch(api.imageUrl(id, 'full'))
      .then((response) => (response.ok ? response.blob() : Promise.reject(new Error(String(response.status)))))
      .then((blob) => readFiles([new File([blob], `${seed || id}.png`, { type: 'image/png' })]))
      .catch(() => useStore.setState({ notice: '', error: t('The picture could not be read.') }))
      .finally(() => setBusy(false))
  }
  const pick = () => void mark(picture.id, { picked: true }).then((done) => done && onPicked(picture.id))
  const made = picture.made ?? []
  const caption = captionOf(picture, fields, withDay)
  const whole = captionOf(picture, CAPTION_FIELDS.map((field) => field.value))
  return (
    <div className="group relative" data-found={picture.id} onContextMenu={menuOf(picture.id, { picture })}>
      <button
        type="button"
        title={`${whole}\n${picture.params.prompt ?? ''}`.trim()}
        aria-label={t('Seed {0}: press to open', seed)}
        onClick={(event) => (event.ctrlKey || event.metaKey || event.shiftKey ? onSelect(picture.id, event.shiftKey) : onOpen(picture.id))}
        className={cn(
          'block w-full overflow-hidden rounded-[6px] outline-none [contain:strict] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[5px] focus-visible:outline-foreground',
          selected && 'ring-[3px] ring-chosen',
        )}
        // Its height is known before the picture is there, which so moves nothing outside: with thousands of
        // tiles each picture that came had all of them laid out again.
        style={{ aspectRatio: `${picture.width} / ${picture.height}` }}
      >
        <img
          src={api.imageUrl(id, large ? 'full' : 'thumb')}
          alt=""
          loading="lazy"
          decoding="async"
          onLoad={(event) => arrive(event.currentTarget, id)}
          // Not under the pointer itself: Edge opens its own magnifier on Ctrl over a picture, and
          // that takes the clicks after a Ctrl+click.
          className={cn('pointer-events-none block size-full transition-opacity duration-instant', picture.rejected && 'opacity-40 saturate-[.3]')}
        />
      </button>
      <button
        type="button"
        role="checkbox"
        aria-checked={selected}
        aria-label={t('Select')}
        title={t('Select it, to export or delete several at once (also Ctrl+click, Shift+click)')}
        onClick={(event) => onSelect(picture.id, event.shiftKey)}
        className={cn(
          'absolute left-1.5 top-1.5 flex size-5 items-center justify-center rounded border outline-none focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring group-hover:opacity-100',
          selected ? 'border-chosen bg-chosen text-chosen-foreground' : 'border-foreground/70 bg-[hsl(var(--canvas)/0.6)]',
          !selected && 'opacity-0 group-data-[selecting]/list:opacity-100',
        )}
      >
        {selected && <Check className="size-3.5" strokeWidth={3} aria-hidden />}
      </button>
      <div className="mt-1 flex items-center gap-1.5">
        {picture.picked && (
          <span title={t('Picked: protected from automatic cleanup')} className="flex size-3.5 shrink-0 items-center justify-center rounded-full bg-chosen text-chosen-foreground">
            <Check className="size-2.5" strokeWidth={3.5} aria-label={t('Picked')} />
          </span>
        )}
        <p title={caption} className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">{caption}</p>
        {made.length > 0 && (
          <button
            type="button"
            aria-label={t('{0} versions: open them', made.length + 1)}
            title={t('{0} versions: open them', made.length + 1)}
            onClick={() => view({ ids: [picture.id, ...made], index: made.length, beside: null })}
            className="flex shrink-0 items-center gap-1 rounded px-1 text-2xs tabular-nums text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          >
            <Layers className="size-3" aria-hidden />
            {made.length + 1}
          </button>
        )}
      </div>
      <div className="absolute right-1.5 top-1.5 flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        <Button size="sm" variant="secondary" className="h-6 px-2 text-2xs" onClick={takeSettings} disabled={busy} title={t('Read how it was made, to take its settings into the form')}>
          {t('Settings')}</Button>
        {picture.picked ? (
          <Button size="sm" variant="secondary" className="h-6 px-2 text-2xs" onClick={() => openFix(picture.id)} title={t('Open it in Fix')}>
            {t('Fix')}</Button>
        ) : (
          <Button size="sm" variant="secondary" className="h-6 px-2 text-2xs" onClick={pick} title={t('Add to the tray and protect from automatic cleanup')}>
            {t('Pick')}</Button>
        )}
      </div>
    </div>
  )
})
