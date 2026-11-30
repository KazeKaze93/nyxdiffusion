import { useEffect, type DragEvent } from 'react'

import { api as works } from '@/api'
import { useStore as useWorks } from '@/store'

import { onEditorMessage, tellHost } from './bridge'
import { Canvas } from './components/Canvas'
import { SidePanel } from './components/SidePanel'
import { ToolRail } from './components/ToolRail'
import { Button, Icon, IconButton } from './components/controls'
import { useStore } from './store'
import type { Tool } from './types'

/** The keys that pick a tool, by their place on the keyboard: they work in any layout. */
const TOOL_KEYS: Record<string, Tool> = { KeyV: 'off', KeyB: 'bubble', KeyP: 'brush', KeyE: 'eraser' }

// Text entry keeps Escape for itself: the first Esc leaves the field (its onBlur applies the text), the next one goes back.
const TEXT_INPUT_TYPES = new Set(['text', 'number', 'search', ''])
function isTextEntry(target: EventTarget | null): target is HTMLElement {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true
  return target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(target.type)
}

/** Which picture the editor holds, and which version of it: coming back to the station with
 * the same one keeps what was written and placed. */
let held: { picture: string; clean: string } | null = null

function TopBar({ seed }: { seed: string }) {
  const slot = useStore((state) => state.slots[state.source])
  const busy = useStore((state) => state.busy)
  const showOriginal = useStore((state) => state.showOriginal)
  const showFrames = useStore((state) => state.showFrames)
  const canUndo = useStore((state) => state.canUndo)
  const canRedo = useStore((state) => state.canRedo)
  const { setShowOriginal, setShowFrames, undo, redo } = useStore.getState()
  // With nothing lettered the result is the picture as it came: there is nothing to keep.
  const lettered = !!slot && !slot.empty && slot.version > 0
  return (
    <header className="flex shrink-0 items-center gap-2 border-b border-cl-border bg-cl-surface px-3 py-2">
      <span className="text-sm font-medium">Letter</span>
      {seed && <span className="text-xs text-cl-muted">seed {seed}</span>}
      <IconButton label="Undo (Ctrl+Z)" disabled={!canUndo} onClick={undo}>
        <Icon>
          <path d="M5 3L2 6l3 3M2 6h7.5a3.5 3.5 0 010 7H7" />
        </Icon>
      </IconButton>
      <IconButton label="Redo (Ctrl+Shift+Z)" disabled={!canRedo} onClick={redo}>
        <Icon>
          <path d="M11 3l3 3-3 3M14 6H6.5a3.5 3.5 0 000 7H9" />
        </Icon>
      </IconButton>
      <span className="flex-1" />
      <IconButton label="Frames and areas (F)" active={showFrames} onClick={() => setShowFrames(!showFrames)}>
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
        title="Hold to compare (C): shows the picture without the lettering while it is held"
      >
        <Icon>
          <path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
          <circle cx="8" cy="8" r="2" />
        </Icon>
        Hold to compare
      </Button>
      <Button
        variant="primary"
        disabled={!lettered || busy}
        onClick={() => slot && tellHost({ type: 'SDCL_TO_GALLERY', session: slot.session })}
        title={lettered ? 'Put the lettered picture into the tray in place of this one' : 'Write something first: there is nothing to keep yet'}
      >
        Keep
      </Button>
      <Button onClick={() => tellHost({ type: 'SDCL_CLOSE' })} title="Back to Pick (Esc)">
        Close
      </Button>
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
  const text = error ?? (busy ? 'Working…' : status)
  return (
    <footer className="flex h-8 shrink-0 items-center gap-2 border-t border-cl-border bg-cl-surface px-3 text-xs" aria-live="polite">
      {text && <span className={`h-2 w-2 shrink-0 rounded-full ${tone} ${busy && !error ? 'animate-pulse' : ''}`} />}
      {/* A warning can be longer than the line: pointing at it shows it whole. */}
      <span className={`min-w-0 truncate ${error ? 'text-cl-danger' : 'text-cl-muted'}`} title={text || undefined}>
        {text}
      </span>
      {pinned > 0 && (
        <span className="ml-auto shrink-0 whitespace-nowrap text-cl-muted">
          {pinned} placed by hand ·{' '}
          <button
            type="button"
            title="Hand everything placed by hand back to the automatic placement"
            onClick={() => useStore.getState().clearPins()}
            className="text-cl-accent-text hover:underline"
          >
            Place all automatically
          </button>
        </span>
      )}
    </footer>
  )
}

/** The Letter station: the editor of sd-comic-lettering, with NyxxWorks as its host. The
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

  // Start: the editor's options, and NyxxWorks listening to what the editor says.
  useEffect(() => {
    if (!useStore.getState().options) void useStore.getState().start(false)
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
    if (!held || held.picture !== fixing) {
      // Another picture: what was written for the last one is not for this one.
      for (const field of ['text', 'caption', 'sfx'] as const) if (editor[field]) editor.setField(field, '')
    }
    held = { picture: fixing, clean }
    const mine = held
    void fetch(works.imageUrl(clean, 'full'))
      .then((response) => {
        if (!response.ok) throw new Error('Could not read the picture from the library.')
        return response.blob()
      })
      .then((blob) => {
        // The tray may have sent another picture meanwhile.
        if (held === mine) return useStore.getState().loadFile(blob, `seed ${String(picture?.params.seed ?? '')}`)
      })
      .catch((error: Error) => {
        if (held === mine) held = null
        useStore.setState({ busy: false, error: error.message })
      })
    // Only a change of the picture sent opens anew, not every change of the tray.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, fixing, clean])

  // Keys, as in the editor itself; Esc goes back to Pick.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      // Undo and redo, by the key's place so that any keyboard layout works; a text field keeps its own.
      const mod = event.ctrlKey || event.metaKey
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

  // The editor would open a dropped file in place of the picture from the tray. Here a dropped
  // picture is taken into the library, as anywhere else in NyxxWorks.
  const takeIn = (event: DragEvent) => {
    if (!Array.from(event.dataTransfer.types).includes('Files')) return
    event.preventDefault()
    event.stopPropagation()
    const file = Array.from(event.dataTransfer.files).find((entry) => entry.type.startsWith('image/'))
    if (file) void useWorks.getState().takeIn(file)
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-cl-bg text-cl-text" onDropCapture={takeIn}>
      <TopBar seed={String(picture?.params.seed ?? '')} />
      <div className="flex min-h-0 flex-1">
        <ToolRail />
        <div className="flex min-w-0 flex-1 flex-col">
          <Canvas />
          <StatusLine />
        </div>
        <SidePanel />
      </div>
    </div>
  )
}
