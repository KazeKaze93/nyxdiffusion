import { useEffect, useRef } from 'react'
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react'

import { api as works } from '@/api'
import { escapeTaken } from '@/lib/closing'
import { TooltipProvider } from '@/components/ui/controls'
import { keysTaken } from '@/lib/keysTaken'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { keyOf } from '@/lib/keyOf'
import { cn } from '@/lib/utils'
import { useStore as useWorks } from '@/store'

import { api } from './api'
import { onEditorMessage, tellHost } from './bridge'
import { Canvas } from './components/Canvas'
import { SidePanel } from './components/SidePanel'
import { TopBar } from './components/TopBar'
import { declareFonts } from './fonts'
import { useStore } from './store'
import { t } from '@/lib/i18n'

const TONES = {
  info: { icon: Info, className: 'text-muted-foreground' },
  success: { icon: CircleCheck, className: 'text-chosen' },
  warning: { icon: TriangleAlert, className: 'text-warning' },
  error: { icon: CircleAlert, className: 'text-destructive' },
}

function StatusBar() {
  const status = useStore((state) => state.status)
  const tone = TONES[status.tone]
  const Icon = tone.icon
  return (
    <footer className="flex h-8 shrink-0 items-center gap-2 border-t bg-card px-3 text-xs">
      <Icon className={cn('size-3.5 shrink-0', tone.className)} />
      <span className={cn('truncate', status.tone === 'info' ? 'text-muted-foreground' : tone.className)}>{status.text}</span>
    </footer>
  )
}

/** The text tool of the Fix station: the editor of sd-text-fix, with NyxDiffusion as its host.
 * The picture comes from the tray; what is kept goes back to the tray in its place.
 *
 * The editor listens to the keys of the whole window. That is safe here because a tool is on
 * the page only while it is the one in use. */
export function TextStation() {
  const fixing = useWorks((state) => state.fixing)
  const picture = useWorks((state) => state.tray.find((entry) => entry.id === state.fixing))
  // The newest version of the picture: what was finished or fixed last, or the draft.
  const shown = picture ? picture.final || picture.id : null
  const version = useRef('')
  // Known as of the last look at it: on leaving, the version that was open, not that of the next picture.
  useEffect(() => {
    if (shown) version.current = shown
  }, [shown])
  const ready = useStore((state) => state.options !== null)
  const items = useStore((state) => state.items)
  const look = useStore((state) => state.look)
  const model = useStore((state) => state.model)
  const reach = useStore((state) => state.reach)
  const showFound = useStore((state) => state.showFound)
  const search = useStore((state) => state.search)
  const readOld = useStore((state) => state.readOld)

  // Start: the tool's options, and NyxDiffusion listening to what the editor says.
  useEffect(() => {
    const { init, setStatus } = useStore.getState()
    api
      .options()
      .then((options) => {
        declareFonts(options.fonts)
        init(options)
      })
      .catch((error: Error) => setStatus(t('The text tool\'s server does not answer: {0}', error.message), 'error'))
    return onEditorMessage((message) => {
      const { closeFix, keepFix } = useWorks.getState()
      if (message.type === 'TF_CLOSE') closeFix()
      else if (message.type === 'TF_TO_GALLERY') void keepFix(message.session)
    })
  }, [])

  // The editor opens what the tray sent, once its options are there.
  useEffect(() => {
    if (!ready || !fixing || !shown) return
    void useStore.getState().comeBack(fixing, shown, works.imageUrl(shown, 'full'), t('seed {0}', String(picture?.params.seed ?? '')))
    return () => useStore.getState().leaveOn(fixing, version.current)
    // Only a change of the picture sent opens anew, not every change of the tray.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, fixing])

  // The preview follows every change of the texts and the look, a moment after the last one.
  const textKey = items.map((item) => `${item.key}:${item.erase ? 1 : 0}:${JSON.stringify(item.recipe)}:${item.text}`).join('\n')
  const lookKey = JSON.stringify(look)
  // Lines written or erased, or a result blended, and not kept yet: leaving the page asks first.
  const blendedVersion = useStore((state) => state.resultVersion)
  const written = items.some((item) => item.text.trim() || item.erase)
  // A result used as the image is held by the engine alone, with no line on it yet.
  const gone = useStore((state) => state.session?.history ?? 0)
  const session = useStore((state) => state.session?.session ?? '')
  useUnkept(t('Text has unsaved lines'), written || blendedVersion !== null || gone ? `${session}|${textKey}|${String(blendedVersion)}|${gone}` : '', { named: true })
  // In the top bar of the page: what the tool's own row had before, and every tool has. The
  // tool has one step back, to the image before the last "Use as the image", and no redo.
  const opened = useStore((state) => !!state.session && (state.resultVersion !== null || state.session.history > 0))
  const steps = useStore((state) => state.session?.history ?? 0)
  useToolBar({
    seed: String(picture?.params.seed ?? ''),
    size: useVersionSize(picture, picture?.final),
    undo: () => void useStore.getState().undo(),
    canUndo: steps > 0,
    undoHint: t('Go back to the image before the last “Use as the image”'),
    keep: () => void useStore.getState().toGallery(),
    canKeep: opened,
    keepHint: opened ? t('Keep the result: it takes the place of this picture in the tray') : t('Nothing to keep yet: pick a line and write its new text.'),
    close: () => tellHost({ type: 'TF_CLOSE' }),
  })
  useEffect(() => {
    const timer = window.setTimeout(() => void useStore.getState().preview(), 160)
    return () => window.clearTimeout(timer)
  }, [textKey, lookKey])

  // The tool's settings are kept between sessions.
  const unsaved = useRef<(() => void) | null>(null)
  const settingsKey = JSON.stringify({ look, model, reach, showFound, search, readOld })
  useEffect(() => {
    if (!ready) return
    const save = () => {
      unsaved.current = null
      void api.saveSettings({ look, model, reach, showFound, search, readOld }).catch(() => undefined)
    }
    unsaved.current = save
    const timer = window.setTimeout(save, 800)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsKey, ready])
  // Left before that, or the page closed: kept at once.
  useEffect(() => {
    const leave = () => unsaved.current?.()
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [])

  // Keys: Esc goes back, Ctrl+Enter blends, O shows the original and the result in turn.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (keysTaken(event)) return
      const state = useStore.getState()
      const target = event.target as HTMLElement | null
      const typing = !!target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)
      if (event.key === 'Escape' && !escapeTaken(event) && !typing && !document.querySelector('[data-radix-popper-content-wrapper]')) {
        if (state.mode === 'brush' || state.mode === 'path' || state.mode === 'warp') state.setMode('new')
        else tellHost({ type: 'TF_CLOSE' })
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        void state.blend()
      } else if (!typing && !event.ctrlKey && !event.metaKey && !event.altKey && keyOf(event) === 'o' && state.resultVersion !== null) {
        state.setView(state.view === 'image' ? 'result' : 'image')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // With no picture the editor's own empty view offers to open a file; here that leads back.
  const back = () => useWorks.getState().closeFix()

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <TopBar />
        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            <Canvas onOpenFile={back} />
            <StatusBar />
          </div>
          <SidePanel />
        </div>
      </div>
    </TooltipProvider>
  )
}
