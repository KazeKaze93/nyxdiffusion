import { create } from 'zustand'

import { api } from '@/api'
import { useMade } from '@/lib/deleteMade'
import { t } from '@/lib/i18n'
import { savedFrom } from '@/lib/savedFrom'
import { useStore } from '@/store'
import type { Picture } from '@/types'

/* Videos of one's own taken into the library, one after another: they go on whatever station is
 * open, and each can be stopped (app/server/src/film_import.rs). */

/** What the choice of a file offers: some containers have no type of their own in a browser. */
export const FILM_FILES = 'video/*,.mp4,.m4v,.mov,.mkv,.webm,.avi,.mts,.m2ts,.3gp,.wmv,.flv,.mpg,.mpeg'
const ENDINGS = /\.(mp4|m4v|mov|mkv|webm|avi|mts|m2ts|3gp|wmv|flv|mpe?g)$/i
export const isFilm = (file: { name: string; type: string }) => file.type.startsWith('video/') || (!file.type && ENDINGS.test(file.name))

export interface Coming {
  token: string
  name: string
  /** Its place in the line, then how far it is: the share copied, and the share written after that. */
  state: 'waiting' | 'running'
  copied: number
  written: number
}

/** `added`: the last one that came, to be shown. */
export const useTakeFilms = create<{ coming: Coming[]; added: Picture | null }>(() => ({ coming: [], added: null }))

const stops = new Map<string, () => void>()
let working = Promise.resolve()

const change = (token: string, now: Partial<Coming>) =>
  useTakeFilms.setState((state) => ({ coming: state.coming.map((one) => (one.token === token ? { ...one, ...now } : one)) }))
const leave = (token: string) => {
  stops.delete(token)
  useTakeFilms.setState((state) => ({ coming: state.coming.filter((one) => one.token !== token) }))
}

async function take(token: string, file: File, then?: (film: Picture) => void, anyway = false) {
  // Stopped while it waited.
  if (!useTakeFilms.getState().coming.some((one) => one.token === token)) return
  const abort = new AbortController()
  let cancelled = false
  stops.set(token, () => {
    cancelled = true
    // Too late for it: the video is in, and its answer says so below.
    void api.stopFilm(token).then(({ late }) => late || abort.abort(), () => abort.abort())
  })
  change(token, { state: 'running' })
  // A file saved from a video that is here leads to that video; it is not taken in a second time.
  const from = anyway ? null : await savedFrom(file)
  if (cancelled) return
  if (from?.record?.video) {
    leave(token)
    useTakeFilms.setState({ added: from.record })
    const notice = t('{0} was saved from this video.', file.name)
    useStore.setState({ error: '', notice, noticeUndo: { notice, label: t('Add it as a new video'), aside: true, run: () => takeFilms([file], then, true) } })
    then?.(from.record)
    return
  }
  const asking = window.setInterval(() => void api.filmComing(token).then((now) => change(token, now), () => undefined), 500)
  try {
    const { film, short, smaller } = await api.addFilm(file, file.name, { take: token, signal: abort.signal })
    useTakeFilms.setState({ added: film })
    useMade.setState((state) => ({ changed: state.changed + 1, back: false, gone: [] }))
    useStore.setState({
      error: '', noticeUndo: null,
      notice: [cancelled ? t('It was among the videos before it could be cancelled: {0}.', file.name) : short ? t('Added to the videos: {0}. The file is damaged, only its first {1} s could be read.', file.name, short.toFixed(1)) : t('Added to the videos: {0}.', file.name), madeSmaller({ film, smaller })].filter(Boolean).join(' '),
    })
    if (!cancelled) then?.(film)
  } catch (error) {
    if (!cancelled) useStore.setState({ error: `${file.name}: ${error instanceof Error ? error.message : String(error)}` })
  } finally {
    window.clearInterval(asking)
    leave(token)
  }
}

/** What is said of a video that was too large to be written; '' of any other. */
export const madeSmaller = ({ film, smaller }: { film: Picture; smaller?: boolean }) =>
  smaller ? t('It was too large and was reduced to {0} × {1}.', film.width, film.height) : ''

/** `anyway`: also a file saved from a video that is here. */
export function takeFilms(files: File[], then?: (film: Picture) => void, anyway = false) {
  for (const file of files) {
    const token = crypto.randomUUID()
    useTakeFilms.setState((state) => ({ coming: [...state.coming, { token, name: file.name, state: 'waiting', copied: 0, written: 0 }] }))
    working = working.then(() => take(token, file, then, anyway))
  }
}

export function stopFilm(token: string) {
  stops.get(token)?.()
  leave(token)
}
