import { useMemo, useRef, useState } from 'react'
import { Dialog } from 'radix-ui'
import { ChevronDown, RefreshCw } from 'lucide-react'
import { create } from 'zustand'

import { api } from '@/api'
import { Button, FOCUS_OUT } from '@/components/ui/button'
import { ToggleGroup } from '@/components/ui/controls'
import { EmptyState } from '@/components/ui/empty'
import { SearchField } from '@/components/ui/search'
import { FOLDER_WORDS, forAdults, sameArchitecture, sameFamily, shortSize, storedFilters, typeWord } from '@/lib/civitai'
import { holding } from '@/lib/found'
import { storedLanguage, t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { CivitaiInstalled, CivitaiRelease, ModelEntry, ModelKind } from '@/types'

import { CHIP, QUIET_LINK, chipLook } from './CivitaiStation'
import { BADGE_WARNING, ModelTile, WIDE_GRID } from './ModelTile'

/* The Updates tab: the models here that have a newer version on Civitai, what it is and whether it
 * is still for the same family; it takes the place of the old one or lies beside it. Under them, what
 * the models here lack (previews, trigger words, families) filled in from Civitai. The hashes of the
 * model files go to Civitai on a press only. */

const ALL_KINDS: ModelKind[] = ['checkpoints', 'loras', 'embeddings']

interface UpdatesState {
  /** What the last check found, null before one; kept while the program is open. */
  rows: CivitaiInstalled[] | null
  at: number
  /** The kind being asked about, '' when nothing is. */
  asking: string
  problem: string
  /** Model files with no hash yet, still being read by the app: found by a later check. */
  reading: number
  /** Whether an old file goes to a bin here; without one it stays. */
  bin: boolean
  ask: () => Promise<void>
}

export const useUpdates = create<UpdatesState>((set, get) => ({
  rows: null,
  at: 0,
  asking: '',
  problem: '',
  reading: 0,
  bin: true,
  ask: async () => {
    if (get().asking) return
    set({ asking: FOLDER_WORDS.checkpoints, problem: '' })
    const rows: CivitaiInstalled[] = []
    let reading = 0
    let bin = true
    try {
      for (const kind of ALL_KINDS) {
        set({ asking: FOLDER_WORDS[kind] })
        const answer = await api.civitaiInstalled(kind)
        rows.push(...answer.models.map((one) => ({ ...one, kind })))
        reading += answer.reading ?? 0
        bin = answer.bin ?? true
      }
      set({ rows, reading, bin, at: Date.now() })
    } catch (error) {
      set({ problem: (error as Error).message })
    } finally {
      set({ asking: '' })
    }
  },
}))

/** The versions newer than the one that is here, the newest first. */
function newerThan(one: CivitaiInstalled): CivitaiRelease[] {
  const versions = one.about?.versions ?? []
  const at = versions.findIndex((version) => version.id === one.version)
  if (at < 0) return versions
  const own = versions[at].published
  // By their dates, for an author can lay the versions in an order of their own.
  return versions.filter((version, index) => index !== at && (own && version.published ? version.published > own : index < at))
}

/** What a model is updated to: the newest version of its own family that everyone can have, else the
 * newest of another; null when it is the newest itself. */
export function updateOf(one: CivitaiInstalled): { to: CivitaiRelease; same: boolean } | null {
  if (!one.update) return null
  const open = newerThan(one).filter((version) => !version.early)
  const same = open.find((version) => sameFamily(version.baseModel, one.baseModel))
  const to = same ?? open[0]
  return to ? { to, same: !!same } : null
}

const nameOf = (file: string) => file.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '')
const day = (published: string) => {
  const date = new Date(published)
  return published && !Number.isNaN(date.getTime()) ? date.toLocaleDateString(storedLanguage(), { day: 'numeric', month: 'long', ...(date.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) }) : ''
}
/** What a version of another family means for who has the old one. */
const strange = (from: string, to: string) => (sameArchitecture(from, to) ? t('{0} → {1}: may be worse', from, to) : t('{0} → {1}: will not work', from, to))
const strangeWhy = (from: string, to: string) =>
  sameArchitecture(from, to) ? t('The new version is made for {1}. With your {0} it loads, but the result may be worse.', from, to) : t('The new version is made for {1} and does not work with your {0}.', from, to)

type Row = CivitaiInstalled & { name: string; to: CivitaiRelease; same: boolean }
type Way = 'replace' | 'beside'

/** Start the download of a version for a model that is here. */
async function take(row: CivitaiInstalled, version: CivitaiRelease, way: Way, index: ModelEntry[]) {
  const folder = index.find((entry) => entry.kind === row.kind && entry.file === row.file)?.folder ?? ''
  await api.civitaiDownload(version.id, 0, folder, way === 'replace' ? { kind: row.kind, file: row.file } : undefined)
}

export function UpdatesView({ index, open }: { index: ModelEntry[]; open: (id: number, version: number | null) => void }) {
  const { rows, at, asking, problem: unasked, reading, bin, ask } = useUpdates()
  const downloads = useStore((state) => state.downloads)
  const [show, setShow] = useState<'all' | 'same' | 'other'>('all')
  const [find, setFind] = useState('')
  const [choosing, setChoosing] = useState<Row | null>(null)
  const [several, setSeveral] = useState(false)
  const [problem, setProblem] = useState('')
  const [adult] = useState(() => storedFilters()?.adult !== false)
  const newer = useMemo(
    () => (rows ?? []).flatMap((one): Row[] => {
      const found = updateOf(one)
      return found ? [{ ...one, name: one.about?.name || nameOf(one.file), ...found }] : []
    }),
    [rows],
  )
  const same = newer.filter((row) => row.same)
  const shown = holding(show === 'all' ? newer : newer.filter((row) => row.same === (show === 'same')), find, (row) => `${row.name} ${row.file}`)
  const unknown = index.filter((entry) => !(rows ?? []).some((one) => one.kind === entry.kind && one.file === entry.file)).length
  const jobOf = (row: CivitaiInstalled) => downloads.find((job) => job.state !== 'failed' && job.state !== 'cancelled' && !job.source && (!job.replaces || (job.replaces.kind === row.kind && job.replaces.file === row.file)) && (row.about?.versions ?? []).some((version) => version.id === job.version && version.id !== row.version))
  const left = same.filter((row) => !jobOf(row))
  const start = async (some: { row: CivitaiInstalled; version: CivitaiRelease; way: Way }[]) => {
    setProblem('')
    // One that cannot be had does not keep the others from coming.
    const wrong: string[] = []
    for (const { row, version, way } of some)
      await take(row, version, way, index).catch((error: Error) => wrong.push(some.length > 1 ? `${nameOf(row.file)}: ${error.message}` : error.message))
    setProblem(wrong.slice(0, 3).join(' ') + (wrong.length > 3 ? ` ${t('And {0} more.', wrong.length - 3)}` : ''))
    await useStore.getState().readDownloads()
  }
  const checked = at ? new Date(at).toLocaleString(storedLanguage(), { hour: '2-digit', minute: '2-digit', ...(new Date(at).toDateString() !== new Date().toDateString() && { day: 'numeric', month: 'long' }) }) : ''
  const filters: { id: typeof show; label: string; count: number }[] = [
    { id: 'all', label: t('All'), count: newer.length },
    { id: 'same', label: t('Same family'), count: same.length },
    { id: 'other', label: t('Another family'), count: newer.length - same.length },
  ]
  return (
    <section aria-label={t('Updates')} className="flex min-h-0 flex-1 flex-col">
      {(rows || asking) && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2.5">
          {rows && (
            <>
              <div role="group" aria-label={t('Show')} className="flex gap-1.5">
                {filters.map(({ id, label, count }) => (
                  <button key={id} type="button" aria-pressed={show === id} onClick={() => setShow(id)} className={cn(CHIP, 'h-8', chipLook(show === id))}>
                    {label} <span className="tabular-nums">{count}</span>
                  </button>
                ))}
              </div>
              <SearchField wrapClass="w-52" value={find} onChange={setFind} aria-label={t('Find a model')} placeholder={t('Find')} />
            </>
          )}
          <span className="ml-auto text-xs text-muted-foreground">{asking ? t('Asking… {0}', asking) : t('Checked: {0}', checked)}</span>
          <Button variant="outline" busy={!!asking} title={t('Sends the hashes of your model files to Civitai. Only when you press it.')} onClick={() => void ask()}>{t('Check again')}</Button>
          {left.length > 1 && <Button variant="outline" onClick={() => setSeveral(true)}>{t('Update {0}…', left.length)}</Button>}
        </div>
      )}
      <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">
        {(problem || unasked) && <p role="alert" className="text-xs text-destructive">{problem || unasked}</p>}
        {!rows && !asking && (
          <EmptyState icon={RefreshCw} title={t('Not checked yet')} action={<Button variant="outline" onClick={() => void ask()}>{t('Look for newer versions')}</Button>}>
            {t('Newer versions of your models will be listed here. The hashes of your model files are sent to Civitai, only when you press this.')}
          </EmptyState>
        )}
        {reading > 0 && !asking && (
          <p className="text-xs text-muted-foreground">{t('{0} model files are still being checked for hashes. Try again shortly to include them.', reading)}</p>
        )}
        {rows && !newer.length && !asking && <p role="status" className="text-sm">{t('Nothing newer: what you have is the newest.')}</p>}
        {rows && newer.length > 0 && !shown.length && <p className="text-xs text-muted-foreground">{t('Nothing matches.')}</p>}
        {shown.length > 0 && (
          <div role="list" aria-label={t('Your models with a newer version')} className={cn(WIDE_GRID, asking && 'opacity-50')}>
            {shown.map((row) => {
              const entry = index.find((one) => one.kind === row.kind && one.file === row.file)
              const job = jobOf(row)
              const own = row.baseModel ?? ''
              return (
                <ModelTile
                  key={`${row.kind}-${row.file}`}
                  wide
                  id={`${row.kind}-${row.file}`}
                  name={row.name}
                  picture={entry?.picture ? api.modelPictureUrl(row.kind, row.file) : row.to.picture}
                  hidden={!entry?.picture && !adult && forAdults(row.to.level) ? t('Adult preview hidden') : ''}
                  badges={!row.same && <span className={BADGE_WARNING}>{t('another family')}</span>}
                  lines={[
                    [typeWord(row.about?.type ?? ''), row.to.size ? shortSize(row.to.size) : '', day(row.to.published) && t('out {0}', day(row.to.published))].filter(Boolean).join(' · '),
                    <span key="versions" className="text-xs text-foreground" title={`${row.file} → ${row.to.file}`}>{versionName(row)} → <b className="font-semibold">{row.to.name}</b></span>,
                    row.same ? row.to.baseModel : <span key="other" className="text-warning" title={strangeWhy(own, row.to.baseModel)}>{strange(own, row.to.baseModel)}</span>,
                  ]}
                >
                  <div className="mt-auto flex h-9 items-end gap-2">
                    {job ? (
                      <span role="status" className="pb-1.5 text-xs text-muted-foreground">{job.state === 'done' ? t('The new version is here') : t('In the downloads')}</span>
                    ) : (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          title={row.same ? (bin ? t('The old file goes to the bin once the new one is here and whole') : t('The old file stays: there is no bin here')) : t('Goes beside the version that is here, which stays')}
                          onClick={() => void start([{ row, version: row.to, way: row.same ? 'replace' : 'beside' }])}
                        >
                          {row.same ? t('Replace') : t('Put beside')}
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => setChoosing(row)}>
                          {t('Choose')}
                          <ChevronDown aria-hidden />
                        </Button>
                      </>
                    )}
                  </div>
                </ModelTile>
              )
            })}
          </div>
        )}
        {rows && (
          <p className="text-2xs text-muted-foreground">
            {t('{0} {0|is|are} the newest · {1} not known to Civitai', rows.length - newer.length, unknown)}
          </p>
        )}
        {(rows || !asking) && <Missing index={index} />}
      </div>
      {choosing && (
        <Versions
          row={choosing}
          onClose={() => setChoosing(null)}
          onOpen={(version) => choosing.model !== null && open(choosing.model, version)}
          onTake={(version, way) => {
            setChoosing(null)
            void start([{ row: choosing, version, way }])
          }}
        />
      )}
      {several && (
        <Several
          rows={left}
          onClose={() => setSeveral(false)}
          onGo={() => {
            setSeveral(false)
            void start(left.map((row) => ({ row, version: row.to, way: 'replace' as const })))
          }}
        />
      )}
    </section>
  )
}

/** The name of the version that is here. */
const versionName = (row: CivitaiInstalled) => row.about?.versions.find((version) => version.id === row.version)?.name || t('yours')

const BOX = 'scroll-thin fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-32px)] w-[520px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-panel border bg-popover p-4 text-sm text-popover-foreground shadow-elevation-3 outline-none'
const OVER = 'fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]'

/** Which version of a model to take, and whether in the place of the old one. */
function Versions({ row, onClose, onOpen, onTake }: { row: Row; onClose: () => void; onOpen: (version: number) => void; onTake: (version: CivitaiRelease, way: Way) => void }) {
  const bin = useUpdates((state) => state.bin)
  const versions = row.about?.versions ?? []
  const newer = newerThan(row)
  const [id, setId] = useState(row.to.id)
  const [way, setWay] = useState<Way>(row.same ? 'replace' : 'beside')
  const chosen = versions.find((version) => version.id === id)
  const own = row.baseModel ?? ''
  const renamed = !!chosen?.file && chosen.file.toLowerCase() !== row.file.replace(/^.*[\\/]/, '').toLowerCase()
  const pick = (version: CivitaiRelease) => {
    setId(version.id)
    setWay(sameFamily(version.baseModel, own) ? 'replace' : 'beside')
  }
  return (
    <Dialog.Root open onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className={OVER} />
        <Dialog.Content data-keeps-panels aria-describedby={undefined} className={BOX}>
          <Dialog.Title className="text-md font-semibold">{t('{0}: which version to take', row.name)}</Dialog.Title>
          <div role="radiogroup" aria-label={t('Version')} className="flex flex-col gap-1.5">
            {versions.map((version) => {
              const here = version.id === row.version
              const other = !sameFamily(version.baseModel, own)
              const note = here ? t('you have it') : version.early ? t('early access, not for everyone yet') : other ? t('another family') : newer.includes(version) ? t('same family, newer than yours') : t('same family, older than yours')
              return (
                <button
                  key={version.id}
                  type="button"
                  role="radio"
                  aria-checked={version.id === id}
                  disabled={here || version.early}
                  onClick={() => pick(version)}
                  className={cn('flex items-center gap-3 rounded-md border px-3 py-2 text-left disabled:cursor-not-allowed disabled:text-disabled-foreground', version.id === id ? 'border-chosen bg-chosen-soft' : 'border-input enabled:hover:bg-accent', FOCUS_OUT)}
                >
                  <span aria-hidden className={cn('flex size-4 shrink-0 items-center justify-center rounded-full border', version.id === id ? 'border-chosen' : 'border-input')}>
                    {version.id === id && <span className="size-2 rounded-full bg-chosen" />}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-semibold">{version.name}</span>
                    <span className="truncate text-xs text-muted-foreground">{[day(version.published), version.baseModel, version.size ? shortSize(version.size) : ''].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className={cn('shrink-0 text-xs', other && !here ? 'text-warning' : 'text-muted-foreground')}>{note}</span>
                </button>
              )
            })}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ToggleGroup label={t('What becomes of the old one')} value={way} onValueChange={setWay} items={[{ value: 'replace', label: t('Replace the old one') }, { value: 'beside', label: t('Put beside') }]} />
            <div className="flex gap-2">
              <Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button>
              <Button variant="outline" disabled={!chosen} onClick={() => chosen && onTake(chosen, way)}>{t('Download')}</Button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {way === 'replace' ? (bin ? t('The old file goes to the bin once the new one is here and whole. Your note, favourite and weight stay.') : t('There is no bin here, so the old file stays too. Your note, favourite and weight pass to the new one.')) : t('Both versions will be here, each a model of its own.')}
            {way === 'replace' && row.kind !== 'checkpoints' && renamed && ` ${t('Its name changes: in old prompts and presets, write the new one.')}`}
          </p>
          <button type="button" className={cn(QUIET_LINK, 'self-start')} onClick={() => (onClose(), onOpen(id))}>{t('Its page and pictures')}</button>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** The question before several models are replaced at once. */
function Several({ rows, onClose, onGo }: { rows: Row[]; onClose: () => void; onGo: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null)
  const bin = useUpdates((state) => state.bin)
  const size = rows.reduce((sum, row) => sum + (row.to.size ?? 0), 0)
  return (
    <Dialog.Root open onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className={OVER} />
        <Dialog.Content
          data-keeps-panels
          aria-describedby={undefined}
          className={BOX}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            cancel.current?.focus()
          }}
        >
          <Dialog.Title className="text-md font-semibold">{t('Update {0} {0|model|models}?', rows.length)}</Dialog.Title>
          <ul className="scroll-thin flex max-h-[40vh] flex-col gap-1 overflow-y-auto rounded-md bg-secondary px-3 py-2 text-xs">
            {rows.map((row) => (
              <li key={`${row.kind}-${row.file}`} className="flex gap-3">
                <span className="min-w-0 flex-1 truncate">{row.name}</span>
                <span className="shrink-0 text-muted-foreground">{versionName(row)} → {row.to.name}</span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">
            {bin
              ? t('{0} to download. Each old file goes to the bin once its new one is here and whole. Your notes, favourites and weights stay. Models whose newer version is for another family are not touched.', shortSize(size))
              : t('{0} to download. There is no bin here, so the old files stay too. Your notes, favourites and weights pass to the new ones. Models whose newer version is for another family are not touched.', shortSize(size))}
          </p>
          <div className="flex justify-end gap-2">
            <Button ref={cancel} variant="ghost" onClick={onClose}>{t('Cancel')}</Button>
            <Button variant="outline" onClick={onGo}>{t('Update')}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** So many models are asked about in one request. */
const PART = 20

/** How the filling in goes: kept while the program is open, for it goes on when the tab is left. */
const useFilling = create<{ done: { now: number; all: number } | null; said: { text: string; wrong?: boolean } | null; stop: boolean }>(() => ({ done: null, said: null, stop: false }))

/** What the models here lack, and `Fill in from Civitai`, which changes nothing that is there. */
function Missing({ index }: { index: ModelEntry[] }) {
  const { done, said } = useFilling()
  const bare = index.filter((entry) => !entry.picture)
  const wordless = index.filter((entry) => (entry.kind === 'loras' && !entry.triggers) || !entry.base)
  const wanted = index.filter((entry) => bare.includes(entry) || wordless.includes(entry))
  const fill = async () => {
    if (useFilling.getState().done) return
    let [filled, unknown, reading, now] = [0, 0, 0, 0]
    const failed: string[] = []
    useFilling.setState({ done: { now, all: wanted.length }, said: null, stop: false })
    try {
      for (const kind of ALL_KINDS) {
        const files = wanted.filter((entry) => entry.kind === kind).map((entry) => entry.file)
        for (let at = 0; at < files.length && !useFilling.getState().stop; at += PART) {
          const part = files.slice(at, at + PART)
          const answer = await api.civitaiFill(kind, part)
          filled += answer.filled.length
          unknown += answer.unknown
          reading += answer.reading ?? 0
          failed.push(...answer.failed.map((one) => `${nameOf(one.file)}: ${one.error}`))
          useFilling.setState({ done: { now: (now += part.length), all: wanted.length } })
        }
      }
      const said = {
        text: [t('Filled in: {0}.', filled), unknown > 0 && t('Not known to Civitai: {0}.', unknown), failed.length > 0 && t('Did not work: {0}.', failed.slice(0, 3).join('; ')), reading > 0 && t('{0} model files are still being checked for hashes. Try again shortly to include them.', reading)].filter(Boolean).join(' '),
        wrong: failed.length > 0,
      }
      useFilling.setState({ said })
    } catch (error) {
      useFilling.setState({ said: { text: `${t('Filled in: {0}.', filled)} ${(error as Error).message}`, wrong: true } })
    }
    useFilling.setState({ done: null })
    for (const kind of ALL_KINDS) void useStore.getState().readModels(kind, true).catch(() => undefined)
  }
  if (!index.length) return null
  return (
    <section aria-label={t('Pictures and data of your models')} className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 rounded-panel border bg-raised px-4 py-3">
      <div className="flex min-w-60 flex-1 flex-col gap-0.5">
        <h3 className="text-sm font-semibold">{t('Pictures and data of your models')}</h3>
        <p className="text-xs text-muted-foreground">
          {wanted.length
            ? t('{0} {0|has|have} no preview, {1} {1|has|have} no trigger words or family. What you wrote and your own previews are not changed.', bare.length, wordless.length)
            : t('Every model has its preview, trigger words and family.')}
        </p>
        {said && <p role={said.wrong ? 'alert' : 'status'} className={cn('text-xs', said.wrong && 'text-destructive')}>{said.text}</p>}
      </div>
      {done ? (
        <>
          <div role="progressbar" aria-label={t('Fill in from Civitai')} aria-valuemin={0} aria-valuemax={done.all} aria-valuenow={done.now} className="h-1.5 w-40 overflow-hidden rounded bg-muted">
            <div className="nx-fill h-full bg-progress" style={{ transform: `scaleX(${done.all ? done.now / done.all : 0})` }} />
          </div>
          <span className="text-xs tabular-nums text-muted-foreground">{t('{0} of {1}', done.now, done.all)}</span>
          <Button variant="ghost" onClick={() => useFilling.setState({ stop: true })}>{t('Stop')}</Button>
        </>
      ) : (
        wanted.length > 0 && (
          <Button variant="outline" title={t('Sends the hashes of these files to Civitai')} onClick={() => void fill()}>{t('Fill in from Civitai')}</Button>
        )
      )}
    </section>
  )
}
