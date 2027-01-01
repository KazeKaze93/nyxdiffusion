import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronRight, ExternalLink, Lock } from 'lucide-react'

import { api } from '@/api'
import { DeleteFile } from '@/components/DeleteModel'
import { Button, FOCUS } from '@/components/ui/button'
import { Select, SwitchField } from '@/components/ui/controls'
import { FilterChip } from '@/components/ui/filter'
import { MoreOnScroll } from '@/components/ui/more'
import { SearchField } from '@/components/ui/search'
import { FOLDER_WORDS, shortCount, shortSize } from '@/lib/civitai'
import { useAdult } from '@/lib/adult'
import { advised, baseName, forgetAbout, forgetRefusals, heavy, held, needed, precision, readAbout, sorted, type FileGroup, type Held } from '@/lib/hub'
import { UNFIT_WORDS, familyBy, partWords, unfit, unfitWhy } from '@/lib/runs'
import { storedLanguage, t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useWork } from '@/lib/work'
import { useStore } from '@/store'
import type { HubFile, HubFilter, HubItem, HubKind, HubModel } from '@/types'

import { ClosePage, QUIET_LINK } from './CivitaiStation'
import { KeyButton } from './KeyButton'
import { ModelTile, TilePlaces, WIDE_GRID, columnsOf } from './ModelTile'

/* The Hugging Face tab of the Catalog: repositories as tiles that say whether they fit this
 * computer; a repository's page advises which of its files to take, and what goes with it. */

const HUB_KINDS: HubKind[] = ['checkpoints', 'loras', 'embeddings', 'diffusion_models', 'text_encoders', 'clip_vision', 'vae', 'controlnet', 'upscale_models']
/** What a model makes, by the Hub's own names: these are the ones that run here. */
const PURPOSES: Record<string, string> = {
  'text-to-image': t('Text to image'),
  'image-to-image': t('Image editing'),
  'text-to-video': t('Text to video'),
  'image-to-video': t('Image to video'),
  'text-to-audio': t('Audio'),
  'image-to-3d': '3D',
}
/** The same as a line of a model's page. */
const DOES: Record<string, string> = {
  'text-to-image': t('Makes pictures from words.'),
  'image-to-image': t('Changes a picture by what you ask.'),
  'text-to-video': t('Makes videos from words.'),
  'image-to-video': t('Makes a picture move.'),
  'text-to-audio': t('Makes sound or music from words.'),
  'text-to-speech': t('Reads a text aloud.'),
  'image-to-3d': t('Makes a 3D model from a picture.'),
}
const TYPES = [
  { value: 'lora', label: 'LoRA' },
  { value: 'controlnet', label: 'ControlNet' },
  { value: 'vae', label: 'VAE' },
  { value: 'textual_inversion', label: t('Embedding') },
]
const FORMATS = [
  { value: 'safetensors', label: 'safetensors' },
  { value: 'gguf', label: 'GGUF' },
]
/** Models others are often made from; those of the results on the page join them. */
const MADE_FROM = [
  'black-forest-labs/FLUX.1-dev', 'black-forest-labs/FLUX.2-dev', 'black-forest-labs/FLUX.2-klein-9B', 'stabilityai/stable-diffusion-xl-base-1.0',
  'stable-diffusion-v1-5/stable-diffusion-v1-5', 'Qwen/Qwen-Image', 'Qwen/Qwen-Image-Edit', 'Tongyi-MAI/Z-Image-Turbo', 'circlestone-labs/Anima',
  'Wan-AI/Wan2.2-T2V-A14B', 'Wan-AI/Wan2.2-I2V-A14B', 'Lightricks/LTX-2',
]
const SORTS = [
  { value: 'downloads', label: t('Most downloaded') },
  { value: 'trendingScore', label: t('Trending') },
  { value: 'likes', label: t('Most liked') },
  { value: 'lastModified', label: t('Newest') },
]

/** The Hub's own purposes and licences; without them, the purposes that run here. */
let hubsOwn: { purposes: HubFilter[]; licenses: HubFilter[] } | null = null
function useHubFilters() {
  const [found, setFound] = useState(hubsOwn)
  useEffect(() => {
    if (hubsOwn) return
    api
      .hfFilters()
      .then((said) => setFound((hubsOwn = said)))
      .catch(() => undefined)
  }, [])
  return useMemo(() => {
    const here = Object.entries(PURPOSES).map(([value, label]) => ({ value, label }))
    const others = (found?.purposes ?? []).filter((one) => !PURPOSES[one.id]).map((one) => ({ value: one.id, label: one.label || one.id }))
    return {
      purposes: [...here, ...others],
      licenses: (found?.licenses ?? []).map((one) => ({ value: one.id, label: one.label || one.id.replace(/^license:/, '') })),
    }
  }, [found])
}

const ownerOf = (id: string) => (id.includes('/') ? id.slice(0, id.indexOf('/')) : '')
const shortId = (id: string) => id.replace(/^.*\//, '')

/** How long ago, in the page's language. */
function ago(updated: string): string {
  const days = Math.floor((Date.now() - new Date(updated).getTime()) / 86_400_000)
  if (!updated || Number.isNaN(days)) return ''
  const say = new Intl.RelativeTimeFormat(storedLanguage(), { numeric: 'auto' })
  return days < 45 ? say.format(-Math.max(0, days), 'day') : days < 700 ? say.format(-Math.round(days / 30.4), 'month') : say.format(-Math.round(days / 365), 'year')
}

/** A link to a model's repository or to any page or file of it; those of datasets and spaces are not. */
const LINK = /^(?:https?:\/\/)?(?:www\.)?(?:huggingface\.co|hf\.co)\/(?!(?:datasets|spaces|docs|blog|papers|collections|api)\/)([A-Za-z0-9][\w.-]{0,95}\/[A-Za-z0-9][\w.-]{0,95})(?:[/?#].*)?$/
const NAME = /^[A-Za-z0-9][\w.-]{0,95}\/[A-Za-z0-9][\w.-]{0,95}$/

/** What was found and how far it was looked through: there again when one comes back to the tab. */
const left = { top: 0 }

/** `asked`: a purpose another station opened it with; `at` tells one time from the next. */
export function HubStation({ asked: from }: { asked?: { value: string; at: number } }) {
  // Another station lets go of the tab: what was looked for, found and opened is kept.
  const [words, setWords] = useWork('hub:words', '', '')
  const [asked, setAsked] = useWork('hub:asked', '', '')
  const [purpose, setPurpose] = useWork('hub:purpose', '', from?.value ?? '')
  useEffect(() => {
    if (from?.value) setPurpose(from.value)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from])
  const [type, setType] = useWork('hub:type', '', '')
  const [format, setFormat] = useWork('hub:format', '', '')
  const [all, setAll] = useWork('hub:all', '', false)
  const [sort, setSort] = useWork('hub:sort', '', 'downloads')
  const [madeFrom, setMadeFrom] = useWork('hub:madeFrom', '', '') // the model it was made from
  const [license, setLicense] = useWork('hub:license', '', '')
  const filters = useHubFilters()
  const adult = useAdult()
  const [items, setItems] = useWork<HubItem[]>('hub:items', '', [])
  const [next, setNext] = useWork<string | null>('hub:next', '', null)
  const [searching, setSearching] = useState(false)
  const [problem, setProblem] = useState('')
  const [going, setGoing] = useState(false) // the next part of the same search is on its way
  const [stopped, setStopped] = useState('') // why the next part did not come; those shown stay
  const [nonce, setNonce] = useState(0)
  const [selected, setSelected] = useWork<string | null>('hub:selected', '', null)
  const tokenRow = useRef<HTMLButtonElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const newest = useRef(0)
  const [foundFor, setFoundFor] = useWork('hub:foundFor', '', '') // the search the items are of and `next` goes on with
  const list = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = left.top
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(words.trim()), 400)
    return () => window.clearTimeout(timer)
  }, [words])

  // A link opens its repository, whatever page of it was copied. A name typed opens it once the Hub has
  // it, or has nothing else for it: half a name is no repository yet.
  const linked = asked.match(LINK)?.[1] ?? ''
  const named = linked || (NAME.test(asked) ? asked : '')
  const opened = useRef(linked) // the one there when one comes back was opened then, and may be closed since
  useEffect(() => {
    if (linked && linked !== opened.current) setSelected(linked)
    opened.current = linked
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked])

  const query = { q: linked || asked, purpose, type, format, sort, all: all ? '1' : '', tags: [license, madeFrom && `base_model:${madeFrom}`].filter(Boolean).join(',') }
  const key = JSON.stringify([query, nonce])
  useEffect(() => {
    newest.current += 1
    if (foundFor === key) {
      // Come back to, from another station or from another search begun meanwhile: it is there.
      setSearching(false)
      setGoing(false)
      setProblem('')
      setStopped('')
      return
    }
    const control = new AbortController()
    forgetRefusals()
    setSearching(true)
    setGoing(false)
    setProblem('')
    setStopped('')
    api
      .hfSearch(query, control.signal)
      .then((found) => {
        setItems(found.models)
        setNext(found.next)
        setFoundFor(key)
        if (!named) return
        const there = found.models.find((item) => item.id.toLowerCase() === named.toLowerCase())
        if (there || !found.models.length) setSelected(there?.id ?? named)
      })
      .catch((error: Error) => {
        if (control.signal.aborted) return
        setItems([])
        setNext(null)
        setFoundFor('')
        setProblem(error.message)
      })
      .finally(() => !control.signal.aborted && setSearching(false))
    return () => control.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  const more = async () => {
    // The end of the list may be reached before a new search has begun to show: `next` is the old one's.
    if (!next || foundFor !== key) return
    const mine = newest.current
    setSearching(true)
    setGoing(true)
    setStopped('')
    try {
      const found = await api.hfSearch({ ...query, cursor: next })
      // Asked for something else meanwhile: this page belongs to the search before.
      if (mine !== newest.current) return
      setItems((was) => [...was, ...found.models.filter((item) => !was.some((old) => old.id === item.id))])
      setNext(found.next)
    } catch (error) {
      if (mine === newest.current) setStopped((error as Error).message)
    } finally {
      if (mine === newest.current) {
        setSearching(false)
        setGoing(false)
      }
    }
  }

  const open = useCallback((id: string) => setSelected(id), [])
  // A file that came: the tiles and the page say so.
  const arrived = useStore((state) => state.downloads.filter((job) => job.source === 'huggingface' && job.state === 'done').length)
  const [reads, setReads] = useState(0)
  useEffect(() => {
    if (!arrived) return
    forgetAbout()
    setReads((count) => count + 1)
  }, [arrived])
  const madeFroms = useMemo(() => {
    const all = [...MADE_FROM, ...items.map((item) => item.baseModel ?? ''), madeFrom].filter(Boolean)
    return [...new Set(all)].map((id) => ({ value: id, label: id }))
  }, [items, madeFrom])

  const onGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) || !items.length) return
    event.preventDefault()
    const columns = columnsOf(grid.current)
    const at = Math.max(0, items.findIndex((item) => item.id === selected))
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key] ?? 0
    const to = items[Math.min(items.length - 1, Math.max(0, at + step))]
    open(to.id)
    grid.current?.querySelector<HTMLElement>(`[data-item="${to.id}"]`)?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div role="search" aria-label={t('Search Hugging Face')} className="flex shrink-0 items-start gap-2 border-b px-4 py-2.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <SearchField aria-label={t('Search Hugging Face')} placeholder={t('Words, owner/name or a link')} value={words} onChange={setWords} wrapClass="w-64" />
        <FilterChip name={t('Purpose')} value={purpose} onChange={setPurpose} options={filters.purposes} />
        <FilterChip name={t('Type')} value={type} onChange={setType} options={TYPES} />
        <FilterChip name={t('Format')} value={format} onChange={setFormat} options={FORMATS} />
        <FilterChip name={t('Made from')} value={madeFrom} onChange={setMadeFrom} options={madeFroms} className="max-w-72" />
        {filters.licenses.length > 0 && <FilterChip name={t('Licence')} value={license} onChange={setLicense} options={filters.licenses} className="max-w-60" />}
        <Select label={t('Sort')} className="w-auto" value={sort} onValueChange={setSort} items={SORTS} />
        {/* With a purpose chosen, all of it is searched anyway. */}
        {!purpose && <SwitchField label={t('Everything on Hugging Face')} hint={t('Also models NyxDiffusion does not run: language models, translation, speech recognition')} checked={all} onChange={setAll} />}
        </div>
        <KeyButton site="huggingface" trigger={tokenRow} />
      </div>

      <div className="flex min-h-0 flex-1">
      <section ref={list} aria-label={t('Results')} className="scroll-thin min-w-0 flex-1 overflow-y-auto px-4 py-3" onScroll={(event) => (left.top = event.currentTarget.scrollTop)}>
        {problem ? (
          <div className="flex flex-col items-start gap-1.5 text-xs">
            <span className="text-destructive">{problem}</span>
            <button type="button" className={QUIET_LINK} onClick={() => setNonce((count) => count + 1)}>
              {t('Try again')}</button>
          </div>
        ) : !searching && !items.length ? (
          <p className="text-xs text-muted-foreground">
            {t('Nothing on Hugging Face matches.')}{' '}
            {!all && !purpose && (
              <button type="button" className={QUIET_LINK} onClick={() => setAll(true)}>
                {t('Search everything on it')}</button>
            )}
          </p>
        ) : null}
        {searching && <p role="status" className="sr-only">{t('Searching Hugging Face…')}</p>}
        <div
          ref={grid}
          role="listbox"
          aria-label={t('Models on Hugging Face')}
          aria-busy={searching}
          tabIndex={items.length ? 0 : -1}
          onKeyDown={onGridKey}
          className={cn(WIDE_GRID, FOCUS, searching && !going && 'opacity-50')}
        >
          {items.map((item) => <Found key={item.id} item={item} reads={reads} adult={adult} selected={item.id === selected} onSelect={open} />)}
          {searching && (going || !items.length) && <TilePlaces wide count={going ? 4 : 8} />}
        </div>
        {next && !problem && (
          <>
            {stopped && <p role="alert" className="mt-3 text-center text-xs text-destructive">{stopped}</p>}
            <MoreOnScroll key={key} onMore={() => void more()} loading={searching} failed={!!stopped} shown={items.length} />
          </>
        )}
      </section>

      {selected !== null && (
        <aside aria-label={t('The model on Hugging Face')} className="scroll-thin flex w-[clamp(320px,34vw,440px)] shrink-0 flex-col gap-2.5 overflow-y-auto border-l px-4 py-3">
          <ClosePage onClose={() => setSelected(null)} />
          <HubPage key={selected} id={selected} reads={reads} askToken={() => tokenRow.current?.click()} />
        </aside>
      )}
      </div>
    </div>
  )
}

/** A repository in the results. Its last line, what it means for this computer, is read once the
 * tile is in sight. */
function Found({ item, reads, adult, selected, onSelect }: { item: HubItem; reads: number; adult: boolean; selected: boolean; onSelect: (id: string) => void }) {
  const [about, setAbout] = useState<HubModel | null | undefined>(undefined)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!box.current) return
    let gone = false
    const watch = new IntersectionObserver((seen) => {
      if (!seen.some((one) => one.isIntersecting)) return
      watch.disconnect()
      void readAbout(item.id).then((found) => !gone && setAbout(found))
    })
    watch.observe(box.current)
    return () => {
      gone = true
      watch.disconnect()
    }
  }, [item.id, reads])
  return (
    <div ref={box} className="grid min-w-0">
      <ModelTile
        id={item.id}
        name={shortId(item.id)}
        picture={item.picture || about?.picture || ''}
        hidden={item.adult && !adult ? t('Adult preview hidden') : ''}
        letter={shortId(item.id).charAt(0)}
        wide
        selected={selected}
        onSelect={onSelect}
        lines={[
          [ownerOf(item.id), `↓ ${shortCount(item.downloads)}`].filter(Boolean).join(' · '),
          about === undefined ? '' : <Means key="means" item={item} about={about} />,
        ]}
      />
    </div>
  )
}

/** What a repository means here, in a few words. */
function Means({ item, about }: { item: HubItem; about: HubModel | null }): ReactNode {
  const from = item.baseModel ? shortId(item.baseModel) : ''
  if (!about) return item.gated ? t('Needs access') : from ? t('for {0}', from) : (PURPOSES[item.pipeline] ?? item.pipeline)
  if (about.language) return t('A language model: it does not run here')
  const { main, split } = sorted(about)
  // The model itself: a VAE or a text encoder that many share says nothing of it.
  if (main.some((group) => group.files.some((file) => file.here))) return <span className="text-chosen-text">{t('Already here')}</span>
  if (item.gated && !about.token) return t('Needs access')
  const big = main.find((group) => heavy(group.kind))
  const family = familyBy([big?.name, item.id, item.baseModel])
  const how = main.length ? unfit(family) : ''
  if (family && how) return <span className="text-warning" title={unfitWhy(family, how)}>{UNFIT_WORDS[how]}</span>
  if (big) {
    const file = advised(big, about.memory)
    const size = file.size ? shortSize(file.size) : ''
    const how = held(file.size, about.memory)
    if (how === 'no') return <span className="text-warning">{t('Too big for your card, {0}', size)}</span>
    if (how === 'part') return t('Slow on your card, {0}', size)
    return how ? t('Fits, {0}', size) : size
  }
  if (main.length) {
    const word = main[0].kind === 'loras' ? 'LoRA' : main[0].kind ? FOLDER_WORDS[main[0].kind] : ''
    return [word && from ? t('{0} for {1}', word, from) : word, main[0].files[0].size ? shortSize(main[0].files[0].size) : ''].filter(Boolean).join(' · ')
  }
  return split ? t('Split into parts: cannot be downloaded') : t('No model files in it')
}

const HELD_WORDS: Record<Exclude<Held, ''>, (memory: number) => string> = {
  whole: (memory) => t('Fits in the {0} GB of your card', memory),
  part: () => t('Slower: a part of it stays in the computer’s memory'),
  no: () => t('Does not fit in the video memory'),
}

/** Start a file's download; a kind the user chose goes before the one its name suggests. */
const fetchFile = (id: string, file: HubFile, kind: HubKind) => api.hfDownload(id, file.path, kind)

/** A repository: what it is, which of its files to take and what else it needs. */
function HubPage({ id, reads, askToken }: { id: string; reads: number; askToken: () => void }) {
  const [model, setModel] = useState<HubModel | null>(null)
  const [problem, setProblem] = useState('')
  const [all, setAll] = useState(false)
  /** What goes with the model: whether it is taken, and which of its files. */
  const [chosen, setChosen] = useState<Record<string, boolean>>({})
  const [other, setOther] = useState<Record<string, string>>({})
  const downloads = useStore((state) => state.downloads)
  const coming = downloads.filter((job) => job.source === 'huggingface' && job.model === id && (job.state === 'waiting' || job.state === 'running')).map((job) => job.remote)
  const [besideWrong, setBesideWrong] = useState('')
  const [tries, setTries] = useState(0)
  const seen = useStore((state) => state.modelsSeen) // one deleted or brought back: what is here is asked anew
  useEffect(() => {
    const control = new AbortController()
    api
      .hfModel(id, control.signal)
      .then((found) => {
        setModel(found)
        setProblem('')
      })
      .catch((error: Error) => !control.signal.aborted && setProblem(error.message))
    return () => control.abort()
  }, [id, reads, tries, seen])
  if (problem)
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-xs text-destructive">{problem}</p>
        <Button size="sm" variant="outline" onClick={() => { setProblem(''); setTries(tries + 1) }}>{t('Try again')}</Button>
      </div>
    )
  if (!model) return <p className="text-xs text-muted-foreground">{t('Reading its files…')}</p>
  const { main, beside, split } = sorted(model)
  const count = main.reduce((sum, group) => sum + group.files.length, 0)
  // The first models whole; a repository of a hundred files is not laid out at once.
  const few: FileGroup[] = []
  for (const group of main) if (all || few.reduce((sum, one) => sum + one.files.length, 0) < MOST_FILES) few.push(all ? group : { ...group, files: group.files.slice(0, MOST_FILES) })
  const fileOf = (group: FileGroup) => group.files.find((file) => file.path === other[`${group.kind} ${group.name}`]) ?? advised(group, model.memory)
  const comes = (group: FileGroup) => chosen[`${group.kind} ${group.name}`] ?? needed(group, beside)
  const lacking = beside.filter((group) => !group.files.some((file) => file.here || coming.includes(file.path)) && comes(group))
  const takeBeside = async () => {
    // One that cannot come does not keep the others from coming.
    const wrong: string[] = []
    for (const group of lacking) await fetchFile(model.id, fileOf(group), group.kind as HubKind).catch((error: Error) => wrong.push(error.message))
    if (wrong.length) throw new Error(wrong.join(' '))
  }
  const take = async (file: HubFile, kind: HubKind) => {
    await fetchFile(model.id, file, kind)
    // A diffusion model makes nothing without its text encoder and VAE.
    if (kind === 'diffusion_models') await takeBeside()
  }
  // The model is here already and something it needs is not: that is taken by itself.
  const familyOf = (group: FileGroup) => (heavy(group.kind) || group.kind === 'loras' ? familyBy([group.name, model.id, model.baseModel]) : null)
  const unfitOf = (group: FileGroup) => unfit(familyOf(group))
  const stranger = main.map((group) => ({ family: familyOf(group), how: unfitOf(group) })).find((one) => one.how)
  // What a model in parts needs and this repository does not have.
  const inParts = main.find((group) => group.kind === 'diffusion_models')
  const elsewhere = inParts ? partWords(familyOf(inParts), beside.map((group) => group.kind)) : ''
  const mainHere = main.some((group) => group.kind === 'diffusion_models' && group.files.some((file) => file.here))
  return (
    <>
      <div className="flex items-start gap-2">
        <h2 className="min-w-0 flex-1 break-words text-base font-bold leading-snug">{shortId(model.id)}</h2>
        <a href={`https://huggingface.co/${model.id}`} target="_blank" rel="noreferrer" className={cn(QUIET_LINK, 'flex shrink-0 items-center gap-1 pt-1')}>
          {t('On Hugging Face')}<ExternalLink className="size-3" aria-hidden />
        </a>
      </div>
      <p className="text-xs text-muted-foreground">
        {[ownerOf(model.id), model.updated && ago(model.updated) && t('updated {0}', ago(model.updated)), model.license && t('licence {0}', model.license), `↓ ${shortCount(model.downloads)}`, `♥ ${shortCount(model.likes)}`].filter(Boolean).join(' · ')}
      </p>
      {model.language ? (
        <p role="note" className="text-xs leading-snug">
          {t('This is a language model: it writes text, not pictures, and NyxDiffusion does not run it. Download a file only if an image model names it as its text encoder.')}
        </p>
      ) : (
        DOES[model.pipeline] && <p className="text-sm">{DOES[model.pipeline]}</p>
      )}
      {model.elsewhere && (
        <a href={model.elsewhere} title={model.elsewhere} target="_blank" rel="noreferrer" className={cn(QUIET_LINK, 'flex max-w-full items-center gap-1 self-start')}>
          <span className="truncate">{t('A picture of it on {0}', new URL(model.elsewhere).hostname)}</span>
          <ExternalLink className="size-3 shrink-0" aria-hidden />
        </a>
      )}
      {stranger?.family && stranger.how && <p role="note" className="text-xs leading-snug text-warning">{unfitWhy(stranger.family, stranger.how)}</p>}
      {model.gated && (
        <p className="text-xs leading-snug">
          <Lock className="mr-1 inline size-3" aria-hidden />
          {model.token ? t('Restricted: download is available once your account has been granted access.') : t('Restricted: request access on its page, then save your token here.')}{' '}
          {!model.token && (
            <button type="button" className={QUIET_LINK} onClick={askToken}>
              {t('Set the token')}</button>
          )}
        </p>
      )}
      {!main.length && !beside.length ? (
        <p className="text-xs text-muted-foreground">{split ? t('The model here is split in parts, and those are not taken. Look for one in a single file: “Comfy-Org” often has it.') : t('No model files in it.')}</p>
      ) : (
        <section aria-label={t('Model files')} className="flex flex-col gap-2">
          <h3 className="mt-1 text-sm font-semibold">{count > 1 ? t('Which file to take') : t('The file')}</h3>
          {few.map((group) => {
            // Which of a model's files, not which of many models: marked at each of eight it advises nothing.
            const best = !unfitOf(group) && heavy(group.kind) && group.files.length > 1 && main.length < 3 ? advised(group, model.memory) : null
            return <Files key={`${group.kind} ${group.name}`} id={model.id} group={group} memory={model.memory} best={best} unfit={unfitOf(group)} take={take} />
          })}
          {!all && count > few.reduce((sum, group) => sum + group.files.length, 0) && (
            <button type="button" className={cn(QUIET_LINK, 'flex items-center gap-1 self-start')} onClick={() => setAll(true)}>
              <ChevronRight className="size-3" aria-hidden />
              {t('All files ({0})', count)}
            </button>
          )}
          {split > 0 && <p className="text-2xs text-muted-foreground">{t('{0} {0|file is a part|files are parts} of a model split in several: those are not taken.', split)}</p>}
        </section>
      )}
      {beside.length > 0 && (
        <section aria-label={t('It also needs')} className="flex flex-col gap-1.5">
          <h3 className="mt-1 text-sm font-semibold">{t('It also needs')}</h3>
          <ul className="flex flex-col gap-1.5">
            {beside.map((group) => {
              const here = group.files.find((file) => file.here)
              const file = here ?? fileOf(group)
              const word = group.kind === 'vae' ? 'VAE' : t('Text encoder')
              const on = comes(group)
              return (
                <li key={`${group.kind} ${group.name}`} className="flex min-h-8 items-center gap-2 text-xs">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span>{[word, file.size ? shortSize(file.size) : ''].filter(Boolean).join(' · ')}</span>
                    <span className="truncate text-2xs text-muted-foreground" title={file.path}>{group.name}</span>
                  </span>
                  {here ? (
                    <span className="shrink-0 text-chosen-text">{t('already here')}</span>
                  ) : (
                    <>
                      {on && group.files.length > 1 && (
                        <Select
                          label={t('Which {0}', word)}
                          className="h-7 w-28 text-xs"
                          value={file.path}
                          onValueChange={(path) => setOther((was) => ({ ...was, [`${group.kind} ${group.name}`]: path }))}
                          items={group.files.map((one) => ({ value: one.path, label: precision(one.path) || baseName(one.path) }))}
                        />
                      )}
                      <SwitchField label={on ? t('comes with it') : t('not taken')} name={`${group.name}: ${on ? t('comes with it') : t('not taken')}`} checked={on} onChange={(next) => setChosen((was) => ({ ...was, [`${group.kind} ${group.name}`]: next }))} />
                    </>
                  )}
                </li>
              )
            })}
          </ul>
          {mainHere && lacking.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() => {
                setBesideWrong('')
                void takeBeside().catch((error: Error) => setBesideWrong(error.message)).then(() => useStore.getState().readDownloads())
              }}
            >
              {t('Download what is missing')}
            </Button>
          )}
          {besideWrong && <p role="alert" className="text-2xs text-destructive">{besideWrong}</p>}
        </section>
      )}
      {elsewhere && <p className="text-xs leading-snug">{t('It needs parts that are not in this repository, if you do not have them yet: {0}.', elsewhere)}</p>}
      <p className="text-2xs text-muted-foreground">{t('Check the licence on its page before you use a model.')}</p>
    </>
  )
}

/** So many files of a repository are shown before `All files`. */
const MOST_FILES = 8

/** One model of a repository in its precisions, and the folder they go to. */
function Files({ id, group, memory, best, unfit, take }: { id: string; group: FileGroup; memory: number | undefined; best: HubFile | null; unfit: 'no' | 'maybe' | ''; take: (file: HubFile, kind: HubKind) => Promise<void> }) {
  const [kind, setKind] = useState<HubKind | ''>(group.kind)
  const [placing, setPlacing] = useState(!group.kind)
  const alone = group.files.length < 2
  return (
    <div role="group" aria-label={group.name} className="flex flex-col gap-1.5">
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        {!alone && <h4 className="min-w-0 break-all text-xs text-muted-foreground">{group.name}</h4>}
        {kind && !placing && group.files.some((file) => !file.here) && (
          <button type="button" title={t('Choose another folder')} onClick={() => setPlacing(true)} className={cn('shrink-0 text-2xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline', FOCUS)}>
            {t('goes to: {0}', FOLDER_WORDS[kind])}</button>
        )}
      </div>
      {placing && (
        <Select
          label={t('Where it goes')}
          className="h-7 w-full text-xs"
          value={kind || 'none'}
          onValueChange={(value) => setKind(value === 'none' ? '' : (value as HubKind))}
          options={['none', ...HUB_KINDS]}
          renderOption={(value) => (value === 'none' ? t('Where it goes…') : FOLDER_WORDS[value as HubKind])}
        />
      )}
      <ul className="flex flex-col gap-1.5">
        {group.files.map((file) => <FileRow key={file.path} id={id} file={file} kind={kind} alone={alone} memory={memory} best={best === file} unfit={unfit} take={take} />)}
      </ul>
    </div>
  )
}

/** One file: its precision and size, how it goes with this computer, and `Download`. */
function FileRow({ id, file, kind, alone, memory, best, unfit, take }: {
  id: string
  file: HubFile
  kind: HubKind | ''
  /** The only one of its model: called by its name, for a precision tells nothing alone. */
  alone: boolean
  memory: number | undefined
  best: boolean
  /** Of a family that is not put together here: said in the place of how it fits the card. */
  unfit: 'no' | 'maybe' | ''
  take: (file: HubFile, kind: HubKind) => Promise<void>
}) {
  const jobs = useStore((state) => state.downloads)
  const [problem, setProblem] = useState('')
  const [asking, setAsking] = useState(false)
  const busy = jobs.some((job) => job.source === 'huggingface' && job.model === id && job.remote === file.path && (job.state === 'waiting' || job.state === 'running'))
  const how = heavy(kind) ? held(file.size, memory) : ''
  const gigabytes = Math.round((memory ?? 0) / 1024 ** 3)
  const download = async () => {
    if (!kind) return
    setProblem('')
    setAsking(true)
    try {
      await take(file, kind)
    } catch (error) {
      setProblem((error as Error).message)
    }
    setAsking(false)
    await useStore.getState().readDownloads()
  }
  const name = (!alone && precision(file.path)) || baseName(file.path)
  return (
    <li className={cn('flex flex-col gap-1.5 rounded-md border px-3 py-2', best ? 'border-chosen' : 'border-border')}>
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-xs" title={file.path}>
            <b className="font-semibold">{name}</b>
            {file.size !== null && <span className="ml-1.5 tabular-nums text-muted-foreground">{shortSize(file.size)}</span>}
          </span>
          {unfit ? <span className="text-2xs text-warning">{UNFIT_WORDS[unfit]}</span> : how && <span className={cn('text-2xs', how === 'no' ? 'text-warning' : 'text-muted-foreground')}>{best && how === 'whole' ? t('Take this one: it fits in the {0} GB of your card', gigabytes) : HELD_WORDS[how](gigabytes)}</span>}
        </div>
        {file.here ? (
          <>
            <span className="shrink-0 text-xs text-chosen-text" title={file.here}>{t('already here')}</span>
            <DeleteFile kind={kind} path={file.here} />
          </>
        ) : (
          <Button variant="outline" size="sm" busy={asking} disabled={!kind || busy} onClick={() => void download()}>{busy ? t('Queued') : t('Download')}</Button>
        )}
      </div>
      {problem && <span role="alert" className="text-2xs text-destructive">{problem}</span>}
    </li>
  )
}
