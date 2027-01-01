import { useSaveFilms } from '@/lib/saveFilms'
import { useWatching } from '@/lib/watching'
import { useStore } from '@/store'

/** In a browser tab, the browser asks before the page is left or reloaded while a tool holds
 * work that was not kept. */
function askBeforeLeaving(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = '' // what older browsers need to ask
}
let guarding = false
function guardTab() {
  if (guarding) return
  guarding = true
  let on = false
  const follow = () => {
    const unkept = useStore.getState().unkept !== ''
    if (unkept === on) return
    on = unkept
    if (on) window.addEventListener('beforeunload', askBeforeLeaving)
    else window.removeEventListener('beforeunload', askBeforeLeaving)
  }
  follow()
  useStore.subscribe(follow)
}

/** Whether the page stands drawn, on its <html>: what the check of a finished build looks at
 * (app/scripts). The stations have a size and the colours are there; a fault that takes the whole
 * page away takes the word back. */
let followingDrawn = false
export function followDrawn() {
  if (followingDrawn) return
  followingDrawn = true
  const html = document.documentElement
  const root = document.getElementById('root')!
  const look = () => {
    const box = root.querySelector('nav button')?.getBoundingClientRect()
    const drawn = useStore.getState().options !== null && !!box && box.width > 0 && box.height > 0 && getComputedStyle(html).getPropertyValue('--background').trim() !== ''
    if (drawn) html.dataset.drawn = 'yes'
    else delete html.dataset.drawn
    return drawn
  }
  const first = window.setInterval(() => look() && window.clearInterval(first), 250)
  new MutationObserver(look).observe(root, { childList: true })
}

/** In the desktop app's window, its shell (app/src-tauri) asks before quitting: it is told
 * whether a tool holds work that was not kept, which jobs are at work, which films are being saved and whether the page stands drawn. */
type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>
const desktop = (window as unknown as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__?.core?.invoke

/** Tell the app's shell those things: once now, then each time one of them changes. In a
 * browser tab, ask before leaving instead. */
let reporting = false
export function reportToApp() {
  guardTab()
  followDrawn()
  if (!desktop || reporting) return
  reporting = true
  let last = ''
  const tell = () => {
    const { unkept, jobs } = useStore.getState()
    // The watched folder's pictures are not among the jobs. One name for all of them: who has
    // agreed to stop one is not asked again because the next has begun.
    const folder = useWatching.getState().told?.now ? ['watched'] : []
    const state = { unkept: unkept !== '', jobs: [...jobs.filter((job) => job.state === 'waiting' || job.state === 'running' || job.state === 'paused').map((job) => job.id), ...folder], films: useSaveFilms.getState().saving.map((one) => one.token), drawn: document.documentElement.dataset.drawn === 'yes' }
    const key = JSON.stringify(state)
    if (key === last) return
    last = key
    // One that did not arrive is sent once more: nothing of it may change again.
    desktop('page_state', state).catch(() => {
      if (key !== last) return
      last = ''
      window.setTimeout(tell, 1000)
    })
  }
  tell()
  useStore.subscribe(tell)
  useWatching.subscribe(tell)
  useSaveFilms.subscribe(tell)
  new MutationObserver(tell).observe(document.documentElement, { attributes: true, attributeFilter: ['data-drawn'] })
  // The theme and motion too, so the app's own page (setup, start, failure) looks the same next
  // time, and how its start shows the steps and what runs along its line (lib/splash.ts).
  let look = ''
  const tellLook = () => {
    const root = document.documentElement
    const now = {
      theme: root.classList.contains('dark') ? 'dark' : 'light',
      motion: root.dataset.motion || 'system',
      splash: root.dataset.splash || 'list',
      figure: root.dataset.figure || 'spark',
    }
    const key = `${now.theme} ${now.motion} ${now.splash} ${now.figure}`
    if (key === look) return
    look = key
    desktop?.('set_look', now).catch(() => undefined)
  }
  tellLook()
  new MutationObserver(tellLook).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-motion', 'data-splash', 'data-figure'] })
}
