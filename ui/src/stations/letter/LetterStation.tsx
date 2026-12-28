import { useEffect, type DragEvent } from 'react'

import { api as works } from '@/api'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { PICTURE_DRAG } from '@/lib/pages'
import { useStore as useWorks } from '@/store'

import { onEditorMessage, tellHost } from './bridge'
import { Canvas } from './components/Canvas'
import { ComicStrip } from './components/ComicStrip'
import { QuickBar } from './components/QuickBar'
import { SidePanel } from './components/SidePanel'
import { ToolRail } from './components/ToolRail'
import { Button, Icon, IconButton } from './components/controls'
import { scaledTo } from './geometry'
import { areaOf } from './objects'
import { chosenKey, drawn, pageChanged, setWords, useStore, wordsOf } from './store'
import type { Region, Slot, Tool } from './types'
import { t } from '@/lib/i18n'

/** The keys that pick a tool, by their place on the keyboard: they work in any layout. */
const TOOL_KEYS: Record<string, Tool> = { KeyV: 'off', KeyB: 'bubble', KeyP: 'brush', KeyE: 'eraser', KeyG: 'panels', KeyO: 'voice', KeyK: 'card' }
/** The tools that work only on a comic page. */
const PAGE_TOOLS: Tool[] = ['panels', 'voice', 'card']

// Text entry keeps Escape for itself: the first Esc leaves the field (its onBlur applies the text), the next one goes back.
const TEXT_INPUT_TYPES = new Set(['text', 'number', 'search', ''])
function isTextEntry(target: EventTarget | null): target is HTMLElement {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true
  return target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(target.type)
}

/** Which picture the editor holds, and which version of it: coming back to the station with
 * the same one keeps what was written and placed. `ready`: the picture is open and what was
 * kept for it is back on it, so what the editor holds from now on is this picture's. */
/** `shelved`: what was lettered while the picture had another shape; it stays kept until something new is lettered. */
let held: { picture: string; clean: string; ready: boolean; shelved: Kept | null } | null = null
let first = true // the first picture since the program's page was opened

/** What was written and placed for a picture, kept in the browser so that it is there again
 * after the page is loaded anew. The look (fonts, colors) is the editor's own and is kept by it. */
interface Kept {
  at: number
  width: number
  height: number
  text: string
  caption: string
  sfx: string
  pins: Slot['pins']
  regions: Region[]
  flags?: Slot['flags']
}
const KEPT = 'nyxdiffusion.letter.'
const KEPT_MOST = 40 // pictures; the oldest go first

function readKept(picture: string): Kept | null {
  try {
    const kept = JSON.parse(localStorage.getItem(KEPT + picture) ?? 'null') as Kept | null
    return kept && typeof kept.text === 'string' && Array.isArray(kept.regions) && typeof kept.pins === 'object' ? kept : null
  } catch {
    return null
  }
}

function writeKept(picture: string, kept: Kept) {
  try {
    const nothing = !kept.text && !kept.caption && !kept.sfx && !kept.regions.length && !Object.keys(kept.pins).length
    if (nothing) {
      localStorage.removeItem(KEPT + picture)
      return
    }
    localStorage.setItem(KEPT + picture, JSON.stringify(kept))
    const keys = Object.keys(localStorage).filter((key) => key.startsWith(KEPT))
    if (keys.length > KEPT_MOST) {
      const age = (key: string) => (JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<Kept>).at ?? 0
      for (const key of keys.sort((a, b) => age(a) - age(b)).slice(0, keys.length - KEPT_MOST)) localStorage.removeItem(key)
    }
  } catch {
    // No room, or no storage at all: the work is still there while the page is open.
  }
}

/** Keep what is written and placed for the picture the editor holds. Only the picture's own
 * words: those written on a comic page are the page's. */
function keepHeld() {
  const { text, caption, sfx } = wordsOf('own')
  const { own } = useStore.getState().slots
  // What another shape of the picture held gives way to new lettering alone.
  const { shelved } = held ?? {}
  if (shelved && own && !own.regions.length && !Object.keys(own.pins).length && text === shelved.text && caption === shelved.caption && sfx === shelved.sfx) return
  if (held?.ready && own?.of === held.picture) {
    writeKept(held.picture, { at: Date.now(), width: own.width, height: own.height, text, caption, sfx, pins: own.pins, regions: own.regions, flags: own.flags })
  }
}

/** What is Letter's own of its top row. The name, the seed, undo and redo, Keep and Close are
 * in the top bar of the page. A switch takes the editor from the picture of the tray to a comic
 * page made of the tray's pictures, and back. */
function TopBar({ seed, size }: { seed: string; size: string }) {
  const slot = useStore((state) => state.slots[state.source])
  const asked = useWorks((state) => state.fixing)
  const onPage = useStore((state) => state.source === 'page')
  const pageSize = useStore((state) => state.page.size)
  const showOriginal = useStore((state) => state.showOriginal)
  const showFrames = useStore((state) => state.showFrames)
  const canUndo = useStore((state) => state.canUndo)
  const canRedo = useStore((state) => state.canRedo)
  const { setShowOriginal, setShowFrames, setSource, undo, redo } = useStore.getState()
  // With nothing lettered the result is the picture as it came: there is nothing to keep. A page
  // is worth keeping as soon as it is there: it is a new picture, lettered or not.
  // Only of the picture asked for: while it is being opened, the former one is still shown.
  const lettered = !!slot && !slot.empty && slot.version > 0 && slot.of === asked
  const keepable = onPage ? !!slot : lettered
  // Not off while it is drawn: leaving the text by pressing Keep starts a drawing, and a button that
  // goes off under the press takes no click. Both ways of keeping wait for the drawing.
  useToolBar({
    seed: onPage ? '' : seed,
    size: onPage ? `${pageSize[0]} × ${pageSize[1]}` : size,
    undo,
    redo,
    canUndo,
    canRedo,
    undoHint: t('Undo (Ctrl+Z)'),
    redoHint: t('Redo (Ctrl+Shift+Z)'),
    keep: () => {
      if (!slot) return
      if (onPage) void useStore.getState().savePage()
      // What is being typed is kept too: the picture the server holds has to be the one shown.
      else
        void drawn().then(() => {
          // Another picture may have been opened meanwhile: this one is no longer Letter's.
          if (useStore.getState().slots.own?.session === slot.session && slot.of === useWorks.getState().fixing) tellHost({ type: 'SDCL_TO_GALLERY', session: slot.session })
        })
    },
    // What Keep makes of a page is its saved copy in the comic; Export makes a picture of it.
    keepLabel: onPage ? t('Save page') : undefined,
    canKeep: keepable,
    keepHint: onPage
      ? slot
        ? t('Save the page into the comic, to open and change it again')
        : t('Put pictures into the panels first: there is no page yet')
      : lettered
        ? t('Put the lettered picture into the tray in place of this one')
        : t('Write something first: there is nothing to keep yet'),
    close: () => tellHost({ type: 'SDCL_CLOSE' }),
  })
  return (
    <header className="flex h-10 shrink-0 items-center gap-2 border-b border-cl-border bg-cl-surface px-3">
      <Button variant="quiet" active={!onPage} onClick={() => onPage && setSource('own')} title={t('Letter the picture from the tray')}>
        {t('Picture')}</Button>
      <Button
        variant="quiet"
        active={onPage}
        onClick={() => !onPage && setSource('page')}
        title={t('Make a comic page of several pictures of the tray: panels, crops and text across the page')}
      >
        {t('Comic page')}</Button>
      <span className="h-5 w-px shrink-0 bg-cl-border" aria-hidden="true" />
      <div role="toolbar" aria-label={t('Tool settings')} className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
        <QuickBar />
      </div>
      <IconButton label={t('Frames and areas (F)')} active={showFrames} onClick={() => setShowFrames(!showFrames)}>
        <Icon>
          <path d="M2 5V2h3M11 2h3v3M14 11v3h-3M5 14H2v-3" />
          <rect x="5" y="5" width="6" height="6" />
        </Icon>
      </IconButton>
      <Button
        variant="quiet"
        active={showOriginal}
        disabled={!slot}
        onHold={setShowOriginal}
        title={t('Hold to see the picture without lettering (C)')}
      >
        <Icon>
          <path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
          <circle cx="8" cy="8" r="2" />
        </Icon>
        {t('Hold to see original')}</Button>
    </header>
  )
}

function StatusLine() {
  const busy = useStore((state) => state.busy)
  const status = useStore((state) => state.status)
  const warning = useStore((state) => state.warning)
  const error = useStore((state) => state.error)
  const pinned = useStore((state) => {
    const slot = state.slots[state.source]
    return slot ? Object.keys(slot.pins).length : 0
  })
  const tone = error ? 'bg-cl-danger' : warning ? 'bg-cl-warning' : 'bg-cl-accent'
  const text = error ?? (busy ? t('Working…') : status)
  return (
    <footer className="flex h-8 shrink-0 items-center gap-2 border-t border-cl-border bg-cl-surface px-3 text-xs" aria-live="polite">
      {text && <span className={`h-2 w-2 shrink-0 rounded-full ${tone} ${busy && !error ? 'animate-pulse' : ''}`} />}
      {/* A warning can be longer than the line: pointing at it shows it whole. */}
      <span className={`min-w-0 truncate ${error ? 'text-cl-danger' : 'text-cl-muted'}`} title={text || undefined}>
        {text}
      </span>
      {pinned > 0 && (
        <span className="ml-auto shrink-0 whitespace-nowrap text-cl-muted">
          {pinned} {' '}{t('placed by hand ·')}{' '}
          <button
            type="button"
            title={t('Return all manually placed items to automatic placement')}
            onClick={() => useStore.getState().clearPins()}
            className="text-cl-accent-text hover:underline"
          >
            {t('Place all automatically')}</button>
        </span>
      )}
    </footer>
  )
}

/** The Letter station: the editor of sd-comic-lettering, with NyxDiffusion as its host. The
 * picture comes from the tray, in its newest version that has no lettering on it; what is kept
 * goes back to the tray in its place.
 *
 * The editor listens to the keys of the whole window. That is safe here because the station
 * is on the page only while it is the one in use. */
export function LetterStation() {
  const fixing = useWorks((state) => state.fixing)
  const picture = useWorks((state) => state.tray.find((entry) => entry.id === state.fixing))
  const clean = picture ? picture.clean || picture.id : null
  const ready = useStore((state) => state.options !== null)
  // Something lettered and not kept yet: leaving the page asks first.
  const onPage = useStore((state) => state.source === 'page')
  const own = useStore((state) => state.slots[state.source])
  const pageLeft = useStore((state) => state.source === 'page' && pageChanged(state))
  useUnkept(t('Letter has unsaved text'), onPage ? (pageLeft && own ? `${own.session}:${own.version}` : '') : own && !own.empty && own.version > 0 ? `${own.session}:${own.version}` : '')

  // Start: the editor's options, and NyxDiffusion listening to what the editor says.
  useEffect(() => {
    if (!useStore.getState().options) void useStore.getState().start(false)
    else void useStore.getState().readFonts() // one may have been installed meanwhile
    return onEditorMessage((message) => {
      const { closeFix, keepFix } = useWorks.getState()
      if (message.type === 'SDCL_CLOSE') closeFix()
      else if (message.type === 'SDCL_TO_GALLERY') void keepFix(message.session)
    })
  }, [])

  // The editor opens what the tray sent, once its options are there.
  useEffect(() => {
    if (!ready || !fixing || !clean) return
    const editor = useStore.getState()
    if (held && held.picture === fixing && held.clean === clean && editor.slots.own) return
    if (held) {
      editor.commit()
      keepHeld()
    }
    const kept = readKept(fixing)
    if (!held || held.picture !== fixing) {
      // Another picture: what was written for the last one is not for this one. What was kept
      // for this one earlier comes back. A picture sent from the tray is lettered as itself, not
      // as a page, unless a page was asked for (below, or by a press of "Comic page" before the
      // first picture was there); a page has words of its own.
      if (editor.source === 'page' && !editor.pending && !first) editor.setSource('own')
      first = false
      editor.forgetOwn() // the steps taken on the last picture are not of this one
      setWords('own', { text: kept?.text ?? '', caption: kept?.caption ?? '', sfx: kept?.sfx ?? '' })
    }
    held = { picture: fixing, clean, ready: false, shelved: null }
    const mine = held
    void fetch(works.imageUrl(clean, 'full'))
      .then((response) => {
        if (!response.ok) throw new Error(t('Could not read the picture from the library.'))
        return response.blob()
      })
      .then((blob) => {
        // The tray may have sent another picture meanwhile.
        return held === mine && useStore.getState().loadFile(blob, t('seed {0}', String(picture?.params.seed ?? '')), fixing)
      })
      .then(async (opened) => {
        if (held !== mine) return
        if (!opened) {
          // Letter holds no picture now, and has said why. Coming back to it tries again.
          held = null
          return
        }
        // What was placed and drawn goes back onto the picture: larger or smaller, it is where it stood.
        // On a picture of another shape there is no telling where that is.
        const slot = useStore.getState().slots.own
        const placed = kept && (kept.regions.length > 0 || Object.keys(kept.pins).length > 0)
        const [fx, fy] = kept && slot ? [slot.width / kept.width, slot.height / kept.height] : [1, 1]
        const same = Math.abs(fx / fy - 1) < 0.02
        if (kept && placed && slot && !same) {
          mine.shelved = kept
          useWorks.setState({
            notice: t('What was lettered on this picture at {0} × {1} px is not put on it: the picture has another shape now. It is kept until something else is lettered here.', kept.width, kept.height),
            noticeUndo: null,
          })
        }
        if (kept && placed && slot && same) {
          const places = fx === 1 && fy === 1 ? kept : scaledTo(kept, fx, fy)
          useStore.setState((state) => ({
            slots: state.slots.own ? { ...state.slots, own: { ...state.slots.own, pins: places.pins, regions: places.regions, flags: kept.flags ?? {} } } : state.slots,
          }))
          await useStore.getState().render({ record: false })
        }
        if (held === mine) mine.ready = true
      })
      .catch((error: Error) => {
        if (held !== mine) return
        held = null
        useStore.getState().dropOwn()
        useStore.setState({ busy: false, error: error.message })
      })
    // Only a change of the picture sent opens anew, not every change of the tray.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, fixing, clean])

  // A page asked for from the tray: the dialog's pictures, or a kept page opened
  // again. It runs after the picture above, which puts the editor on that picture first; the
  // page then replaces what Letter's page held, as one step that Undo takes back.
  const pending = useStore((state) => state.pending)
  useEffect(() => {
    if (!ready || !pending) return
    const editor = useStore.getState()
    editor.requestPage(null)
    if (pending.kind === 'start') void editor.startPage(pending.pictures, pending.layoutId)
    else {
      // On the page first: Undo then gives back the page Letter held, not the picture.
      if (editor.source !== 'page') editor.setSource('page')
      void editor.openSaved(pending.project, pending.number, true).then(() => {
        // A saved page that is gone: the server's sentence goes to the message band.
        const { error } = useStore.getState()
        if (error) useWorks.setState({ error })
      })
    }
  }, [ready, pending, fixing, clean])

  // What is written and placed is kept for the picture, a moment after the last change.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let waiting = false
    const keep = () => {
      waiting = false
      keepHeld()
    }
    const stop = useStore.subscribe((state) => {
      if (!held || !held.ready || !state.slots.own || state.source !== 'own') return
      clearTimeout(timer)
      waiting = true
      timer = setTimeout(keep, 500)
    })
    return () => {
      useStore.getState().commit() // what was being typed is not lost by leaving
      clearTimeout(timer)
      stop()
      if (waiting) keep() // leaving the station a moment after a change: it is kept all the same
    }
  }, [])

  // Keys, as in the editor itself; Esc goes back to Pick.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      // Undo and redo, by the key's place so that any keyboard layout works; a text field keeps its own.
      const mod = event.ctrlKey || event.metaKey
      // An open list or dialog has the keys to itself.
      const inside = event.target instanceof Element ? event.target : null
      const busyElsewhere = !!inside?.closest('[role="listbox"], [role="dialog"], [role="menu"]')
      // What the picked object does with the keys. Enter and the arrows belong to a button or a
      // slider that has the focus; they are the object's only while nothing of the panel has it.
      if (!event.defaultPrevented && !isTextEntry(event.target) && !busyElsewhere && !event.altKey) {
        const state = useStore.getState()
        const chosen = chosenKey(state)
        const slot = state.slots[state.source]
        const locked = !!chosen && !!slot?.flags[chosen]?.locked
        const free = event.target === document.body || !!inside?.closest('[data-letter-canvas]')
        if (chosen && slot) {
          if (!mod && (event.key === 'Delete' || event.key === 'Backspace')) {
            event.preventDefault()
            if (!locked) state.remove(chosen)
            return
          }
          if (mod && event.code === 'KeyD') {
            event.preventDefault()
            if (!event.repeat) state.duplicate(chosen)
            return
          }
          if (free && !mod && event.key === 'Enter') {
            event.preventDefault()
            state.edit(chosen)
            return
          }
          const step = event.shiftKey ? 10 : 1
          const by: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
          const area = areaOf(chosen)
          if (free && !mod && area && !locked && event.key in by) {
            event.preventDefault()
            state.moveRegion(area, ...by[event.key])
            return
          }
        }
      }
      if (mod && !isTextEntry(event.target)) {
        if (event.code === 'KeyZ' && !event.shiftKey) {
          event.preventDefault()
          useStore.getState().undo()
          return
        }
        if ((event.code === 'KeyZ' && event.shiftKey) || event.code === 'KeyY') {
          event.preventDefault()
          useStore.getState().redo()
          return
        }
      }
      // One-letter keys for the tools and the view: only where no text is being typed.
      if (!mod && !event.altKey && !isTextEntry(event.target)) {
        const state = useStore.getState()
        const hasImage = state.slots[state.source] !== null
        if (event.code in TOOL_KEYS) {
          if (!hasImage) return
          if (PAGE_TOOLS.includes(TOOL_KEYS[event.code]) && state.source !== 'page') return
          event.preventDefault()
          state.setTool(TOOL_KEYS[event.code])
          return
        }
        if (event.code === 'KeyN') {
          if (!state.region) return
          event.preventDefault()
          state.pickRegion(null)
          return
        }
        if (event.code === 'KeyF') {
          event.preventDefault()
          state.setShowFrames(!state.showFrames)
          return
        }
        if (event.code === 'KeyC') {
          if (!hasImage) return
          event.preventDefault()
          // Held down, the key repeats: the first press is enough.
          if (!event.repeat) state.setShowOriginal(true)
          return
        }
      }
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (isTextEntry(event.target)) {
        event.preventDefault()
        event.target.blur()
        return
      }
      if (busyElsewhere) return
      // Step by step: the tool goes back to the arrow, then nothing is picked, then the station is left.
      const state = useStore.getState()
      if (state.tool !== 'off') {
        state.setTool('off')
        return
      }
      if (chosenKey(state)) {
        state.choose(null)
        return
      }
      tellHost({ type: 'SDCL_CLOSE' })
    }
    const keyUp = (event: KeyboardEvent) => {
      if (event.code === 'KeyC') useStore.getState().setShowOriginal(false)
    }
    // A key or a button let go outside this page is never heard of: stop comparing when the page loses the keyboard.
    const away = () => useStore.getState().setShowOriginal(false)
    window.addEventListener('keydown', key)
    window.addEventListener('keyup', keyUp)
    window.addEventListener('blur', away)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('keyup', keyUp)
      window.removeEventListener('blur', away)
      useStore.getState().setShowOriginal(false)
    }
  }, [])

  // The editor would open a dropped file in place of the picture from the tray. Here dropped
  // pictures are read first, as anywhere else in NyxDiffusion.
  const takeIn = (event: DragEvent) => {
    if (!Array.from(event.dataTransfer.types).includes('Files') || event.dataTransfer.types.includes(PICTURE_DRAG)) return
    // Onto a panel of the comic page: that panel's picture.
    if (event.target instanceof Element && event.target.closest('[data-comic-panel]')) return
    event.preventDefault()
    event.stopPropagation()
    const files = Array.from(event.dataTransfer.files).filter((entry) => entry.type.startsWith('image/'))
    if (files.length) void useWorks.getState().readFiles(files)
  }

  // The size of what is lettered: the newest version with no lettering on it.
  const size = useVersionSize(picture, picture?.clean)
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-cl-bg text-cl-text" onDropCapture={takeIn}>
      <TopBar seed={String(picture?.params.seed ?? '')} size={size} />
      <div className="flex min-h-0 flex-1">
        <SidePanel />
        <ToolRail />
        <div className="flex min-w-0 flex-1 flex-col">
          <Canvas />
          <StatusLine />
        </div>
      </div>
      {onPage && <ComicStrip />}
    </div>
  )
}
