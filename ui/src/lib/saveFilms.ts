import { create } from 'zustand'

import { api } from '@/api'
import { t } from '@/lib/i18n'
import { saveFile } from '@/lib/saving'
import { useStore } from '@/store'

/* A video saved as a GIF or a WebM: the file is made first, which takes a while for a long one. It
 * goes on whatever station is open, and each can be stopped (app/server/src/film_save.rs). */

export interface Saving {
  token: string
  id: string
  as: 'gif' | 'webm'
  name: string
  /** 0 to 1. */
  done: number
}

export const useSaveFilms = create<{ saving: Saving[] }>(() => ({ saving: [] }))

const stops = new Map<string, () => void>()
const leave = (token: string) => {
  stops.delete(token)
  useSaveFilms.setState((state) => ({ saving: state.saving.filter((one) => one.token !== token) }))
}

export async function saveFilm(id: string, as: 'gif' | 'webm', name: string) {
  if (useSaveFilms.getState().saving.some((one) => one.id === id && one.as === as)) return
  const token = crypto.randomUUID()
  const abort = new AbortController()
  stops.set(token, () => {
    abort.abort()
    void api.stopFilm(token).catch(() => undefined)
  })
  useSaveFilms.setState((state) => ({ saving: [...state.saving, { token, id, as, name, done: 0 }] }))
  const asking = window.setInterval(() => void api.filmComing(token).then(({ written }) =>
    useSaveFilms.setState((state) => ({ saving: state.saving.map((one) => (one.token === token ? { ...one, done: Math.max(one.done, written) } : one)) })), () => undefined), 500)
  try {
    await api.makeFilmFile({ id, as, take: token, save: name }, abort.signal)
    if (!abort.signal.aborted) saveFile(api.madeFilmUrl(token), name)
  } catch (error) {
    if (!abort.signal.aborted) useStore.setState({ error: `${name}: ${error instanceof Error ? error.message : t('The file could not be made.')}` })
  } finally {
    window.clearInterval(asking)
    leave(token)
  }
}

export function stopSaving(token: string) {
  stops.get(token)?.()
  leave(token)
}
