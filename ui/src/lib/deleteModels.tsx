import { useEffect, useRef, useState, type ReactNode } from 'react'

import { api } from '@/api'
import { shortSize } from '@/lib/civitai'
import { t } from '@/lib/i18n'
import { shortName } from '@/lib/loras'
import { modelTitle } from '@/lib/modelTitle'
import { Ask } from '@/stations/settings/Ask'
import { fail, modelOf, useStore } from '@/store'
import type { ModelEntry, ModelKind, SheetRequest } from '@/types'

/* One or several models deleted from the shelf: at once, with Undo, as a video or a sound. Asked
 * before only where the user may not know what goes with it: it is loaded, other programs read it
 * too, or no bin takes it. The last is a question of its own. */

interface Asked {
  entries: ModelEntry[]
  sure: boolean
  loaded: string[]
  folders: string[]
  forever: string[]
  bytes: number
}

/** What another model in the form changes, to be put back by Undo. */
const TAKEN = ['model', 'steps', 'cfg', 'sampler', 'scheduler', 'width', 'height', 'switch', 'mix', 'sampling', 'shift', 'guidance', 'prediction'] as const

/** The form does not go on naming a checkpoint that is gone: the first of the rest is chosen. Tells
 * its name, and gives what puts the former one back. */
function leaveGone(): { chosen: string; back: () => void } | null {
  const { options, request: before } = useStore.getState()
  if (!options || !before || !options.models.length) return null
  const second = before.switch?.model ?? before.mix?.model
  if (second && !options.models.includes(second)) useStore.getState().setRequest({ switch: undefined, mix: undefined })
  const gone = !options.models.includes(modelOf(useStore.getState()))
  if (gone) useStore.getState().pickModel(options.models[0])
  const after = useStore.getState().request
  if (after === before) return null
  return {
    chosen: gone ? shortName(options.models[0]) : '',
    back: () => {
      const now = useStore.getState().request
      if (now?.model !== after?.model) return // another one was chosen since
      useStore.getState().setRequest(Object.fromEntries(TAKEN.map((key) => [key, before[key]])) as Partial<SheetRequest>)
    },
  }
}

/** `list`: what the shelf shows, in its order: the keys go to the next one of it. */
export function useDeleteModels(kind: ModelKind, list: ModelEntry[], onGone: (files: string[]) => void) {
  const [asked, setAsked] = useState<Asked | null>(null)
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  /** Delete pressed on others while the folders are read anew after the one before: their turn comes after it. */
  const later = useRef<ModelEntry[]>([])
  /** The list as it is when their turn comes, not as it was at the first press. */
  const now = useRef(list)
  useEffect(() => { now.current = list }, [list])
  /** The one that takes the keys once the list is there anew. */
  const focus = useRef('')
  /** It was begun from a tile: a question in between has the keys by the time it is answered. */
  const fromTile = useRef(false)
  useEffect(() => {
    if (!focus.current) return
    const next = document.querySelector<HTMLElement>(`[data-model-file="${CSS.escape(focus.current)}"]`)
    if (!next || document.querySelector('[role="alertdialog"]')) return
    focus.current = ''
    next.focus()
  }, [list])

  const go = async (entries: ModelEntry[], sure = false, forever = false) => {
    if (!entries.length) return
    if (working.current) {
      if (!sure) later.current = [...later.current, ...entries.filter((entry) => !later.current.some((one) => one.file === entry.file))]
      return
    }
    working.current = true
    let asking = false
    setBusy(true)
    if (!sure) fromTile.current = !!document.activeElement?.closest('[data-model-file]')
    try {
      const answer = await api.deleteModels(kind, entries, sure, forever)
      if (answer.ask) {
        asking = true
        const { loaded = [], folders = [], forever: lost = [], bytes = 0 } = answer.ask
        setAsked({ entries, sure, loaded, folders, forever: lost, bytes })
        return
      }
      setAsked(null)
      const deleted = answer.deleted ?? []
      if (fromTile.current) {
        const shown = now.current
        const at = shown.findIndex((entry) => entry.file === entries[0].file)
        const stays = (entry: ModelEntry) => !deleted.includes(entry.file)
        focus.current = (shown.slice(at + 1).find(stays) ?? shown.slice(0, Math.max(0, at)).reverse().find(stays))?.file ?? ''
      }
      onGone(deleted)
      await useStore.getState().lookForModels(true)
      const other = kind === 'checkpoints' ? leaveGone() : null
      const names = deleted.length === 1 ? modelTitle(entries.find((entry) => entry.file === deleted[0])?.name ?? deleted[0]) : t('{0} {0|model|models}', deleted.length)
      const notice = [
        answer.binned ? t('Deleted: {0}. It is in the Recycle Bin.', names) : t('Deleted: {0}.', names),
        answer.left?.length ? t('Another program holds these, they stay: {0}.', answer.left.join(', ')) : '',
        other?.chosen ? t('Now chosen: {0}.', other.chosen) : '',
      ].filter(Boolean).join(' ')
      const run = () =>
        void api.restoreModels(answer.undo!).then(async () => {
          await useStore.getState().lookForModels(true)
          other?.back()
          useStore.setState({ notice: '', noticeUndo: null })
        }).catch((error) => {
          fail(error)
          void useStore.getState().lookForModels(true)
        })
      useStore.setState({ error: '', notice, noticeUndo: answer.undo ? { notice, run } : null })
    } catch (error) {
      setAsked(null)
      fail(error)
      void useStore.getState().lookForModels(true)
    } finally {
      working.current = false
      setBusy(false)
      const next = later.current
      later.current = []
      // A question has the keys to itself; one deleted meanwhile is not deleted again.
      const there = new Set(useStore.getState().models[kind]?.map((entry) => entry.file))
      if (!asking) void go(next.filter((entry) => there.has(entry.file)))
    }
  }

  const title = asked && (asked.entries.length === 1 ? t('Delete “{0}”?', modelTitle(asked.entries[0].name)) : t('Delete {0} {0|model|models}?', asked.entries.length))
  const dialog: ReactNode = asked && (
    <Ask key={asked.forever.length ? 'forever' : 'sure'} title={asked.forever.length ? t('Delete permanently?') : title!} yes={asked.forever.length ? t('Delete permanently') : t('Delete')} destructive busy={busy}
      onClose={() => setAsked(null)} onYes={() => void go(asked.entries, true, asked.forever.length > 0)}>
      {asked.loaded.length > 0 && <p>{t('It is loaded now: {0}.', asked.loaded.join(', '))}</p>}
      {asked.folders.length > 0 && (
        <>
          <ul className="flex flex-col gap-1 rounded-md bg-secondary px-2 py-1.5 text-xs">
            {asked.folders.map((folder) => <li key={folder} className="[overflow-wrap:anywhere]">{folder}</li>)}
          </ul>
          <p className="text-warning">{t('Some files are outside the NyxDiffusion folder. Deleting them also removes them from any other program that uses them.')}</p>
        </>
      )}
      {asked.forever.length > 0 ? (
        <>
          <p>{t('{0|This file|These files} cannot go to the Recycle Bin. What is deleted now cannot be brought back.', asked.forever.length)}</p>
          <ul className="scroll-thin flex max-h-40 flex-col gap-1 overflow-y-auto rounded-md bg-secondary px-2 py-1.5 text-xs">
            {asked.forever.map((file) => <li key={file} className="[overflow-wrap:anywhere]">{file}</li>)}
          </ul>
          <p className="tabular-nums text-muted-foreground">{shortSize(asked.bytes)}</p>
        </>
      ) : null}
    </Ask>
  )
  return { dialog, busy, next: focus, remove: (entries: ModelEntry[]) => void go(entries) }
}
