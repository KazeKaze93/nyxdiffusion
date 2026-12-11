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

/** In the desktop app's window, its shell (app/src-tauri) asks before quitting: it is told
 * whether a tool holds work that was not kept and whether a job is running. */
type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>
const desktop = (window as unknown as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__?.core?.invoke

/** Tell the app's shell those two things: once now, then each time either of them changes. In a
 * browser tab, ask before leaving instead. */
let reporting = false
export function reportToApp() {
  guardTab()
  if (!desktop || reporting) return
  reporting = true
  let last = ''
  const tell = () => {
    const { unkept, jobs } = useStore.getState()
    const state = { unkept: unkept !== '', busy: jobs.some((job) => job.state === 'waiting' || job.state === 'running' || job.state === 'paused') }
    const key = JSON.stringify(state)
    if (key === last) return
    last = key
    desktop('page_state', state).catch(() => undefined)
  }
  tell()
  useStore.subscribe(tell)
}
