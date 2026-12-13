import { useEffect, useState } from 'react'

import { api, type TagRefresh } from '@/api'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/controls'
import { Labeled } from '@/components/Sheet'
import { DISABLED, counted } from '@/components/Shell'
import { forgetTagList } from '@/components/WordsField'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/* The tags offered while typing (ROADMAP 3a): where they come from, and Danbooru's most used
 * tags with their aliases fetched again into the data folder's tags folder. */

const SIZES = ['100000', '50000', '20000']

export function TagsSection() {
  const [listed, setListed] = useState<{ sources: string[]; folder: string; count: number } | null>(null)
  const [state, setState] = useState<TagRefresh | null>(null)
  const [most, setMost] = useState('100000')
  const [problem, setProblem] = useState('')

  const readList = () =>
    api
      .tagList()
      .then((made) => setListed({ sources: made.sources, folder: made.folder, count: made.tags.length }))
      .catch(() => setListed(null))

  useEffect(() => {
    void readList()
    void api.tagRefresh().then(setState).catch(() => undefined)
  }, [])

  // While a refresh runs, its state once a second; at its end the list is read again.
  const running = state?.state === 'running'
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => {
      void api.tagRefresh().then((now) => {
        setState(now)
        if (now.state !== 'running') {
          forgetTagList()
          void readList()
        }
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [running])

  const start = async () => {
    setProblem('')
    try {
      setState(await api.startTagRefresh(Number(most)))
    } catch (error) {
      setProblem((error as Error).message)
    }
  }

  const updated = state?.updated ? new Date(state.updated * 1000).toLocaleString() : ''
  const phase =
    state?.phase === 'tags'
      ? t('Tags: page {0} of {1}, {2} so far', state.pages, state.of, counted(state.tags))
      : state?.phase === 'aliases'
        ? t('Aliases: page {0}, {1} kept', state.pages, counted(state.aliases))
        : t('Writing the list…')

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('Where the tags come from')}</h3>
        <p className="text-xs text-muted-foreground">
          {t('The tags offered while you type: the tagger’s own list, and every tagcomplete list (.csv) in the tags folder.')}</p>
        {listed && (
          <>
            <p className="text-xs">
              {listed.sources.length ? listed.sources.join(', ') : t('No list yet.')}
              {listed.count > 0 && <span className="text-muted-foreground"> · {t('{0} tags', counted(listed.count))}</span>}
            </p>
            <p className="break-all text-[11px] text-muted-foreground">{listed.folder}</p>
          </>
        )}
      </section>
      <section className="flex max-w-md flex-col gap-2">
        <h3 className="text-sm font-medium">{t('Danbooru’s tags')}</h3>
        <p className="text-xs text-muted-foreground">
          {t('The most used tags on Danbooru with their aliases, fetched again into danbooru.csv. About one page a second, as Danbooru asks: a few minutes. The old list stays until the new one has fully come.')}</p>
        <Labeled label={t('How many tags')}>
          {(id) => (
            <Select
              id={id}
              className="w-40"
              value={most}
              disabled={running}
              options={SIZES}
              renderOption={(value) => counted(Number(value))}
              onValueChange={setMost}
            />
          )}
        </Labeled>
        <div className="flex items-center gap-3">
          {running ? (
            <Button variant="outline" className="h-8 w-fit" onClick={() => void api.cancelTagRefresh().then(() => api.tagRefresh().then(setState))}>
              {t('Stop')}</Button>
          ) : (
            <Button className={cn('h-8 w-fit', DISABLED)} onClick={() => void start()}>
              {t('Fetch from Danbooru')}</Button>
          )}
          <span role="status" className="text-xs text-muted-foreground">
            {running
              ? phase
              : state?.state === 'done'
                ? t('Done: {0} tags, {1} aliases.', counted(state.tags), counted(state.aliases))
                : state?.state === 'cancelled'
                  ? t('Stopped; the old list stays.')
                  : state?.state === 'failed'
                    ? `${state.error} ${t('The old list stays.')}`
                    : ''}
          </span>
        </div>
        {problem && <p className="text-xs text-destructive">{problem}</p>}
        {updated && <p className="text-[11px] text-muted-foreground">{t('danbooru.csv written {0}', updated)}</p>}
      </section>
    </div>
  )
}
