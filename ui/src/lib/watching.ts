import { create } from 'zustand'

import { api, type WatchLook, type WatchTold } from '@/api'
import { useStore } from '@/store'

/** What is being set up before a folder is watched: which work, and what it was opened with. */
export interface WatchSetup {
  kind: 'finish' | 'adjust'
  folder?: string
  /** The words of pictures that have none, for Hires fix. */
  prompt?: string
  look?: WatchLook
}

interface WatchingState {
  /** How the server says it stands; null until it has answered. */
  told: WatchTold | null
  setup: WatchSetup | null
  open: boolean
  setOpen: (open: boolean) => void
}

/** The watched folder: one block, opened from its sign in the top bar at any station. */
export const useWatching = create<WatchingState>((set) => ({
  told: null,
  setup: null,
  open: false,
  // What was being set up goes with the block that showed it.
  setOpen: (open) => set(open ? { open } : { open, setup: null }),
}))

/** Opens the block: how the watch stands, or how to switch one on. */
export function openWatching(setup: WatchSetup = { kind: 'finish' }) {
  const { told } = useWatching.getState()
  useWatching.setState({ open: true, setup: told && told.state !== 'off' ? null : setup })
}

let timer: number | null = null

/** Takes in what the server said, and asks again in a moment while a folder is watched. */
export function takeWatching(told: WatchTold) {
  useWatching.setState({ told })
  // A picture may have been made with another checkpoint than the one loaded before it.
  const { options } = useStore.getState()
  if (told.now && told.loaded && options && options.model !== told.loaded) useStore.setState({ options: { ...options, model: told.loaded } })
  if (timer !== null) window.clearTimeout(timer)
  timer = null
  if (told.state === 'off') return
  const soon = !!told.now || (told.state === 'on' && (told.waiting ?? 0) > 0)
  timer = window.setTimeout(readWatching, soon ? 1000 : 3000)
}

/** Asks how the watch stands. The page says nothing when it cannot: the next answer will. */
export function readWatching() {
  timer = null
  api
    .watching()
    .then(takeWatching)
    .catch(() => {
      if (timer === null) timer = window.setTimeout(readWatching, 5000)
    })
}

/** Pauses, goes on, tries what failed again, or turns the watch off. */
export const doWatching = (what: 'pause' | 'resume' | 'retry' | 'end') =>
  api
    .watchDo(what)
    .then(takeWatching)
    .catch((error: Error) => useStore.setState({ error: error.message }))
