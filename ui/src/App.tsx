import { useEffect, useState } from 'react'

import { QueueBar, RequestPanel, Sheets } from './components/Sheet'
import { StationRail, TopBar, Tray } from './components/Shell'
import { Viewer } from './components/Viewer'
import { CompareStation } from './stations/compare/CompareStation'
import { ComposeStation } from './stations/compose/ComposeStation'
import { FixStation } from './stations/fix/FixStation'
import { LetterStation } from './stations/letter/LetterStation'
import { RecipesView } from './stations/recipes/RecipesView'
import { StatsView } from './stations/recipes/StatsView'
import { RepaintStation } from './stations/repaint/RepaintStation'
import { TextStation } from './stations/text/TextStation'
import { useStore } from './store'

export default function App() {
  const error = useStore((state) => state.error)
  const notice = useStore((state) => state.notice)
  const ready = useStore((state) => state.options !== null)
  const station = useStore((state) => state.station)
  const fixTool = useStore((state) => state.fixTool)
  const [over, setOver] = useState(false)

  useEffect(() => {
    void useStore.getState().start()
  }, [])

  // A picture dropped anywhere on the page is taken in.
  useEffect(() => {
    const files = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')
    const onOver = (event: DragEvent) => {
      if (!files(event)) return
      event.preventDefault()
      setOver(true)
    }
    const onLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) setOver(false)
    }
    const onDrop = (event: DragEvent) => {
      if (!files(event)) return
      event.preventDefault()
      setOver(false)
      const dropped = Array.from(event.dataTransfer?.files ?? [])
      // A recipe file is taken in as a recipe; a picture as a picture.
      const recipe = dropped.find((entry) => entry.name.toLowerCase().endsWith('.json'))
      const file = dropped.find((entry) => entry.type.startsWith('image/'))
      if (recipe) void useStore.getState().importRecipe(recipe)
      else if (file) void useStore.getState().takeIn(file)
    }
    window.addEventListener('dragover', onOver)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  return (
    <div className="relative flex h-full flex-col">
      <TopBar />
      <StationRail />
      {error ? (
        <p role="alert" className="shrink-0 border-b bg-destructive/15 px-4 py-1.5 text-xs text-destructive">
          {error}
        </p>
      ) : (
        notice && (
          <p role="status" className="shrink-0 border-b px-4 py-1.5 text-xs text-muted-foreground">
            {notice}
          </p>
        )
      )}
      <div className="flex min-h-0 flex-1">
        {ready ? (
          station === 'fix' ? (
            fixTool === 'text' ? <TextStation /> : fixTool === 'repaint' ? <RepaintStation /> : <FixStation />
          ) : station === 'letter' ? (
            <LetterStation />
          ) : station === 'compose' ? (
            <ComposeStation />
          ) : station === 'compare' ? (
            <CompareStation />
          ) : station === 'recipes' ? (
            <RecipesView />
          ) : station === 'stats' ? (
            <StatsView />
          ) : (
            <>
              <RequestPanel />
              <main className="flex min-w-0 flex-1 flex-col">
                <QueueBar />
                <Sheets />
              </main>
            </>
          )
        ) : (
          !error && <p className="m-auto text-sm text-muted-foreground">Opening NyxxWorks…</p>
        )}
      </div>
      <Tray />
      <Viewer />
      {over && (
        <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center border-2 border-dashed border-primary bg-background/80 text-sm">
          Drop a picture or a recipe file to take it in
        </div>
      )}
    </div>
  )
}
