import { useEffect, useRef, useState } from 'react'
import { Dialog } from 'radix-ui'
import { create } from 'zustand'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { fail, useStore } from '@/store'
import type { Rereading } from '@/types'

/* The data of imported pictures read anew: a look first, which says how many would change and which
 * could not be read, and only then the change, with Undo. */

/** Counts the readings that changed something: the library is shown anew. */
export const useReadAnew = create<{ changed: number }>(() => ({ changed: 0 }))

async function shownAnew() {
  useReadAnew.setState((state) => ({ changed: state.changed + 1 }))
  const { sheets, tray } = await api.library()
  useStore.setState({ sheets, tray, versions: {} })
}

const back = (run: string) =>
  api.rereadBack(run).then(({ back: many }) => {
    useStore.setState({ error: '', notice: t('{0} {0|picture has its|pictures have their} former data again.', many), noticeUndo: null })
    return shownAnew()
  })

const VALUE_WORDS: Record<string, string> = {
  prompt: t('Prompt'), negative: t('Negative prompt'), model: t('Checkpoint'), sampler: t('Sampler'), scheduler: t('Schedule type'),
  steps: t('Steps'), cfg: 'CFG', seed: t('Seed'), width: t('Size'), vae: 'VAE', clipSkip: t('Clip skip'),
}
const WHY: [string, string][] = [
  ['bare', t('no data in the copy of the library, and where the file came from is not known')],
  ['gone', t('no data in the copy of the library, and the file is no longer where it was')],
  ['other', t('another picture lies under the name of the file now')],
  ['silent', t('the file itself says nothing of how it was made')],
  ['lost', t('the copy in the library cannot be read')],
]

function Line({ words, count }: { words: string; count: number }) {
  return (
    <li className="flex justify-between gap-3">
      <span className="min-w-0 [overflow-wrap:anywhere]">{words}</span>
      <span className="shrink-0 tabular-nums">{count.toLocaleString()}</span>
    </li>
  )
}

/** `ids`: the pictures chosen; none given: all that were imported. */
export function ReadAnew({ ids, onClose }: { ids?: string[]; onClose: () => void }) {
  const [told, setTold] = useState<Rereading | null>(null)
  const [error, setError] = useState('')
  const [asking, setAsking] = useState(false)
  const keep = useRef<HTMLButtonElement>(null)
  const chosen = useRef(ids)
  const begun = useRef(false)
  const look = () => {
    setError('')
    setTold(null)
    api.reread(chosen.current).then(setTold, async (failed: Error) => {
      // One is going on already, begun before the page was loaded anew: this shows it.
      const now = await api.rereading().catch(() => null)
      if (now && (now.state === 'looking' || now.state === 'writing')) setTold(now)
      else setError(failed.message)
    })
  }
  useEffect(() => {
    if (begun.current) return
    begun.current = true
    look()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const state = told?.state ?? ''
  const working = state === 'looking' || state === 'writing'
  useEffect(() => {
    if (!working) return
    let live = true
    const timer = window.setInterval(() => void api.rereading().then((now) => live && setTold(now), () => undefined), 300)
    return () => {
      live = false
      window.clearInterval(timer)
    }
  }, [working])
  const wrote = useRef(false)
  useEffect(() => {
    if (state === 'writing') wrote.current = true
    if (!wrote.current || !told || !['done', 'stopped', 'failed'].includes(state)) return
    wrote.current = false
    const { run, changed, total } = told
    const notice = state === 'done' ? t('The metadata of {0} {0|picture|pictures} was reread.', changed) : t('Stopped: the metadata of {0} of {1} pictures was reread, the rest stay as they were.', changed, total)
    useStore.setState({ error: state === 'failed' ? told.error : '', notice: changed ? notice : '', noticeUndo: changed ? { notice, run: () => void back(run).catch(fail) } : null })
    if (changed) void shownAnew().catch(fail)
    onClose()
  }, [state, told, onClose])

  const ready = state === 'ready'
  const unread = Object.values(told?.unread ?? {}).reduce((sum, one) => sum + one, 0)
  const close = () => {
    if (state === 'writing') return
    if (state === 'looking') void api.rereadStop().catch(() => undefined)
    onClose()
  }
  const write = async () => {
    if (!told || asking) return
    setAsking(true)
    try {
      wrote.current = true
      setTold(await api.rereadWrite(told.run))
    } catch (failed) {
      wrote.current = false
      setError((failed as Error).message)
    } finally {
      setAsking(false)
    }
  }
  const values = Object.entries(told?.values ?? {}).filter(([key]) => key !== 'height' || !told?.values.width).map(([key, count]) => [VALUE_WORDS[key] ?? (key === 'height' ? t('Size') : key), count] as const)
  useEffect(() => {
    if (ready) keep.current?.focus()
  }, [ready])
  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
        <Dialog.Content aria-describedby={undefined} data-keeps-panels
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[520px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-lg border bg-card p-4 text-sm shadow-lg outline-none">
          <Dialog.Title className="text-md font-bold">{ids ? t('Reread the metadata of the selected pictures') : t('Reread the metadata of all imported pictures')}</Dialog.Title>
          {error || state === 'failed' ? (
            <p role="alert" className="text-destructive">{error || told?.error}</p>
          ) : !ready ? (
            <div className="flex flex-col gap-2">
              <p role="status" className="tabular-nums text-muted-foreground">
                {state === 'writing' ? t('Changed {0} of {1}', told!.done, told!.total) : told?.total ? t('Looked through {0} of {1}', told.done, told.total) : t('Looking…')}
              </p>
              <div role="progressbar" aria-label={t('Rereading the metadata')} aria-valuemin={0} aria-valuemax={told?.total || 1} aria-valuenow={told?.done ?? 0} className="h-1.5 overflow-hidden rounded bg-muted">
                <div className="h-full bg-chosen" style={{ width: `${told?.total ? (100 * told.done) / told.total : 0}%` }} />
              </div>
            </div>
          ) : (
            <>
              {told!.change > 0 ? (
                <section aria-label={t('What changes')} className="flex flex-col gap-1">
                  <p className="font-semibold">{t('{0} {0|picture changes|pictures change}', told!.change)}</p>
                  <ul className="flex flex-col gap-0.5 rounded-md bg-secondary px-2 py-1.5 text-xs">
                    {values.map(([words, count]) => <Line key={words} words={words} count={count} />)}
                  </ul>
                  <p className="text-xs text-muted-foreground">{t('Only these values change. Picks, rejections and later versions stay, and the former values are kept.')}</p>
                </section>
              ) : <p>{told!.total ? t('Nothing better was found: every picture stays as it is.') : t('There are no imported pictures.')}</p>}
              {told!.same > 0 && told!.change > 0 && <p>{t('{0} {0|picture is|pictures are} right already.', told!.same)}</p>}
              {unread > 0 && (
                <section aria-label={t('What could not be read')} className="flex flex-col gap-1">
                  <p className="font-semibold">{t('{0} {0|picture|pictures} could not be read and {0|stays as it is|stay as they are}', unread)}</p>
                  <ul className="flex flex-col gap-0.5 rounded-md bg-secondary px-2 py-1.5 text-xs">
                    {WHY.filter(([key]) => told!.unread[key]).map(([key, words]) => <Line key={key} words={words} count={told!.unread[key]} />)}
                  </ul>
                  {told!.names.length > 0 && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{t('For example: {0}', told!.names.join(', '))}</p>}
                  <p className="text-xs text-muted-foreground">{t('Add the original file again to have its data: it comes in as a new picture.')}</p>
                </section>
              )}
              {!ids && told!.former > 0 && (
                <div className="flex items-center justify-between gap-3 border-t pt-3 text-xs">
                  <span>{t('{0} {0|picture was|pictures were} reread before.', told!.former)}</span>
                  <Button variant="outline" size="sm" disabled={asking} onClick={() => { setAsking(true); void back('').catch(fail).finally(onClose) }}>{t('Bring back the former data')}</Button>
                </div>
              )}
            </>
          )}
          <div className="flex justify-end gap-2">
            {state === 'writing'
              ? <Button variant="outline" onClick={() => void api.rereadStop().then(setTold, () => undefined)}>{t('Stop')}</Button>
              : <Button ref={keep} variant="outline" onClick={close}>{ready && !told!.change ? t('Close') : t('Cancel')}</Button>}
            {(error || state === 'failed' || state === 'stopped') && <Button onClick={look}>{t('Try again')}</Button>}
            {ready && told!.change > 0 && !error && <Button busy={asking} onClick={() => void write()}>{t('Change {0}', told!.change)}</Button>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
