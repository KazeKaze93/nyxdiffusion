import { useStore } from '@/store'

/** Whether the page is shown as a layer over the host's own page. The host loads it as
 * /nyxdiffusion/ui?in=host; nothing else is taken as a sign of it. */
export const inLayer = new URLSearchParams(window.location.search).get('in') === 'host'

/** Tell the host page something. Only in the layer, and only to a page of the same origin. */
function post(message: { type: string; [key: string]: unknown }) {
  if (inLayer && window.parent !== window) window.parent.postMessage(message, window.location.origin)
}

/** Hide the layer: the host keeps the page as it is, so nothing is asked and nothing is lost.
 * What has the focus lets it go first, so that the page's keys stop with it. */
export function hideLayer() {
  const focused = document.activeElement
  if (focused instanceof HTMLElement) focused.blur()
  post({ type: 'NYXD_HIDE' })
}

/** In a tab of its own, the browser asks before the page is left or reloaded while a tool holds
 * work that was not kept, as the host page does for the layer. */
function askBeforeLeaving(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = '' // what older browsers need to ask
}
let guarding = false
function guardTab() {
  if (inLayer || guarding) return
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

/** In the desktop app's window, its shell (app/src-tauri) asks before quitting: it is told the
 * same two things the host page is told. */
type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>
const desktop = (window as unknown as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__?.core?.invoke

/** In the layer, tell the host whether a tool holds work that was not kept, and whether a job
 * is running: once now, then each time either of them changes. In the desktop app, tell its
 * shell. In a tab of its own, ask before leaving instead. */
let reporting = false
export function reportToHost() {
  guardTab()
  if ((!inLayer && !desktop) || reporting) return
  reporting = true
  let last = ''
  const tell = () => {
    const { unkept, jobs } = useStore.getState()
    const state = { unkept: unkept !== '', busy: jobs.some((job) => job.state === 'waiting' || job.state === 'running' || job.state === 'paused') }
    const key = JSON.stringify(state)
    if (key === last) return
    last = key
    if (inLayer) post({ type: 'NYXD_STATE', ...state })
    else desktop?.('page_state', state).catch(() => undefined)
  }
  tell()
  useStore.subscribe(tell)
}
