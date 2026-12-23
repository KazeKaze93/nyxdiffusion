import { useSyncExternalStore } from 'react'

import { api } from '@/api'
import { useStore } from '@/store'

import { after, type Live, type LiveWork } from './liveFrames'

/** The live picture of the work (the engine's nyxdiffusion/live.py): the guess of the clean
 * picture at each step, on the tile being made; the spot a detailer is on; the steps a finished
 * picture went through. Asked for on its own, more often than the jobs are, and only while a
 * tile that shows it is on the page. */

const LIVE_KEY = 'nyxdiffusion.livePicture'
const PATH_KEY = 'nyxdiffusion.livePath'
const ASK_MS = 250
const ASK_AWAY_MS = 1500
/** The kinds of job whose pictures stand on tiles. */
const KINDS = ['sheet', 'like', 'matrix', 'finish']

const NOTHING: Live = { work: null, job: '', frames: {} }

let now = NOTHING
let seen = -1
let timer: number | null = null
let asking = false
const listeners = new Set<() => void>()
let unwatch: (() => void) | null = null

const say = (next: Live) => {
  now = next
  listeners.forEach((listener) => listener())
}

const running = () => useStore.getState().jobs.some((job) => job.state === 'running' && KINDS.includes(job.kind))

async function ask() {
  timer = null
  if (!listeners.size || asking) return
  if (!running()) {
    if (now.work) say({ ...now, work: null })
    return
  }
  asking = true
  try {
    const told = await api.live(seen)
    if (told.seq !== seen || told.seq < 0) {
      seen = told.seq
      if ('job' in told) say(after(now, told as LiveWork))
    }
  } catch {
    // The engine is busy or gone: the jobs say so; the tile keeps what it shows.
  } finally {
    asking = false
  }
  soon(document.hidden ? ASK_AWAY_MS : ASK_MS)
}

function soon(ms: number) {
  if (timer === null && !asking && listeners.size) timer = window.setTimeout(() => void ask(), ms)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  // Each change of the jobs may be the start of one, or its end.
  unwatch ??= useStore.subscribe((state, was) => {
    if (state.jobs !== was.jobs) soon(0)
  })
  soon(0)
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    unwatch?.()
    unwatch = null
    if (timer !== null) window.clearTimeout(timer)
    timer = null
    seen = -1
  }
}

/** The part of it `pick` takes: the same value as before when nothing of that part changed. */
export function useLive<T>(pick: (live: Live) => T): T {
  return useSyncExternalStore(subscribe, () => pick(now))
}

/** The last frame of a picture just made, to stand in its place until the file is there. */
export function lastFrame(id: string): string {
  if (!storedLive()) return ''
  const number = useStore.getState().jobs.find((job) => job.id === now.job)?.pictures.indexOf(id) ?? -1
  return number < 0 ? '' : (now.frames[number] ?? '')
}

const paths = new Map<string, Promise<{ count: number; strip: string }>>()
/** Strips kept on the page at most; the server keeps the rest. */
const PATHS = 60

/** The steps a picture went through, {count 0} when they are not kept. */
export function pathOf(id: string) {
  let path = paths.get(id)
  if (!path) {
    path = api.livePath(id)
    path.catch(() => paths.delete(id))
    paths.set(id, path)
    if (paths.size > PATHS) paths.delete(paths.keys().next().value as string)
  }
  return path
}

const stored = (key: string) => {
  try {
    return window.localStorage.getItem(key) !== '0'
  } catch {
    return true
  }
}
const keep = (key: string, on: boolean) => {
  try {
    window.localStorage.setItem(key, on ? '1' : '0')
  } catch {
    // A browser that keeps nothing: it stays as it is by default.
  }
}

/** On unless turned off in this browser. */
export const storedLive = () => stored(LIVE_KEY)
export const storedPath = () => stored(PATH_KEY)
export const chooseLive = (on: boolean) => keep(LIVE_KEY, on)
export const choosePath = (on: boolean) => keep(PATH_KEY, on)
