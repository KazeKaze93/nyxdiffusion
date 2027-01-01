import { useEffect, useRef, useState } from 'react'
import { Dialog } from 'radix-ui'
import { create } from 'zustand'

import { api, type Deleted, type ToDelete } from '@/api'
import { Button } from '@/components/ui/button'
import { ToggleGroup } from '@/components/ui/controls'
import { CHANGED, NO_BIN, NO_UNDO, useMade } from '@/lib/deleteMade'
import { t } from '@/lib/i18n'
import { heldOf, letGo } from '@/lib/unkept'
import { Ask } from '@/stations/settings/Ask'
import { fail, useStore } from '@/store'
import type { Viewing } from '@/types'

/* Pictures of the library deleted, one or many, from the library, the large view and the menu of a
 * picture: into the Recycle Bin, with Undo. Asked before where more goes with them, where they are
 * many or picked, and where the bin does not take them. Many go a part at a time, to be stopped. */

/** Pictures asked for at once: a part is done in a second or two. */
const PART = 40
/** Names said of those that could not be deleted. */
const NAMED = 5

interface Asked {
  ids: string[]
  ask: ToDelete
  /** The library it was asked of, and whether it is asked again because one of them changed since. */
  rev?: number
  changed?: boolean
  /** The tool with work on one of them that was not kept, or ''. */
  held: string
  /** Told what went and what did not, by the ids they were asked for with. */
  then?: (deleted: string[]) => void
}
interface Run {
  asked: Asked | null
  busy: boolean
  done: number
  /** 0 while there is nothing to wait for. */
  total: number
  stop: boolean
}
const NOTHING: Run = { asked: null, busy: false, done: 0, total: 0, stop: false }
const useRun = create<Run>(() => NOTHING)

/** Delete pressed on others while some are being deleted or asked about: their turn comes after those. */
let later: { ids: string[]; then?: Asked['then'] }[] = []
/** The ids under way, or the last that were: pressed again on the same ones, they are not asked for twice. */
let under: string[] = []
useRun.subscribe((run, before) => {
  if (run.asked || run.busy || !(before.asked || before.busy)) return
  // Once what was deleted is off the page.
  window.setTimeout(() => {
    const { asked, busy } = useRun.getState()
    const next = asked || busy ? undefined : later.shift()
    if (next) deletePictures(next.ids, next.then)
  })
})

/** What a picture is called: the file it was brought in from, or its seed. */
const nameOf = (one: { name?: string; seed?: string }) => one.name || t('Seed {0}', one.seed ?? '')

/** The pictures these versions are of: the work of a tool is known by them. */
const draftsOf = (ids: string[]) => {
  const { tray, sheets } = useStore.getState()
  const known = new Map([...sheets.flatMap((sheet) => sheet.pictures), ...tray].filter((one) => one.final).map((one) => [one.final, one.id]))
  return ids.map((id) => known.get(id) ?? id)
}

/** Delete these pictures, by the id of any version of each. */
export function deletePictures(ids: string[], then?: Asked['then']) {
  if (!ids.length) return
  if (useRun.getState().busy || useRun.getState().asked) {
    const more = ids.filter((id) => !under.includes(id) && !later.some((one) => one.ids.includes(id)))
    if (more.length) later.push({ ids: more, then })
    return
  }
  under = ids
  const held = heldOf(draftsOf(ids))
  useRun.setState({ ...NOTHING, busy: true })
  api
    .deletePictures({ ids, look: !!held || ids.length > PART })
    .then((answer) => {
      if (answer.ask) useRun.setState({ ...NOTHING, asked: { ids, ask: answer.ask, rev: answer.rev, held, then } })
      else ended([answer], { ids, then })
    })
    .catch((error) => {
      useRun.setState(NOTHING)
      fail(error)
      void shownAnew()
    })
}

/** What the page shows of the library, read anew. */
const shownAnew = () => useStore.getState().loadLibraryAgain().catch(() => undefined)

/** The large view without what is gone; what stands in its place where only a version went. */
function without(viewing: Viewing | null, gone: Set<string>, newest: string | null): Viewing | null {
  if (!viewing) return null
  const place = newest && !viewing.ids.includes(newest) ? newest : null
  const kept = viewing.ids.map((id) => (gone.has(id) ? place : id))
  const ids = kept.filter((id): id is string => !!id)
  if (!ids.length) return null
  const index = kept.slice(0, viewing.index).filter(Boolean).length
  const off = (id: string | null | undefined) => (!id || gone.has(id) ? null : id)
  return { ...viewing, ids, index: Math.min(index, ids.length - 1), beside: off(viewing.beside), before: null }
}

/** `why`: what broke it off, when something did. */
function ended(answers: Deleted[], { ids, then }: Pick<Asked, 'ids' | 'then'>, why?: { stopped?: boolean; error?: unknown }) {
  useRun.setState(NOTHING)
  const gone = answers.flatMap((answer) => answer.deleted ?? [])
  const failed = answers.flatMap((answer) => answer.failed ?? [])
  const last = answers[answers.length - 1]
  const names = failed.slice(0, NAMED).map((one) => nameOf(one)).join(', ') + (failed.length > NAMED ? '…' : '')
  const because = [
    failed.some((one) => one.why === 'busy') && t('The work in progress uses some of them.'),
    failed.some((one) => one.why === 'held') && t('Another program is using their files, or they are read-only.'),
  ].filter(Boolean)
  const error = [
    failed.length > 0 && `${t('{0} {0|picture was|pictures were} not deleted: {1}.', failed.length, names)} ${because.join(' ')}`,
    why?.error && (why.error instanceof Error ? why.error.message : String(why.error)),
  ].filter(Boolean).join(' ')
  if (!gone.length) {
    useStore.setState({ error: error || t('It is no longer in the library.') })
    void shownAnew()
    return
  }
  const set = new Set(gone)
  const many = answers.reduce((sum, answer) => sum + (answer.pictures ?? 0), 0)
  const binned = answers.every((answer) => answer.binned)
  const said = ids.length === 1
    ? binned ? t('Deleted: {0}. It is in the Recycle Bin.', nameOf(last)) : t('Deleted: {0}.', nameOf(last))
    : binned ? t('Deleted: {0} {0|picture|pictures}. {0|It is|They are} in the Recycle Bin.', many) : t('Deleted: {0} {0|picture|pictures}.', many)
  const notice = why?.stopped ? `${t('Stopped.')} ${said}` : said
  const before = useStore.getState().viewing
  const now = without(before, set, last.newest ?? null)
  const back = letGo(set)
  // One Undo for all of them; none when a part could not be laid aside for it.
  const parts = answers.filter((answer) => answer.deleted?.length)
  const undo = parts.every((answer) => answer.undo === parts[0].undo) ? parts[0].undo : ''
  const run = () =>
    void api.restoreMade(undo!).then(async () => {
      back()
      if (now && useStore.getState().viewing?.ids === now.ids) useStore.setState({ viewing: before, versions: {} })
      useMade.setState((state) => ({ changed: state.changed + 1, back: true, gone: [] }))
      await shownAnew()
    }, fail)
  useStore.setState({ ...(before && { viewing: now }), versions: {}, error, notice, noticeUndo: undo ? { notice, run } : null })
  useMade.setState((state) => ({ changed: state.changed + 1, back: false, gone }))
  then?.(gone)
  void shownAnew().then(() => {
    // Fix and Letter on a picture that is gone: the next of the tray, or the results.
    const { station, fixing, tray, goTo, closeFix, viewing, error, notice, noticeUndo } = useStore.getState()
    if ((station !== 'fix' && station !== 'letter') || !fixing || !set.has(fixing)) return
    if (tray.length) goTo(station)
    else closeFix()
    // Going on takes away neither what was said, with its Undo, nor the large view over it.
    useStore.setState({ viewing, error, notice, noticeUndo })
  })
}

async function go(asked: Asked, alone: boolean) {
  const ids = alone && asked.ask.version ? [asked.ask.version] : asked.ids
  const answers: Deleted[] = []
  useRun.setState({ busy: true, done: 0, total: ids.length > PART ? ids.length : 0, stop: false })
  let undo: string | undefined
  for (let at = 0; at < ids.length; at += PART) {
    if (useRun.getState().stop) return ended(answers, asked, { stopped: true })
    try {
      const answer = await api.deletePictures({ ids: ids.slice(at, at + PART), alone, sure: true, forever: asked.ask.forever, lost: asked.ask.lost, since: asked.rev, undo })
      if (answer.ask) {
        // The bin does not take them any more, or one has changed: nothing more goes without another word.
        if (answers.some((one) => one.deleted?.length)) ended(answers, asked, { stopped: true })
        const left = ids.slice(at)
        // The answer counts one part: all that is left is counted together.
        const all = left.length > PART ? await api.deletePictures({ ids: left, alone, look: true }) : answer
        if (!all.ask) return ended([], asked, {})
        useRun.setState({ ...NOTHING, asked: { ...asked, ids: left, ask: { ...all.ask, forever: answer.ask.forever || all.ask.forever, lost: answer.ask.lost || all.ask.lost }, rev: all.rev, changed: answer.changed } })
        return
      }
      undo ||= answer.undo
      answers.push(answer)
    } catch (error) {
      return ended(answers, asked, { error })
    }
    useRun.setState({ done: Math.min(ids.length, at + PART) })
  }
  ended(answers, asked)
}

/** The question, and how far it is. One for the page. */
export function DeletePictures() {
  const { asked, busy, done, total, stop } = useRun()
  const [what, setWhat] = useState<'all' | 'one'>('all')
  useEffect(() => setWhat('all'), [asked])
  const button = useRef<HTMLButtonElement>(null)
  if (!asked) return null
  const { ask, held } = asked
  const title = nameOf(ask)
  const several = ask.pictures > 1
  if (busy && total)
    return (
      <Dialog.Root open>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[75] bg-[hsl(var(--canvas)/0.7)]" />
          <Dialog.Content role="alertdialog" data-keeps-panels aria-describedby={undefined}
            onOpenAutoFocus={(event) => { event.preventDefault(); button.current?.focus() }}
            className="fixed left-1/2 top-1/2 z-[75] flex w-[480px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-lg border bg-card p-4 text-sm shadow-lg outline-none">
            <Dialog.Title className="text-md font-bold">{t('Deleting pictures')}</Dialog.Title>
            <p role="status" className="tabular-nums text-muted-foreground">{t('{0} of {1}', done, total)}</p>
            <div role="progressbar" aria-label={t('Deleting pictures')} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} className="h-1.5 overflow-hidden rounded bg-muted">
              <div className="h-full bg-chosen" style={{ width: `${(100 * done) / total}%` }} />
            </div>
            <div className="flex justify-end">
              <Button ref={button} variant="outline" disabled={stop} onClick={() => useRun.setState({ stop: true })}>{t('Stop')}</Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    )
  const all = what === 'all'
  const heading = ask.forever
    ? several ? t('Permanently delete {0} pictures?', ask.pictures) : t('Permanently delete “{0}”?', title)
    : several ? t('Delete {0} pictures?', ask.pictures) : t('Delete “{0}”?', title)
  return (
    <Ask title={heading} yes={ask.forever ? t('Delete permanently') : t('Delete')} destructive busy={busy} onClose={() => useRun.setState(NOTHING)} onYes={() => void go(asked, !all)}>
      {asked.changed && <p>{CHANGED()}</p>}
      {ask.forever && <p>{ask.lost ? NO_UNDO() : NO_BIN()}</p>}
      {ask.versions > 0 && (ask.version ? (
        <ToggleGroup label={t('What to delete')} columns={2} value={what} onValueChange={(value) => setWhat(value as 'all' | 'one')}
          items={[
            { value: 'all', label: t('The picture and its versions ({0})', ask.versions) },
            { value: 'one', label: ask.version === asked.ids[0] ? t('Only this version') : t('Only the newest version') },
          ]} />
      ) : <p>{t('Their other versions go with them: {0}.', ask.versions)}</p>)}
      {several && ask.picked > 0 && <p>{t('Picked among them: {0}.', ask.picked)}</p>}
      {ask.used > 0 && all && <p>{t('Videos and 3D models made from {1|it|them}: {0}. They stay, but cannot be made in full from a draft any more.', ask.used, ask.pictures)}</p>}
      {held && <p>{t('Unsaved work on {0|it|them} goes too: {1}.', ask.pictures, held)}</p>}
      {ask.busy > 0 && <p>{t('In use by the work in progress, these stay: {0}.', ask.busy)}</p>}
    </Ask>
  )
}
