import { create } from 'zustand'

import { api } from '@/api'
import { storedLanguage, t } from '@/lib/i18n'
import { useReadAnew } from '@/stations/recipes/ReadAnew'
import { fail, useStore } from '@/store'
import type { Restored } from '@/types'

/* The library put back from a daily copy: the page says so until it was read, and brings back the pictures
 * the library lost since, from what their files say (app/server/src/restored.rs). */

export const useRestored = create<{ told: Restored | null }>(() => ({ told: null }))

let timer = 0

/** What came of it, said once; the message of the restore has done its work. */
function ended({ state, back, unread, found, error }: Restored) {
  const left = unread ? ` ${t('{0} could not be read and {0|stays|stay} on the disk.', unread)}` : ''
  const notice = back ? t('{0} {0|picture is|pictures are} back in the library.', back) + left : left.trim()
  useStore.setState({
    error: state === 'failed' ? error : '',
    notice,
    noticeUndo: back ? { notice, label: t('Open Library'), aside: true, run: () => useStore.getState().goTo('library') } : null,
  })
  // Stopped half-way, the rest is still to be brought back.
  if (state === 'done' && found <= unread) readRestored()
  if (!back) return
  useReadAnew.setState((was) => ({ changed: was.changed + 1 }))
  void useStore.getState().loadLibraryAgain().catch(fail)
}

/** Asked while it goes on; `begun`: the end of it is told here. */
async function follow(begun: boolean) {
  window.clearTimeout(timer)
  const told = await api.restored().catch(() => null)
  if (told) useRestored.setState({ told })
  if (!told || told.state === 'returning') timer = window.setTimeout(() => void follow(true), 500)
  else if (begun) ended(told)
}

/** At the start of the page. One that is going on, begun before the page was loaded anew, is followed. */
export const lookRestored = () => void api.restored().then((told) => {
  useRestored.setState({ told })
  if (told.state === 'returning') void follow(true)
}, () => undefined)

export function readRestored() {
  useRestored.setState(({ told }) => ({ told: told && { ...told, seen: true } }))
  void api.restoredSeen().catch(() => undefined)
}

export async function returnPictures() {
  try {
    useRestored.setState({ told: await api.restoredReturn() })
    await follow(true)
  } catch (error) {
    fail(error)
  }
}

/** What the library does not have, in words. */
export const missing = ({ found, others }: Restored) =>
  others
    ? t('{0} {0|picture, video, sound or 3D model|pictures, videos, sounds and 3D models} it does not have {0|was|were} found on the disk.', found)
    : t('{0} {0|picture|pictures} it does not have {0|was|were} found on the disk.', found)

export const HOW_BACK = t('They come back as pictures you added: which were picked, their batches and versions are not written in the files. Nothing is deleted.')

/** The day of the copy as a person says it; without the Russian “г.”, whose point would stand beside that of the sentence. */
export const dayOf = (day: string) => new Date(`${day}T00:00`).toLocaleDateString(storedLanguage(), { day: 'numeric', month: 'long', year: 'numeric' }).replace(/\s?г\.$/, '')
