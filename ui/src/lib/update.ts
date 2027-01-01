import { create } from 'zustand'

import { desktopInvoke } from '@/lib/desktop'
import { t } from '@/lib/i18n'
import { leave, useMessages } from '@/lib/messages'
import { isLater } from '@/lib/releaseNotes'
import { useStore } from '@/store'

/* The app updating itself (app/src-tauri/src/update.rs), as every station and the Settings show it:
 * only in the desktop app's window. */

export type UpdateView = {
  current: string
  /** What is new in it, in English; empty in a build made without it. */
  notes?: string
  /** The same in other languages, by their codes; absent in a program before 0.2.1. */
  notesIn?: Record<string, string>
  can: boolean
  auto: boolean
  checking: boolean
  checked: boolean
  /** When a check last succeeded, in milliseconds; absent until one has since the app started. */
  checkedAt?: number | null
  /** `packages`: whether it may bring other Python packages, downloaded at its first start. */
  found: { version: string; notes: string; notesIn?: Record<string, string>; date: string; packages?: boolean } | null
  error: string
  /** What kind of failure `error` is: offline, refused, unreadable, package, denied, signature, other; empty when none. */
  trouble: string
  /** Whether the install failed, not a look for a new version: then trying again installs. */
  installFailed?: boolean
  /** Whether the last install did not get to its end: the same version is then offered again. */
  unfinished?: boolean
  /** Whether installing asks for the administrator's password (a .deb). */
  password?: boolean
  installing: boolean
  /** Whether a file is being downloaded, which an install stops. */
  downloading?: boolean
  exporting?: boolean
  done: number
  total: number | null
}

interface UpdateState {
  view: UpdateView | null
  /** A look or an install asked for by the page: the shell answers it only at its end. */
  going: boolean
  /** Why a command was refused. */
  problem: string
  /** The failed install was taken off the list of downloads. */
  cleared: boolean
  /** Settings show it in full: no notice says it a second time. */
  open: boolean
  /** The new version that was told of last, also in an earlier run. */
  out: string
}

const OUT = 'nyxdiffusion.update-told'
const kept = () => {
  try {
    return window.localStorage.getItem(OUT) ?? ''
  } catch {
    return ''
  }
}
export const useUpdate = create<UpdateState>(() => ({ view: null, going: false, problem: '', cleared: false, open: false, out: kept() }))

/** The new version there is to install, '' for none, or while nobody asked for new versions to be looked for. One told
 * of in an earlier run counts until a look says otherwise. */
export function newVersion({ view, out }: Pick<UpdateState, 'view' | 'out'>) {
  if (!view?.can || !view.auto) return ''
  const version = view.found?.version ?? out
  return version && isLater(version, view.current) ? version : ''
}

function remember(out: string) {
  useUpdate.setState({ out })
  try {
    if (out) window.localStorage.setItem(OUT, out)
    else window.localStorage.removeItem(OUT)
  } catch {
    // A browser that keeps nothing: said again at the next start.
  }
}

/** Each new version is told of once, on whatever station is open; after that the mark at Settings stays. Told, and counted
 * as told, only while the window is looked at; not at all while Settings show it in full. */
function tellOfNew() {
  const { view, out, open } = useUpdate.getState()
  if (!view || view.checking || view.installing) return
  // Looked, and there is none any more: installed, or taken back.
  if (out && !view.found && view.checked && !view.error) return remember('')
  const version = newVersion({ view, out: '' })
  if (!version || version === out) return
  if (!open && (!document.hasFocus() || useStore.getState().options === null)) return
  remember(version)
  if (open) return
  const notice = t('NyxDiffusion {0} is out.', version)
  useStore.setState({ notice, noticeUndo: { notice, label: t('What is new'), aside: true, run: () => useStore.getState().showSettings('updates', '[data-setting="version"]') } })
}

/** The shell's word that a look or an install has begun, from wherever it was asked (update.rs, `tell_page`). */
const BEGUN = 'nyx-update'

/** Whether the installer is here whole and is about to run. */
export const isHere = (view: UpdateView) => view.installing && !!view.total && view.done >= view.total

/** Said while the window is still there: after this nothing of the program is on the screen for a while. */
export const closingSaid = (view: UpdateView) => t('NyxDiffusion {0} is downloaded. The program closes to install it and opens again by itself.', view.found?.version ?? '')

/** The notice of the stage it is at. */
let told = ''
function take(view: UpdateView) {
  const was = useUpdate.getState().view
  useUpdate.setState({ view, ...(view.installing && { cleared: false }) })
  tellOfNew()
  // What was said of it holds no longer: another stage, or it failed.
  const stage = view.installing ? (isHere(view) ? 'here' : 'coming') : ''
  const before = was?.installing ? (isHere(was) ? 'here' : 'coming') : ''
  if (stage !== before) {
    for (const entry of useMessages.getState().said) if (entry.text === told) leave(entry.id)
    told = ''
  }
  if (!was || !stage || stage === before || useUpdate.getState().open) return
  const version = view.found?.version ?? ''
  told = stage === 'here' ? closingSaid(view) : t('NyxDiffusion {0} is downloading. Then the program closes and opens again by itself.', version)
  useStore.setState({ notice: told, noticeUndo: null })
}

let timer: number | null = null
/** How it stands now, and twice a second while it looks or downloads. */
export async function readUpdate(): Promise<void> {
  const invoke = desktopInvoke()
  if (timer !== null) window.clearTimeout(timer)
  timer = null
  if (!invoke) return
  try {
    take((await invoke('update_state')) as UpdateView)
  } catch {
    // Asked again below while something goes on.
  }
  const { view, going } = useUpdate.getState()
  if (going || view?.checking || view?.installing) {
    if (timer !== null) window.clearTimeout(timer)
    timer = window.setTimeout(() => void readUpdate(), 500)
  }
}

/** Give the shell a command of its updates; it answers with how it stands then. */
export async function askUpdate(command: 'update_check' | 'update_install' | 'update_auto', args?: Record<string, unknown>) {
  const invoke = desktopInvoke()
  if (!invoke) return
  const long = command !== 'update_auto'
  useUpdate.setState({ problem: '', ...(long && { going: true }) })
  const answer = invoke(command, args)
  if (long) void readUpdate()
  try {
    take((await answer) as UpdateView)
  } catch (error) {
    useUpdate.setState({ problem: String(error) })
  } finally {
    if (long) useUpdate.setState({ going: false })
  }
}

/** From the start of the page to its end: how it stands, and whenever something begins. */
export function followUpdate() {
  if (!desktopInvoke()) return () => undefined
  const look = () => void readUpdate()
  look()
  window.addEventListener(BEGUN, look)
  window.addEventListener('focus', tellOfNew)
  const leaveStore = useStore.subscribe((state, before) => state.options !== before.options && tellOfNew())
  return () => {
    window.removeEventListener('focus', tellOfNew)
    leaveStore()
    window.removeEventListener(BEGUN, look)
    if (timer !== null) window.clearTimeout(timer)
    timer = null
  }
}
