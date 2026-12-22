import { useEffect, useRef, useState, type RefObject } from 'react'
import { Popover } from 'radix-ui'
import { KeyRound, Lock, Search } from 'lucide-react'

import { api } from '@/api'
import { Select } from '@/components/ui/controls'
import { shortCount, shortSize } from '@/lib/civitai'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { CivitaiKey, HubFile, HubItem, HubKind, HubModel } from '@/types'

import { BORDERED, CHIP, QUIET_LINK, chipLook } from './CivitaiStation'
import { DownloadsPart } from './LeftParts'

/* Hugging Face on the Civitai station (ROADMAP 3a): the same three columns, its own search, a
 * repository's model files and where each goes, the token. Laid out as the Civitai station is:
 * no design of its own. */

export type Source = 'civitai' | 'huggingface'
const SOURCE_KEY = 'nyxdiffusion.models.source'
const LINE = 'h-px shrink-0 bg-border'

export function storedSource(): Source {
  try {
    return localStorage.getItem(SOURCE_KEY) === 'huggingface' ? 'huggingface' : 'civitai'
  } catch {
    return 'civitai'
  }
}

export function keepSource(source: Source) {
  try {
    localStorage.setItem(SOURCE_KEY, source)
  } catch {
    // A page that cannot keep it asks again next time.
  }
}

/** The two sources as chips, above the search. */
export function SourceSwitch({ source, onChange }: { source: Source; onChange: (source: Source) => void }) {
  return (
    <div role="group" aria-label={t('Source')} className="flex gap-1.5">
      {(['civitai', 'huggingface'] as const).map((one) => (
        <button key={one} type="button" aria-pressed={source === one} onClick={() => onChange(one)} className={cn(CHIP, chipLook(source === one))}>
          {one === 'civitai' ? 'Civitai' : 'Hugging Face'}
        </button>
      ))}
    </div>
  )
}

export const HUB_KINDS: HubKind[] = ['checkpoints', 'loras', 'embeddings', 'diffusion_models', 'text_encoders', 'vae']
export const HUB_KIND_WORDS: Record<HubKind, string> = {
  checkpoints: t('Checkpoints'),
  loras: t('LoRAs'),
  embeddings: t('Embeddings'),
  diffusion_models: t('Diffusion models'),
  text_encoders: t('Text encoders'),
  vae: t('VAEs'),
}
const FILTERS = [
  { value: '', label: t('All') },
  { value: 'text-to-image', label: t('Text to image') },
  { value: 'lora', label: 'LoRA' },
  { value: 'gguf', label: 'GGUF' },
]
const SORTS = [
  { value: 'downloads', label: t('Most downloaded') },
  { value: 'likes', label: t('Most liked') },
  { value: 'trendingScore', label: t('Trending') },
  { value: 'lastModified', label: t('Newest') },
]

export function HubStation({ source, onSource }: { source: Source; onSource: (source: Source) => void }) {
  const [words, setWords] = useState('')
  const [asked, setAsked] = useState('')
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState('downloads')
  const [items, setItems] = useState<HubItem[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [problem, setProblem] = useState('')
  const [nonce, setNonce] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const tokenRow = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(words), 400)
    return () => window.clearTimeout(timer)
  }, [words])

  useEffect(() => {
    // A pasted link or name of a repository opens it.
    const named = asked.trim().match(/^(?:https?:\/\/(?:www\.)?huggingface\.co\/)?([A-Za-z0-9][\w.-]{0,95}\/[A-Za-z0-9][\w.-]{0,95})\/?(?:[?#].*)?$/)
    if (named && asked.includes('/')) setSelected(named[1])
  }, [asked])

  useEffect(() => {
    const control = new AbortController()
    setSearching(true)
    setProblem('')
    api
      .hfSearch({ q: asked.trim(), filter, sort }, control.signal)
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
  }, [asked, filter, sort, nonce])

  useEffect(() => {
    void useStore.getState().readDownloads()
  }, [])

  const more = async () => {
    if (!next) return
    setSearching(true)
    try {
      const found = await api.hfSearch({ q: asked.trim(), filter, sort, cursor: next })
      setItems((was) => [...was, ...found.models.filter((item) => !was.some((old) => old.id === item.id))])
      setNext(found.next)
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      setSearching(false)
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <aside aria-label={t('Search Hugging Face')} className="scroll-thin flex w-[280px] shrink-0 flex-col gap-3 overflow-y-auto border-r p-3">
        <SourceSwitch source={source} onChange={onSource} />
        <label className="relative block">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            aria-label={t('Search Hugging Face')}
            placeholder={t('Words, or owner/name')}
            value={words}
            onChange={(event) => setWords(event.target.value)}
            className="h-[30px] w-full rounded-md border border-input bg-transparent pl-7 pr-2 text-xs outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60"
          />
        </label>
        <div role="group" aria-label={t('Kind')} className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{t('Kind')}</span>
          <div className="flex flex-wrap gap-1.5">
            {FILTERS.map((one) => (
              <button key={one.value} type="button" aria-pressed={filter === one.value} onClick={() => setFilter(one.value)} className={cn(CHIP, chipLook(filter === one.value))}>
                {one.label}
              </button>
            ))}
          </div>
        </div>
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t('Sort')}</span>
          <Select
            label={t('Sort')}
            className="h-[30px] text-xs"
            value={sort}
            onValueChange={setSort}
            options={SORTS.map((one) => one.value)}
            renderOption={(value) => SORTS.find((one) => one.value === value)?.label}
          />
        </label>
        <div className={LINE} />
        <DownloadsPart />
        <div className="mt-auto flex flex-col gap-3 pt-1">
          <div className={LINE} />
          <TokenRow trigger={tokenRow} />
        </div>
      </aside>

      <section aria-label={t('Results')} className="scroll-thin min-w-0 flex-1 overflow-y-auto px-4 py-3">
        {problem ? (
          <div className="flex flex-col items-start gap-1.5 text-xs">
            <span className="text-destructive">{problem}</span>
            <button type="button" className={QUIET_LINK} onClick={() => setNonce((count) => count + 1)}>
              {t('Try again')}</button>
          </div>
        ) : !searching && !items.length ? (
          <p className="text-xs text-muted-foreground">{t('Nothing on Hugging Face matches.')}</p>
        ) : null}
        {searching && items.length === 0 && <p className="text-xs text-muted-foreground">{t('Searching Hugging Face…')}</p>}
        <ul role="listbox" aria-label={t('Models on Hugging Face')} className={cn('flex flex-col', searching && 'opacity-50')}>
          {items.map((item) => (
            <li
              key={item.id}
              role="option"
              aria-selected={item.id === selected}
              onClick={() => setSelected(item.id)}
              className={cn('flex cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1.5 hover:bg-accent', item.id === selected && 'bg-secondary')}
            >
              <span className="flex items-center gap-1.5 text-xs font-semibold">
                <span className="truncate">{item.id}</span>
                {item.gated && <Lock aria-label={t('gated')} className="size-3 shrink-0 text-muted-foreground" />}
              </span>
              <span className="truncate text-2xs text-muted-foreground">
                {[item.pipeline, `↓ ${shortCount(item.downloads)}`, `♥ ${shortCount(item.likes)}`, item.updated.slice(0, 10)].filter(Boolean).join(' · ')}
              </span>
            </li>
          ))}
        </ul>
        {next && !problem && (
          <button type="button" disabled={searching} onClick={() => void more()} className={cn(BORDERED, 'mt-4 w-auto px-3')}>
            {t('Show more')}</button>
        )}
      </section>

      <aside aria-label={t('The model on Hugging Face')} className="scroll-thin flex w-[440px] shrink-0 flex-col gap-2.5 overflow-y-auto border-l px-4 py-3">
        {selected === null ? (
          <p className="text-xs text-muted-foreground">{t('Choose a model to see its files.')}</p>
        ) : (
          <HubPage key={selected} id={selected} askToken={() => tokenRow.current?.click()} />
        )}
      </aside>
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
        <button ref={trigger} type="button" className="flex items-center gap-2 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
          <KeyRound className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            {from === 'environment' ? t('Token from the environment …{0}', key?.end) : from === 'file' ? t('Token …{0}', key?.end) : t('No token')}
          </span>
          {from !== 'environment' && <span className="shrink-0 text-muted-foreground underline-offset-2 hover:underline">{from === 'file' ? t('Change') : t('Set')}</span>}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content data-keeps-panels side="top" align="start" sideOffset={8} className="z-50 flex w-[300px] flex-col gap-2 rounded-lg border bg-card p-3 text-xs shadow-lg outline-none">
          {from === 'environment' ? (
            <p className="leading-snug text-muted-foreground">{t('HF_TOKEN is set in the engine\'s environment and overrides a saved token. Change it there.')}</p>
          ) : (
            <>
              <p className="leading-snug text-muted-foreground">{t('Search and most downloads work without one. Gated models need it; a read token is enough.')}</p>
              <input
                autoFocus
                type="password"
                autoComplete="off"
                aria-label={t('Paste a token')}
                placeholder="hf_…"
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => event.key === 'Enter' && text.trim() && void keep(text)}
                className="h-[30px] rounded-md border border-input bg-transparent px-2 text-xs outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60"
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
