import { useEffect, useRef, useState } from 'react'
import { Plus } from 'lucide-react'

import { api, type TagRefresh, type TagSource } from '@/api'
import { Button } from '@/components/ui/button'
import { Select, Switch, SwitchField } from '@/components/ui/controls'
import { Labeled } from '@/components/Sheet'
import { DISABLED, counted } from '@/components/Shell'
import { WordsField, forgetTagList } from '@/components/WordsField'
import { t } from '@/lib/i18n'
import { TAGS_LEAST, TAGS_MOST, keepTagSettings, tagSettings } from '@/lib/suggest'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'

/* The tags offered while typing: where they come from, and Danbooru's most used
 * tags with their aliases fetched again into the data folder's tags folder. */

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const SIZES = ['100000', '50000', '20000']

/** How tags are offered while a prompt is typed, with a field to try it out in. */
function Offered() {
  const [settings, setSettings] = useState(tagSettings)
  const [tried, setTried] = useState('')
  const change = (next: Partial<typeof settings>) => {
    const made = { ...settings, ...next }
    setSettings(made)
    keepTagSettings(made)
  }
  return (
    <section className="flex max-w-md flex-col gap-3">
      <h3 className="text-sm font-medium">{t('How they are offered')}</h3>
      <div className="flex flex-wrap gap-4">
        <Labeled label={t('Tags in the list')}>
          {(id) => <Select id={id} className="w-40" value={String(settings.most)} options={TAGS_MOST.map(String)} onValueChange={(value) => change({ most: Number(value) })} />}
        </Labeled>
        <Labeled label={t('Offered after this many letters')}>
          {(id) => <Select id={id} className="w-40" value={String(settings.least)} options={TAGS_LEAST.map(String)} onValueChange={(value) => change({ least: Number(value) })} />}
        </Labeled>
      </div>
      <SwitchField label={t('Spaces in place of underscores')} checked={settings.spaces} onChange={(spaces) => change({ spaces })} />
      <SwitchField label={t('Comma after a tag put in')} checked={settings.comma} onChange={(comma) => change({ comma })} />
      <SwitchField label={t('Show how often a tag is used')} checked={settings.counts} onChange={(counts) => change({ counts })} />
      <Labeled label={t('Try it here')}>
        {(id) => <WordsField id={id} rows={2} className={AREA} value={tried} onChange={setTried} placeholder={t('Start typing a tag, e.g. {0}', 'long hair')} />}
      </Labeled>
    </section>
  )
}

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
      <Offered />
      <section className="flex max-w-md flex-col gap-2">
        <h3 className="text-sm font-medium">{t('Danbooru’s tags')}</h3>
        <p className="text-xs text-muted-foreground">
          {t('Downloads the most used tags and their aliases. It can take a few minutes; the list you have stays in use until it is done.')}</p>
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
        {updated && <p className="text-2xs text-muted-foreground">{t('Last updated: {0}', updated)}</p>}
      </section>
    </div>
  )
}
