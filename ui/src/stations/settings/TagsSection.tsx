import { useEffect, useRef, useState } from 'react'
import { Plus } from 'lucide-react'

import { api, type TagRefresh, type TagSource } from '@/api'
import { Button } from '@/components/ui/button'
import { Select, Switch } from '@/components/ui/controls'
import { Labeled } from '@/components/Sheet'
import { DISABLED, counted } from '@/components/Shell'
import { forgetTagList } from '@/components/WordsField'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'

/* The tags offered while typing (ROADMAP 3a): where they come from, and Danbooru's most used
 * tags with their aliases fetched again into the data folder's tags folder. */

const SIZES = ['100000', '50000', '20000']

export function TagsSection() {
  const [listed, setListed] = useState<{ sources: TagSource[]; folder: string } | null>(null)
  const [state, setState] = useState<TagRefresh | null>(null)
  const [most, setMost] = useState('100000')
  const [problem, setProblem] = useState('')

  const readList = () =>
    api
      .tagSources()
      .then(setListed)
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

  const file = useRef<HTMLInputElement>(null)
  const change = async (what: () => Promise<unknown>) => {
    try {
      await what()
      forgetTagList()
      useStore.setState({ error: '' })
    } catch (error) {
      useStore.setState({ error: (error as Error).message })
    }
    await readList()
  }
  const add = (given: File) =>
    void change(async () => {
      const { name, tags } = await api.addTagSource(given)
      useStore.setState({ notice: t('{0} added: {1} tags', name, counted(tags)) })
    })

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
        {listed && listed.sources.length === 0 && <p className="text-xs">{t('No list yet.')}</p>}
        {listed && listed.sources.length > 0 && (
          <ul aria-label={t('Tag lists')} className="divide-y rounded-md border bg-card">
            {listed.sources.map((source) => (
              <li key={source.path} aria-label={source.name} className="flex items-center gap-3 px-3 py-2">
                <span className="min-w-0 flex-1" title={source.path}>
                  <span className={cn('block truncate text-sm', !source.on && 'text-muted-foreground')}>{source.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[
                      source.tagger ? t('the tagger’s own list') : '',
                      source.tags === null ? t('could not be read') : t('{0} tags', counted(source.tags)),
                      source.changed ? new Date(source.changed * 1000).toLocaleDateString() : '',
                    ].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <Switch aria-label={t('Use {0}', source.name)} checked={source.on} onCheckedChange={(on) => void change(() => api.switchTagSource(source, on))} />
              </li>
            ))}
          </ul>
        )}
        <div className="flex gap-2">
          <input
            ref={file}
            type="file"
            accept=".csv,text/csv"
            aria-label={t('Tag list file')}
            className="hidden"
            onChange={(event) => {
              const given = event.target.files?.[0]
              if (given) add(given)
              event.target.value = ''
            }}
          />
          <Button variant="outline" className="h-8 gap-1.5" onClick={() => file.current?.click()}>
            <Plus className="size-3.5" aria-hidden />
            {t('Add a CSV list')}</Button>
          <Button variant="outline" className="h-8" title={listed?.folder} onClick={() => void change(() => api.openNamedFolder('tags'))}>
            {t('Open the folder')}</Button>
        </div>
      </section>
      <section className="flex max-w-md flex-col gap-2">
        <h3 className="text-sm font-medium">{t('Danbooru’s tags')}</h3>
        <p className="text-xs text-muted-foreground">
          {t('Download the most used Danbooru tags and their aliases into danbooru.csv. About one page a second, as Danbooru asks: a few minutes. The old list stays until the new one is complete.')}</p>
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
        {updated && <p className="text-2xs text-muted-foreground">{t('danbooru.csv written to {0}', updated)}</p>}
      </section>
    </div>
  )
}
