import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { create } from 'zustand'

import { api } from '@/api'
import { ToggleGroup } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { Ask } from '@/stations/settings/Ask'
import { fail, useStore } from '@/store'
import type { Picture } from '@/types'

/* One video, sound or 3D model deleted on its own station: at once, with Undo. Asked before only
 * where something else is lost with it. */

/** Counts what was deleted and brought back (`back`): the stations and the library read their lists again. */
export const useMade = create<{ changed: number; back: boolean; gone: string[] }>(() => ({ changed: 0, back: false, gone: [] }))
const changed = () => useMade.setState((state) => ({ changed: state.changed + 1, back: false, gone: [] }))

interface Asked {
  one: Picture
  title: string
  versions: number
  used: number
  voiced: number
  forever: boolean
  lost: boolean
  rev?: number
  changed?: boolean
}

/** Said before what the bin does not take is deleted. */
export const NO_BIN = () => t('The Recycle Bin cannot take it: it is off for this disk or has too little room. Only Undo, right after deleting, brings it back.')
/** Said where no copy for Undo can be laid aside either: the server deletes nothing before it. */
export const NO_UNDO = () => t('The Recycle Bin does not take it, and there is no room for a copy that Undo could bring back. What is deleted now is gone for good.')

/** Said when what was asked about is not what is there any more. */
export const CHANGED = () => t('Something was changed here since the question. This is how it is now.')

/** `list`: what the station shows, in its order. `onGone` is told the ids that went and what stands
 * next to them now, null when nothing is left. */
export function useDeleteMade(attribute: 'data-film' | 'data-sound' | 'data-shape', list: Picture[], onGone: (ids: string[], next: Picture | null) => void) {
  const [asked, setAsked] = useState<Asked | null>(null)
  const [what, setWhat] = useState<'both' | 'full'>('both')
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  /** The one the keys go to once the list is there anew. */
  const focus = useRef('')
  useEffect(() => {
    if (!focus.current || list.length === 0) return
    const next = document.querySelector<HTMLElement>(`[${attribute}="${focus.current}"]`)
    if (!next) return
    focus.current = ''
    ;(next.matches('button') ? next : next.querySelector<HTMLElement>('button'))?.focus()
  }, [list, attribute])

  const go = async (one: Picture, title: string, sure: boolean, id = one.id, forever = false, lost = false, since?: number) => {
    if (working.current) return
    working.current = true
    setBusy(true)
    const byKey = !!document.activeElement?.closest(`[${attribute}]`)
    try {
      const answer = await api.deleteMade(id, sure, forever, lost, since)
      if (answer.ask) {
        setWhat('both')
        setAsked({ one, title, ...answer.ask, rev: answer.rev, changed: answer.changed })
        return
      }
      setAsked(null)
      const at = list.findIndex((other) => other.id === one.id)
      const stays = id !== one.id
      const next = stays ? one : list[at + 1] ?? list[at - 1] ?? null
      if (byKey && next) focus.current = next.id
      onGone(answer.deleted ?? [], next)
      changed()
      const notice = answer.binned ? t('Deleted: {0}. It is in the Recycle Bin.', title) : t('Deleted: {0}.', title)
      const undo = answer.undo
      const run = () => void api.restoreMade(undo!).then(changed, fail)
      useStore.setState({ error: '', notice, noticeUndo: undo ? { notice, run } : null })
    } catch (error) {
      setAsked(null)
      fail(error)
      changed()
    } finally {
      working.current = false
      setBusy(false)
    }
  }

  const full = asked?.one.finished
  const dialog: ReactNode = asked && (
    <Ask title={asked.forever ? t('Delete “{0}” for good?', asked.title) : t('Delete “{0}”?', asked.title)} yes={asked.forever ? t('Delete for good') : t('Delete')} destructive busy={busy} onClose={() => setAsked(null)}
      onYes={() => void go(asked.one, asked.title, true, what === 'full' && full ? full : asked.one.id, asked.forever, asked.lost, asked.rev)}>
      {asked.changed && <p>{CHANGED()}</p>}
      {asked.forever && <p>{asked.lost ? NO_UNDO() : NO_BIN()}</p>}
      {asked.versions > 0 && (full ? (
        <ToggleGroup label={t('What to delete')} columns={2} value={what} onValueChange={(value) => setWhat(value as 'both' | 'full')}
          items={[{ value: 'both', label: t('Draft and full steps') }, { value: 'full', label: t('Only full steps') }]} />
      ) : <p>{t('Its other versions go with it: {0}.', asked.versions)}</p>)}
      {asked.used > 0 && what === 'both' && (
        <p>{t('{0} {0|video was|videos were} made from it. {0|It stays|They stay} and {0|plays|play} as before, but can no longer be joined with it or made in full from a draft.', asked.used)}</p>
      )}
      {asked.voiced > 0 && what === 'both' && (
        <p>{t('{0} {0|sound is|sounds are} said in its voice. {0|It stays|They stay} and {0|plays|play} as before, but nothing more can be said in this voice.', asked.voiced)}</p>
      )}
    </Ask>
  )
  return {
    dialog,
    remove: (one: Picture, title: string) => void go(one, title, false),
    /** Delete on the tile or the row that has the keys. */
    onKey: (event: KeyboardEvent, one: Picture, title: string) => {
      if (event.key !== 'Delete' || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.repeat) return
      event.preventDefault()
      event.stopPropagation()
      void go(one, title, false)
    },
  }
}
