import { useEffect, useRef } from 'react'

import { api as works } from '@/api'
import { escapeTaken } from '@/lib/closing'
import { TooltipProvider } from '@/components/ui/controls'
import { currentBase } from '@/lib/theme'
import { keysTaken } from '@/lib/keysTaken'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { useStore as useWorks } from '@/store'

import { onEditorMessage } from './bridge'
import { Canvas } from './components/Canvas'
import { TOOLS, ToolRail, VariantStrip } from './components/Bars'
import { SidePanel } from './components/SidePanel'
import { sampledAs, useAnatomyCheckpoint } from './checkpoint'
import { close, comeBack, leaveOn, madeWith, redoMarks, removeSelected, setTool, start, toGallery, undoMarks, useStore } from './store'
import { t } from '@/lib/i18n'

function typing(target: EventTarget | null) {
  const element = target as HTMLElement | null
  return !!element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.isContentEditable)
}

function StatusLine() {
  const error = useStore((s) => s.error)
  const status = useStore((s) => s.status)
  if (!error && !status) return null
  return (
    <div className={error ? 'border-t bg-destructive/15 px-3 py-1.5 text-xs text-destructive' : 'border-t px-3 py-1.5 text-xs text-muted-foreground'}>
      {error || status}
    </div>
  )
}

function Empty() {
  const session = useStore((s) => s.session)
  const busy = useStore((s) => s.busy)
  if (session) return null
  return (
    <div className="absolute inset-0 flex items-center justify-center">
      <p className="text-sm text-muted-foreground">{busy ? t('Opening the picture…') : t('Pick a picture and send it here from the tray.')}</p>
    </div>
  )
}

/** The Fix station: the editor of sd-anatomy-fix, with NyxDiffusion as its host. The picture comes
 * from the tray; what is kept goes back to the tray in its place.
 *
 * The editor listens to the keys of the whole window. That is safe here because a station is
 * on the page only while it is the one in use. */
export function FixStation() {
  const fixing = useWorks((state) => state.fixing)
  const picture = useWorks((state) => state.tray.find((entry) => entry.id === state.fixing))
  // The newest version of the picture: what was finished or fixed last, or the draft.
  const shown = picture ? picture.final || picture.id : null
  const version = useRef('')
  // Known as of the last look at it: on leaving, the version that was open, not that of the next picture.
  useEffect(() => {
    if (shown) version.current = shown
  }, [shown])
  // Marks made or a result drawn, and not kept yet: leaving the page asks first.
  const marked = useStore((s) => s.past.length)
  const drawn = useStore((s) => s.resultVersion)
  // A picture gone on from a variant is held by the engine alone, with no mark on it yet.
  const gone = useStore((s) => s.session?.history ?? 0)
  const session = useStore((s) => s.session?.session ?? '')
  useUnkept(t('Anatomy has unsaved marks'), marked || drawn || gone ? `${session}:${marked}:${drawn}:${gone}` : '', { named: true })
  // In the top bar of the page: what the tool's own row had before, and every tool has.
  const undone = useStore((s) => s.future.length)
  // Something to keep: a variant chosen, or a picture gone on from one.
  const changed = useStore((s) => !!s.session && (s.seed !== null || s.session.history > 0))
  useToolBar({
    seed: String(picture?.params.seed ?? ''),
    size: useVersionSize(picture, picture?.final),
    undo: undoMarks,
    redo: redoMarks,
    canUndo: marked > 0,
    canRedo: undone > 0,
    undoHint: t('Undo (Ctrl+Z)'),
    redoHint: t('Redo (Ctrl+Y)'),
    keep: () => void toGallery(),
    canKeep: changed,
    keepHint: changed ? t('Keep the selected variant as the current version in the tray.') : t('Nothing to keep yet: mark a spot, make variants and choose one.'),
    close,
  })

  useEffect(() => {
    void start(true)
    return onEditorMessage((message) => {
      const { closeFix, keepFix } = useWorks.getState()
      if (message.type === 'AF_CLOSE') closeFix()
      else if (message.type === 'AF_TO_GALLERY') void keepFix(message.session, message.checkpoint)
    })
  }, [])

  // The pass is drawn with the picture's checkpoint as it was sampled there, or with the one chosen for the repair as that is.
  const chosen = useAnatomyCheckpoint(picture)
  const ready = useWorks((state) => !!state.options)
  useEffect(() => {
    if (fixing && picture && ready) madeWith(fixing, chosen, sampledAs(useWorks.getState().options, chosen, picture))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixing, chosen, ready])

  // The editor opens what the tray sent. It keeps its own picture while one is kept from it,
  // so going on fixing does not start over.
  useEffect(() => {
    if (!fixing || !shown) return
    void comeBack(fixing, shown, {
      type: 'AF_INIT',
      theme: currentBase(),
      tab: 'txt2img',
      image: { url: works.imageUrl(shown, 'full'), name: t('seed {0}', String(picture?.params.seed ?? '')) },
    })
    return () => leaveOn(fixing, version.current)
    // Only a change of the picture sent opens anew, not every change of the tray.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixing])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (keysTaken(event)) return
      if (event.key === 'Escape') {
        if (escapeTaken(event)) return
        if (typing(event.target)) {
          ;(event.target as HTMLElement).blur()
          return
        }
        close()
        return
      }
      if (typing(event.target)) return
      const ctrl = event.ctrlKey || event.metaKey
      if (ctrl && event.code === 'KeyZ') {
        event.preventDefault()
        if (event.shiftKey) redoMarks()
        else undoMarks()
        return
      }
      if (ctrl && event.code === 'KeyY') {
        event.preventDefault()
        redoMarks()
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        removeSelected()
        return
      }
      if (ctrl || event.altKey) return
      // event.code: the same keys whatever the keyboard layout.
      const tool = TOOLS.find((item) => item.key === event.code)
      if (tool) setTool(tool.id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
        <div className="flex min-h-0 flex-1">
          <ToolRail />
          <Canvas empty={<Empty />} strip={<><VariantStrip /><StatusLine /></>} />
          <SidePanel />
        </div>
      </div>
    </TooltipProvider>
  )
}
