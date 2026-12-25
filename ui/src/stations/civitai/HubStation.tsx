import { useEffect, useRef, useState, type RefObject } from 'react'
import { Popover } from 'radix-ui'
import { ArrowDown, ArrowUp, KeyRound, Lock, Search } from 'lucide-react'

import { api } from '@/api'
import { Select, SwitchField } from '@/components/ui/controls'
import { shortCount, shortSize } from '@/lib/civitai'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { CivitaiKey, HubFile, HubItem, HubKind, HubModel } from '@/types'

import { BORDERED, CHIP, ClosePage, QUIET_LINK, chipLook } from './CivitaiStation'

/* The Hugging Face tab of the Catalog: only what
 * runs here unless all of the Hub is asked for, as a table; a repository's model files and where
 * each goes; the token. */

const LINE = 'h-px shrink-0 bg-border'

export const HUB_KINDS: HubKind[] = ['checkpoints', 'loras', 'embeddings', 'diffusion_models', 'text_encoders', 'vae']
export const HUB_KIND_WORDS: Record<HubKind, string> = {
  checkpoints: t('Checkpoints'),
  loras: t('LoRAs'),
  embeddings: t('Embeddings'),
  diffusion_models: t('Diffusion models'),
  text_encoders: t('Text encoders'),
  vae: t('VAEs'),
}
/** What a model makes, by the Hub's own names: these are the ones that run here. */
const PURPOSES: Record<string, string> = {
  'text-to-image': t('Text to image'),
  'image-to-image': t('Image editing'),
  'text-to-video': t('Text to video'),
  'image-to-video': t('Image to video'),
  'text-to-audio': t('Audio'),
  'image-to-3d': '3D',
}
const TYPES = [
  { value: '', label: t('Any') },
  { value: 'lora', label: 'LoRA' },
  { value: 'controlnet', label: 'ControlNet' },
  { value: 'vae', label: 'VAE' },
  { value: 'textual_inversion', label: t('Embedding') },
]
const FORMATS = [
  { value: '', label: t('Any') },
  { value: 'safetensors', label: 'safetensors' },
  { value: 'gguf', label: 'GGUF' },
]
const SORTS = [
  { value: 'downloads', label: t('Most downloaded') },
  { value: 'likes', label: t('Most liked') },
  { value: 'trendingScore', label: t('Trending') },
  { value: 'lastModified', label: t('Newest') },
]

type Column = 'id' | 'pipeline' | 'downloads' | 'likes' | 'updated'
/** The columns the Hub itself sorts by, all of its models and not only the ones on the page. */
const HUB_SORT: Partial<Record<Column, string>> = { downloads: 'downloads', likes: 'likes', updated: 'lastModified' }
const COLUMNS: { id: Column; label: string; look: string }[] = [
  { id: 'id', label: t('Model'), look: 'text-left' },
  { id: 'pipeline', label: t('Purpose'), look: 'w-36 text-left' },
  { id: 'downloads', label: t('Downloads'), look: 'w-28 text-right' },
  { id: 'likes', label: t('Likes'), look: 'w-24 text-right' },
  { id: 'updated', label: t('Updated'), look: 'w-28 text-right' },
]

/** `asked`: a purpose another station opened it with; `at` tells one time from the next. */
export function HubStation({ asked: from }: { asked?: { value: string; at: number } }) {
  const [words, setWords] = useState('')
  const [asked, setAsked] = useState('')
  const [purpose, setPurpose] = useState(from?.value ?? '')
  useEffect(() => {
    if (from?.value) setPurpose(from.value)
  }, [from])
  const [type, setType] = useState('')
  const [format, setFormat] = useState('')
  const [all, setAll] = useState(false)
  const [sort, setSort] = useState('downloads')
  // The page's own order, by a name: the Hub has none for it.
  const [byName, setByName] = useState<'' | 'id' | 'pipeline'>('')
  const [items, setItems] = useState<HubItem[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [problem, setProblem] = useState('')
  const [nonce, setNonce] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const tokenRow = useRef<HTMLButtonElement>(null)
  const newest = useRef(0)

  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(words), 400)
    return () => window.clearTimeout(timer)
  }, [words])

  useEffect(() => {
    // A pasted link or name of a repository opens it.
    const named = asked.trim().match(/^(?:https?:\/\/(?:www\.)?huggingface\.co\/)?([A-Za-z0-9][\w.-]{0,95}\/[A-Za-z0-9][\w.-]{0,95})\/?(?:[?#].*)?$/)
    if (named && asked.includes('/')) setSelected(named[1])
  }, [asked])

  const query = { q: asked.trim(), purpose, type, format, sort, all: all ? '1' : '' }
  const key = JSON.stringify([query, nonce])
  useEffect(() => {
    const control = new AbortController()
    newest.current += 1
    setSearching(true)
    setProblem('')
    api
      .hfSearch(query, control.signal)
      .then((found) => {
        setItems(found.models)
        setNext(found.next)
      })
      .catch((error: Error) => {
        if (control.signal.aborted) return
        setItems([])
        setNext(null)
        setProblem(error.message)
      })
      .finally(() => !control.signal.aborted && setSearching(false))
    return () => control.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  const more = async () => {
    if (!next) return
    const mine = newest.current
    setSearching(true)
    try {
      const found = await api.hfSearch({ ...query, cursor: next })
      // Asked for something else meanwhile: this page belongs to the search before.
      if (mine !== newest.current) return
      setItems((was) => [...was, ...found.models.filter((item) => !was.some((old) => old.id === item.id))])
      setNext(found.next)
    } catch (error) {
      if (mine === newest.current) setProblem((error as Error).message)
    } finally {
      if (mine === newest.current) setSearching(false)
    }
  }

  const rows = byName ? [...items].sort((a, b) => a[byName].localeCompare(b[byName]) || a.id.localeCompare(b.id)) : items
  const order = byName || COLUMNS.find((one) => HUB_SORT[one.id] === sort)?.id
  const select = 'h-[30px] text-xs'
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <aside aria-label={t('Search Hugging Face')} className="scroll-thin flex w-[280px] shrink-0 flex-col gap-3 overflow-y-auto border-r p-3">
        <label className="relative block">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            aria-label={t('Search Hugging Face')}
            placeholder={t('Words, or owner/name')}
            value={words}
            onChange={(event) => setWords(event.target.value)}
            className="h-[30px] w-full rounded-md border border-input bg-transparent pl-7 pr-2 text-xs outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          />
        </label>
        <div role="group" aria-label={t('Purpose')} className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{t('Purpose')}</span>
          <div className="flex flex-wrap gap-1.5">
            {[['', t('Any')], ...Object.entries(PURPOSES)].map(([value, label]) => (
              <button key={value} type="button" aria-pressed={purpose === value} onClick={() => setPurpose(value)} className={cn(CHIP, chipLook(purpose === value))}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex min-w-0 flex-col gap-1">
            <span className="text-xs text-muted-foreground">{t('Type')}</span>
            <Select label={t('Type')} className={select} value={type || 'any'} onValueChange={(value) => setType(value === 'any' ? '' : value)} options={TYPES.map((one) => one.value || 'any')} renderOption={(value) => TYPES.find((one) => (one.value || 'any') === value)?.label} />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className="text-xs text-muted-foreground">{t('Format')}</span>
            <Select label={t('Format')} className={select} value={format || 'any'} onValueChange={(value) => setFormat(value === 'any' ? '' : value)} options={FORMATS.map((one) => one.value || 'any')} renderOption={(value) => FORMATS.find((one) => (one.value || 'any') === value)?.label} />
          </label>
        </div>
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t('Sort')}</span>
          <Select
            label={t('Sort')}
            className={select}
            value={sort}
            onValueChange={(value) => {
              setByName('')
              setSort(value)
            }}
            options={SORTS.map((one) => one.value)}
            renderOption={(value) => SORTS.find((one) => one.value === value)?.label}
          />
        </label>
        <SwitchField label={t('Everything on Hugging Face')} hint={t('Also models NyxDiffusion does not run: language models, translation, speech recognition')} checked={all} onChange={setAll} />
        <div className="mt-auto flex flex-col gap-3 pt-1">
          <div className={LINE} />
          <TokenRow trigger={tokenRow} />
        </div>
      </aside>

      <section aria-label={t('Results')} className="scroll-thin min-w-0 flex-1 overflow-y-auto px-4 pb-3">
        {problem ? (
          <div className="flex flex-col items-start gap-1.5 pt-3 text-xs">
            <span className="text-destructive">{problem}</span>
            <button type="button" className={QUIET_LINK} onClick={() => setNonce((count) => count + 1)}>
              {t('Try again')}</button>
          </div>
        ) : !searching && !items.length ? (
          <p className="pt-3 text-xs text-muted-foreground">
            {t('Nothing on Hugging Face matches.')}{' '}
            {!all && (
              <button type="button" className={QUIET_LINK} onClick={() => setAll(true)}>
                {t('Search everything on it')}</button>
            )}
          </p>
        ) : null}
        {searching && items.length === 0 && <p className="pt-3 text-xs text-muted-foreground">{t('Searching Hugging Face…')}</p>}
        {items.length > 0 && (
          <table aria-label={t('Models on Hugging Face')} className={cn('w-full table-fixed border-collapse text-xs', searching && 'opacity-50')}>
            <thead className="sticky top-0 z-10 bg-background">
              <tr className="border-b">
                {COLUMNS.map(({ id, label, look }) => {
                  // Beside an open model a narrow window keeps the columns that say most.
                  const spare = (id === 'likes' || id === 'updated') && selected !== null
                  const Arrow = id === 'id' || id === 'pipeline' ? ArrowUp : ArrowDown
                  return (
                    <th key={id} scope="col" aria-sort={order === id ? (Arrow === ArrowUp ? 'ascending' : 'descending') : undefined} className={cn('px-2 py-2 font-normal', look, spare && 'hidden xl:table-cell')}>
                      <button
                        type="button"
                        onClick={() => {
                          const own = HUB_SORT[id]
                          setByName(own ? '' : (id as 'id' | 'pipeline'))
                          if (own) setSort(own)
                        }}
                        className={cn('inline-flex items-center gap-1 outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', order === id ? 'font-semibold text-foreground' : 'text-muted-foreground')}
                      >
                        {label}
                        {order === id && <Arrow className="size-3" aria-hidden />}
                      </button>
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => {
                const spare = selected !== null && 'hidden xl:table-cell'
                return (
                  <tr
                    key={item.id}
                    aria-selected={item.id === selected}
                    onClick={() => setSelected(item.id)}
                    className={cn('cursor-pointer border-b border-divider hover:bg-accent', item.id === selected && 'bg-selected')}
                  >
                    <td className="px-2 py-2">
                      <button type="button" title={item.id} className="flex max-w-full items-center gap-1.5 text-left font-semibold outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                        <span className="truncate">{item.id}</span>
                        {item.gated && <Lock aria-label={t('gated')} className="size-3 shrink-0 text-muted-foreground" />}
                      </button>
                    </td>
                    <td className="truncate px-2 text-muted-foreground" title={item.pipeline}>{PURPOSES[item.pipeline] ?? (item.pipeline || '—')}</td>
                    <td className="px-2 text-right tabular-nums">{shortCount(item.downloads)}</td>
                    <td className={cn('px-2 text-right tabular-nums', spare)}>{shortCount(item.likes)}</td>
                    <td className={cn('px-2 text-right tabular-nums text-muted-foreground', spare)}>{item.updated.slice(0, 10)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
        {next && !problem && (
          <button type="button" disabled={searching} onClick={() => void more()} className={cn(BORDERED, 'mt-4 w-auto px-3')}>
            {t('Show more')}</button>
        )}
      </section>

      {selected !== null && (
        <aside aria-label={t('The model on Hugging Face')} className="scroll-thin flex w-[clamp(320px,34vw,440px)] shrink-0 flex-col gap-2.5 overflow-y-auto border-l px-4 py-3">
          <ClosePage onClose={() => setSelected(null)} />
          <HubPage key={selected} id={selected} askToken={() => tokenRow.current?.click()} />
        </aside>
      )}
    </div>
  )
}

/** A repository: what it is, and each model file with where it goes and a download. */
function HubPage({ id, askToken }: { id: string; askToken: () => void }) {
  const [model, setModel] = useState<HubModel | null>(null)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    const control = new AbortController()
    api
      .hfModel(id, control.signal)
      .then(setModel)
      .catch((error: Error) => !control.signal.aborted && setProblem(error.message))
    return () => control.abort()
  }, [id])
  if (problem) return <p className="text-xs text-destructive">{problem}</p>
  if (!model) return <p className="text-xs text-muted-foreground">{t('Reading its files…')}</p>
  const link = `https://huggingface.co/${model.id}`
  return (
    <>
      <h2 className="break-all text-sm font-semibold">{model.id}</h2>
      <p className="text-2xs text-muted-foreground">
        {[model.pipeline, model.license && t('licence {0}', model.license), `↓ ${shortCount(model.downloads)}`, `♥ ${shortCount(model.likes)}`].filter(Boolean).join(' · ')}
      </p>
      {model.tags.length > 0 && <p className="text-2xs text-muted-foreground">{model.tags.join(', ')}</p>}
      <a href={link} target="_blank" rel="noreferrer" className={cn(QUIET_LINK, 'self-start')}>
        {t('Its page on Hugging Face')}</a>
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
      {model.language && (
        <p role="note" className="text-xs leading-snug">
          {t('This is a language model: it writes text, not pictures, and NyxDiffusion does not run it. Download a file only if an image model names it as its text encoder.')}
        </p>
      )}
      <div className={LINE} />
      {model.files.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('No model files in it.')}</p>
      ) : (
        <ul aria-label={t('Model files')} className="flex flex-col gap-2">
          {model.files.map((file) => (
            <FileRow key={file.path} id={model.id} file={file} />
          ))}
        </ul>
      )}
      <p className="text-2xs text-muted-foreground">{t('Check the licence on its page before you use a model.')}</p>
    </>
  )
}

function FileRow({ id, file }: { id: string; file: HubFile }) {
  const jobs = useStore((state) => state.downloads)
  const [kind, setKind] = useState<HubKind | ''>(file.kind)
  const [problem, setProblem] = useState('')
  const busy = jobs.some((job) => job.source === 'huggingface' && job.model === id && job.remote === file.path && (job.state === 'waiting' || job.state === 'running'))
  const download = async () => {
    if (!kind) return
    setProblem('')
    try {
      await api.hfDownload(id, file.path, kind)
    } catch (error) {
      setProblem((error as Error).message)
    }
    await useStore.getState().readDownloads()
  }
  return (
    <li className="flex flex-col gap-1">
      <span className="break-all text-xs">{file.path}</span>
      <span className="text-2xs text-muted-foreground">
        {[file.size !== null ? shortSize(file.size) : '', file.sha256 ? 'sha256' : t('checked by size')].filter(Boolean).join(' · ')}
      </span>
      {file.split ? (
        <span className="text-2xs text-muted-foreground">{t('One part of a model split in several: not taken.')}</span>
      ) : (
        <div className="flex items-center gap-2">
          <Select
            label={t('Where it goes')}
            className="h-7 w-[170px] text-xs"
            value={kind || 'none'}
            onValueChange={(value) => setKind(value === 'none' ? '' : (value as HubKind))}
            options={['none', ...HUB_KINDS]}
            renderOption={(value) => (value === 'none' ? t('Where it goes…') : HUB_KIND_WORDS[value as HubKind])}
          />
          <button type="button" disabled={!kind || busy} onClick={() => void download()} className={cn(BORDERED, 'h-7 w-auto px-3')}>
            {busy ? t('Queued') : t('Download')}</button>
        </div>
      )}
      {problem && <span className="text-2xs text-destructive">{problem}</span>}
    </li>
  )
}

/** The token: optional, needed for gated models and for more requests. */
function TokenRow({ trigger }: { trigger: RefObject<HTMLButtonElement | null> }) {
  const [key, setKey] = useState<CivitaiKey | null>(null)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [problem, setProblem] = useState('')
  useEffect(() => {
    api
      .hfKey()
      .then(setKey)
      .catch(() => setKey({ set: false, from: '', end: '' }))
  }, [])
  const keep = async (value: string) => {
    setProblem('')
    try {
      setKey(await api.setHfKey(value))
      setText('')
      setOpen(false)
    } catch (error) {
      setProblem((error as Error).message)
    }
  }
  const from = key?.from ?? ''
  return (
    <Popover.Root open={open} onOpenChange={(next) => (setOpen(next), next || (setText(''), setProblem('')))}>
      <Popover.Trigger asChild>
        <button ref={trigger} type="button" className="flex items-center gap-2 text-left text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
          <KeyRound className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            {from ? t('Token set') : t('No token')}
          </span>
          <span className="shrink-0 text-muted-foreground underline-offset-2 hover:underline">{from === 'environment' ? t('Details') : from ? t('Change') : t('Set')}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content data-keeps-panels side="top" align="start" sideOffset={8} className="z-50 flex w-[300px] flex-col gap-2 rounded-lg border bg-card p-3 text-xs shadow-lg outline-none">
          {from === 'environment' ? (
            <p className="leading-snug text-muted-foreground">{t('The token ends in {0}.', key?.end)}{' '}{t('HF_TOKEN is set in the engine\'s environment and overrides a saved token. Change it there.')}</p>
          ) : (
            <>
              <p className="leading-snug text-muted-foreground">{from === 'file' && `${t('The token ends in {0}.', key?.end)} `}{t('Search and most downloads work without one. Gated models need it; a read token is enough.')}</p>
              <input
                autoFocus
                type="password"
                autoComplete="off"
                aria-label={t('Paste a token')}
                placeholder="hf_…"
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => event.key === 'Enter' && text.trim() && void keep(text)}
                className="h-[30px] rounded-md border border-input bg-transparent px-2 text-xs outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
              />
              {problem && <p className="text-destructive">{problem}</p>}
              <div className="flex items-center gap-3">
                <button type="button" disabled={!text.trim()} className={cn(BORDERED, 'w-auto')} onClick={() => void keep(text)}>
                  {t('Keep')}</button>
                {from === 'file' && (
                  <button type="button" className={QUIET_LINK} onClick={() => void keep('')}>
                    {t('Remove token')}</button>
                )}
              </div>
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
