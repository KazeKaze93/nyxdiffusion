import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Download, ImageOff, Loader2, Search, TriangleAlert } from 'lucide-react'
import { Popover } from 'radix-ui'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/controls'
import { modelFile } from '@/lib/captions'
import { fileSize } from '@/lib/fileSize'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { CivitaiDownload, RecipeChange, RecipeFile, RecipeFound, RecipePart, RecipeRead } from '@/types'
import { contents, FILE_WORDS, isHere, pageOf, wayOf } from './contents'
import { RecipesReading } from './RecipesReading'
import { ExamplePicture, PageLink, RecipeWindow } from './parts'

const NO_STEPS: { name: string }[] = []
const keyOf = (file: Pick<RecipeFile, 'kind' | 'name'>) => `${file.kind}:${file.name}`
const percent = (done?: number, total?: number | null) => (total ? Math.min(100, Math.floor(((done ?? 0) / total) * 100)) : 0)

/** One file of the recipe: where it stands, and what can be done about it. */
function FileRow({ file, found, asked, job, change, onChange, onRead, onStop, onDownload }: {
  file: RecipeFile
  found?: RecipeFound
  /** Civitai was asked about this one, and answered. */
  asked: boolean
  job?: CivitaiDownload
  change?: RecipeChange
  onChange: (change?: RecipeChange) => void
  onRead: () => void
  onStop: () => void
  onDownload: () => void
}) {
  const models = useStore((state) => state.options?.models)
  const coming = job?.state === 'waiting' || job?.state === 'running'
  const settled = isHere(file) || !!change
  const page = found ? pageOf({ site: 'civitai', model: found.model, version: found.version }) : pageOf(file.page)
  const gone = !settled && !coming && file.state !== 'reading'
  const said = change?.to
    ? t('{0} is used instead', modelFile(change.to))
    : change
      ? t('yours of the same name is used')
      : coming
        ? ''
        : file.state === 'reading'
          ? t('comparing with files of the same size: {0} of {1}', file.at ?? 1, file.of ?? 1)
          : file.state === 'here'
            ? file.as
              ? t('yours: {0}', file.as)
              : file.byName && !file.sha256
                ? t('matched by name: the recipe has no hash')
                : ''
            : file.state === 'unread'
              ? t('the name and size match, the contents were not compared')
              : file.kind === 'addon'
                ? t('not installed, or switched off')
                : file.state === 'other'
                ? t('you have another file under this name')
                : file.unread
                  ? t('files of the same size were not compared: {0}', file.unread)
                  : ''
  return (
    <li className="grid grid-cols-[1rem_5.5rem_minmax(0,1fr)_auto_auto] items-center gap-x-3 border-b border-border py-1.5 text-sm last:border-b-0 max-[999px]:grid-cols-[1rem_4.75rem_minmax(0,1fr)_auto] max-[999px]:gap-x-2" data-file={file.state}>
      {coming || file.state === 'reading' ? (
        coming ? <Download className="size-4 text-muted-foreground" aria-label={t('downloading')} /> : <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label={t('comparing')} />
      ) : settled ? (
        <Check className="size-4 text-chosen" aria-label={t('here')} />
      ) : (
        <TriangleAlert className="size-4 text-warning" aria-label={t('missing')} />
      )}
      <span className="text-xs text-muted-foreground">{FILE_WORDS[file.kind]}</span>
      <div className="flex min-w-0 flex-col">
        <span className="truncate" title={file.name}>{file.name}</span>
        {coming && (
          <div role="progressbar" aria-label={t('Downloading {0}', file.name)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent(job?.done, job?.size)} className="my-1 h-1 overflow-hidden rounded bg-muted">
            <div className="nx-fill h-full bg-progress" style={{ transform: `scaleX(${percent(job?.done, job?.size) / 100})` }} />
          </div>
        )}
        {said && <span className="break-words text-xs text-muted-foreground">{said}</span>}
        {job?.state === 'failed' && !settled && <span className="break-words text-xs text-destructive">{job.error}</span>}
        {gone && (
          <span className="flex min-w-0 flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
            {asked && file.sha256 && !found && t('not on Civitai')}
            {found && !found.safe && t('Civitai’s scan was not passed')}
            {page ? <PageLink href={page}>{found?.name || (file.page?.site === 'huggingface' ? t('Page on Hugging Face') : t('Page on Civitai'))}</PageLink> : !asked && !said && t('no page is given')}
            {asked && file.sha256 && !found && <PageLink href={`https://civarchive.com/sha256/${file.sha256}`}>CivArchive</PageLink>}
          </span>
        )}
      </div>
      <span className="whitespace-nowrap text-right text-xs tabular-nums text-muted-foreground max-[999px]:hidden">{file.size ? fileSize(file.size) : ''}</span>
      <div className="flex items-center justify-end gap-1.5 max-[999px]:flex-col max-[999px]:items-end">
        {coming ? (
          <>
            <span className="text-xs tabular-nums text-muted-foreground">{percent(job?.done, job?.size)}%</span>
            <Button size="sm" variant="outline" onClick={() => void api.civitaiCancel(job!.id).then(() => useStore.getState().readDownloads())}>{t('Cancel')}</Button>
          </>
        ) : file.state === 'reading' ? (
          <>
            <span className="text-xs tabular-nums text-muted-foreground">{percent(file.done, file.total)}%</span>
            <Button size="sm" variant="outline" onClick={onStop}>{t('Cancel')}</Button>
          </>
        ) : change ? (
          <Button size="sm" variant="ghost" onClick={() => onChange()}>{t('Undo')}</Button>
        ) : (
          <>
            {file.unread > 0 && <Button size="sm" variant="outline" onClick={onRead}>{t('Compare')}</Button>}
            {file.state === 'other' && <Button size="sm" variant="outline" onClick={() => onChange({})}>{t('Use it')}</Button>}
            {gone && file.kind === 'checkpoint' && (
              <Select
                small
                label={t('Use another instead of {0}', modelFile(file.name))}
                placeholder={t('Use another…')}
                value=""
                className="w-36 shrink-0"
                onValueChange={(to) => onChange({ to })}
                items={(models ?? []).map((name) => ({ value: name, label: modelFile(name) }))}
              />
            )}
            {gone && found?.safe && found.file ? (
              <Button size="sm" variant="outline" onClick={onDownload}>
                <Download aria-hidden />
                {t('Download')}</Button>
            ) : (
              gone && file.kind !== 'checkpoint' && file.state !== 'other' && !file.unread && <span className="text-right text-xs text-muted-foreground">{t('will be left out')}</span>
            )}
          </>
        )}
      </div>
    </li>
  )
}

/** The window of a recipe file: what it holds and which of its files are here. Nothing is kept,
 * changed or sent anywhere until a button is pressed. */
export function RecipeReading() {
  const opened = useStore((state) => state.openedRecipe)
  const several = useStore((state) => state.openedRecipes)
  return opened ? <Reading key={opened.at} file={opened.file} /> : several ? <RecipesReading key={several.at} files={several.files} /> : null
}

function Reading({ file }: { file: File }) {
  const detail = useStore((state) => state.options?.detail ?? NO_STEPS)
  const loaded = useStore((state) => state.options?.model)
  const downloads = useStore((state) => state.downloads)
  const close = () => useStore.setState({ openedRecipe: null })
  const [read, setRead] = useState<RecipeRead | null>(null)
  const [error, setError] = useState('')
  const [files, setFiles] = useState<RecipeFile[] | null>(null)
  const [found, setFound] = useState<Record<string, RecipeFound>>({})
  const [asked, setAsked] = useState<string[]>([]) // the hashes Civitai was asked about, and answered
  const [finding, setFinding] = useState(false)
  const [away, setAway] = useState('')
  const [changes, setChanges] = useState<Record<string, RecipeChange>>({})
  const [open, setOpen] = useState(false) // the list, once all of it is here
  const [parts, setParts] = useState<RecipePart[]>([])
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let left = false
    api.readRecipe(file).then(
      (read) => !left && setRead(read),
      (error: Error) => !left && setError(error.message),
    )
    return () => {
      left = true
    }
  }, [file])

  // Where the files stand; those that may be the ones named are compared by their contents.
  const alive = useRef(true)
  const look = useCallback(
    async (more: { read?: true | { kind: string; name: string }[]; stop?: true | { kind: string; name: string }[]; again?: true } = {}) => {
      if (!read) return
      try {
        const now = (await api.recipeFiles({ recipe: read.recipe, ...more })).files
        if (alive.current) setFiles(now)
      } catch (error) {
        if (alive.current) setAway((error as Error).message)
      }
    },
    [read],
  )
  useEffect(() => {
    if (!read) return
    alive.current = true
    void look({ read: true })
    return () => {
      alive.current = false
      void api.recipeFiles({ recipe: read.recipe, stop: true }).catch(() => undefined)
    }
  }, [read, look])
  useEffect(() => {
    if (!files?.some((one) => one.state === 'reading')) return
    const timer = window.setTimeout(() => void look(), 400)
    return () => window.clearTimeout(timer)
  }, [files, look])
  // A file that came is looked for anew.
  const shas = useMemo(() => new Set((files ?? []).map((one) => one.sha256).filter(Boolean)), [files])
  const arrived = downloads.filter((job) => job.state === 'done' && job.sha256 && shas.has(job.sha256)).length
  useEffect(() => {
    if (arrived) void look({ again: true, read: true })
  }, [arrived, look])

  const needed = files ?? []
  const gone = needed.filter((one) => !isHere(one) && !changes[keyOf(one)])
  const compared = gone.filter((one) => one.state !== 'reading')
  const jobOf = (one: RecipeFile) => (one.sha256 ? [...downloads].reverse().find((job) => job.sha256 === one.sha256) : undefined)
  const askable = compared.filter((one) => one.sha256 && !asked.includes(one.sha256))
  const find = async () => {
    setFinding(true)
    setAway('')
    try {
      const hashes = askable.map((one) => one.sha256)
      const answer = (await api.findRecipeFiles(hashes)).found
      setFound((had) => ({ ...had, ...answer }))
      setAsked((had) => [...had, ...hashes])
    } catch (error) {
      setAway((error as Error).message)
    }
    setFinding(false)
  }
  const download = async (one: RecipeFile) => {
    const which = found[one.sha256]
    if (!which?.file) return
    try {
      await api.civitaiDownload(which.version, which.file, '', undefined, one.sha256)
      setAway('')
    } catch (error) {
      setAway((error as Error).message)
    }
    void useStore.getState().readDownloads()
  }
  /** Kept in the list, with what was chosen in place of what is missing. */
  const keep = async (use: boolean, only?: RecipePart[]) => {
    if (busy) return
    setBusy(true)
    const done = await useStore.getState().takeRecipe(file, needed.filter((one) => changes[keyOf(one)]).map((one) => ({ kind: one.kind, name: one.name, to: changes[keyOf(one)].to })), use, only)
    if (done) close()
    else setBusy(false)
  }

  const recipe = read?.recipe
  const held = recipe ? contents(recipe, detail) : []
  const model = needed.find((one) => one.kind === 'checkpoint')
  const stays = model && gone.includes(model) && loaded && model.state !== 'reading' ? t('The checkpoint stays the current one: {0}', modelFile(loaded)) : ''
  const follows = recipe
    ? [
        ...(recipe.request.controls ?? []).map((one, at) => ({ for: 'controls', at, label: 'ControlNet', text: [wayOf(one.type), t('weight {0}', one.weight ?? 1)].join(' · ') })),
        ...(recipe.request.refs ?? []).map((one, at) => ({ for: 'refs', at, label: t('Reference'), text: [wayOf(one.kind), t('weight {0}', one.weight ?? 1)].join(' · ') })),
      ].map((one) => ({ ...one, picture: read!.inputs.find((picture) => picture.for === one.for && picture.at === one.at)?.picture }))
    : []

  return (
    <RecipeWindow
      title={t('Recipe from a file')}
      about={`${file.name} · ${fileSize(file.size)}`}
      onClose={close}
      left={
        read?.example ? (
          <>
            <ExamplePicture src={read.example.picture} adult={read.example.adult} className="flex-1" />
            <p className="text-xs text-muted-foreground">{t('The author’s example')}</p>
          </>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded-md bg-background p-4 text-center text-xs text-muted-foreground">
            <ImageOff className="size-5" aria-hidden />
            {read?.broken ? t('The example in the file could not be read') : read ? t('No example in the file') : ''}
          </div>
        )
      }
      foot={
        <>
          <Button disabled={!read || busy} onClick={() => void keep(true)} title={t('Fills in the prompt and settings and keeps the recipe in the list. Nothing is generated until you ask.')}>
            {t('Use')}</Button>
          <Popover.Root onOpenChange={() => setParts([])}>
            <Popover.Trigger asChild>
              <Button variant="outline" disabled={held.length < 2 || busy}>
                {t('Use parts')}
                <ChevronDown aria-hidden />
              </Button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content align="start" side="top" sideOffset={4} aria-label={t('Use parts')} className="z-50 flex w-64 flex-col gap-0.5 rounded-panel border bg-popover p-3 text-sm text-popover-foreground shadow-elevation-3 outline-none">
                {held.map(({ part, label }) => (
                  <label key={part} className="flex min-h-7 cursor-pointer items-center gap-2">
                    <input type="checkbox" checked={parts.includes(part)} onChange={(event) => setParts(event.target.checked ? [...parts, part] : parts.filter((one) => one !== part))} />
                    {label}
                  </label>
                ))}
                <Button size="sm" variant="outline" className="mt-2" disabled={!parts.length || busy} onClick={() => void keep(true, parts)}>
                  {t('Use the chosen')}</Button>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          <span className="min-w-0 flex-1 text-xs text-muted-foreground">{stays}</span>
          <Button variant="outline" disabled={!read || busy} onClick={() => void keep(false)}>
            {t('Save to recipes')}</Button>
        </>
      }
    >
      {error ? (
        <p role="alert" className="text-sm text-destructive">{error}</p>
      ) : !recipe ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          {t('Reading {0}…', file.name)}
        </p>
      ) : (
        <>
          <header className="flex flex-col gap-1">
            <h3 className="break-words text-md font-semibold">{recipe.name}</h3>
            {recipe.note && <p className="whitespace-pre-wrap break-words text-sm">{recipe.note}</p>}
          </header>
          {read.newer && (
            <p role="status" className="flex items-start gap-2 text-xs">
              <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" aria-hidden />
              <span className="min-w-0 break-words">{read.newer.length ? t('The file is of a newer version. Not read: {0}', read.newer.join(', ')) : t('The file is of a newer version. All of it was read.')}</span>
            </p>
          )}
          {files && needed.length > 0 && (
            <section aria-label={t('What it needs')} className="flex flex-col">
              <div className="flex min-h-8 items-center gap-2 pb-1">
                {gone.length ? (
                  <h4 className="min-w-0 flex-1 text-sm font-semibold">{t('{0} of {1} missing here', gone.length, needed.length)}</h4>
                ) : (
                  <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                    <Check className="size-4 text-chosen" aria-hidden />
                    <span className="font-semibold">{t('Everything it needs is here')}</span>
                    <span className="flex-1 text-xs text-muted-foreground">{t('{0} {0|file|files}', needed.filter((one) => one.kind !== 'addon').length)}</span>
                    <ChevronDown className={cn('size-4 text-muted-foreground', open && 'rotate-180')} aria-hidden />
                  </button>
                )}
                {askable.length > 0 && (
                  <Button size="sm" variant="outline" disabled={finding} onClick={() => void find()} title={t('Sends Civitai the hashes of these files and nothing else')}>
                    {finding ? <Loader2 className="animate-spin" aria-hidden /> : <Search aria-hidden />}
                    {away ? t('Try again') : t('Find {0} {0|file|files} on Civitai', askable.length)}
                  </Button>
                )}
              </div>
              {away && <p role="alert" className="pb-1 text-xs text-destructive">{away}</p>}
              {(gone.length > 0 || open) && (
                <ul className="flex flex-col">
                  {[...gone, ...needed.filter((one) => !gone.includes(one))].map((one) => (
                    <FileRow
                      key={keyOf(one)}
                      file={one}
                      found={found[one.sha256]}
                      asked={asked.includes(one.sha256)}
                      job={jobOf(one)}
                      change={changes[keyOf(one)]}
                      onChange={(change) => setChanges(({ [keyOf(one)]: _was, ...rest }) => (change ? { ...rest, [keyOf(one)]: change } : rest))}
                      onRead={() => void look({ read: [{ kind: one.kind, name: one.name }] })}
                      onStop={() => void look({ stop: [{ kind: one.kind, name: one.name }] })}
                      onDownload={() => void download(one)}
                    />
                  ))}
                </ul>
              )}
            </section>
          )}
          {!files && away && <p role="alert" className="text-xs text-destructive">{away}</p>}
          <dl className="grid grid-cols-[minmax(6rem,9.5rem)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            {held.filter(({ part }) => part !== 'model' || !model).map(({ part, label, text }) => (
              <div key={part} className="contents">
                <dt className="text-xs leading-5 text-muted-foreground">{label}</dt>
                <dd className="min-w-0 break-words">{text}</dd>
              </div>
            ))}
            {follows.map((one) => (
              <div key={`${one.for}:${one.at}`} className="contents">
                <dt className="text-xs leading-5 text-muted-foreground">{one.label}</dt>
                <dd className="flex min-w-0 items-center gap-2">
                  {one.picture && <img src={one.picture} alt="" className="size-10 shrink-0 rounded object-cover" />}
                  <span className="min-w-0 break-words">{one.text} · {one.picture ? t('the picture is in the file') : t('no picture in the file, it will be left out')}</span>
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </RecipeWindow>
  )
}
