import { useEffect } from 'react'

import { QueueBar, RequestPanel, Sheets } from './components/Sheet'
import { StationRail, TopBar, Tray } from './components/Shell'
import { useStore } from './store'

export default function App() {
  const error = useStore((state) => state.error)
  const ready = useStore((state) => state.options !== null)

  useEffect(() => {
    void useStore.getState().start()
  }, [])

  return (
    <div className="flex h-full flex-col">
      <TopBar />
      <StationRail />
      {error && (
        <p role="alert" className="shrink-0 border-b bg-destructive/15 px-4 py-1.5 text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex min-h-0 flex-1">
        {ready ? (
          <>
            <RequestPanel />
            <main className="flex min-w-0 flex-1 flex-col">
              <QueueBar />
              <Sheets />
            </main>
          </>
        ) : (
          !error && <p className="m-auto text-sm text-muted-foreground">Opening NyxxWorks…</p>
        )}
      </div>
      <Tray />
    </div>
  )
}
