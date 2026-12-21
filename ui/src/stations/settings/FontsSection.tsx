import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/controls'
import { counted } from '@/components/Shell'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { CatalogFont } from '@/types'

import { CHIP, chipLook } from '../civitai/CivitaiStation'

/* Fonts for text put on a picture (ROADMAP 3a): Google's collection, as Fontsource lists it,
 * each family fetched whole with its licence into the data folder's fonts, where Letter and the
 * text tool find it. */

const KINDS = [
  { value: '', label: t('All') },
  { value: 'display', label: t('Display') },
  { value: 'handwriting', label: t('Handwriting') },
  { value: 'sans-serif', label: t('Sans serif') },
  { value: 'serif', label: t('Serif') },
  { value: 'monospace', label: t('Monospace') },
]
const SCRIPTS = ['', 'latin', 'cyrillic', 'greek', 'vietnamese', 'japanese', 'korean', 'chinese-simplified', 'arabic', 'hebrew', 'thai', 'devanagari']
const SCRIPT_WORDS: Record<string, string> = {
  '': t('Any script'),
  latin: t('Latin'),
  cyrillic: t('Cyrillic'),
  greek: t('Greek'),
  vietnamese: t('Vietnamese'),
  japanese: t('Japanese'),
  korean: t('Korean'),
  'chinese-simplified': t('Chinese (simplified)'),
  arabic: t('Arabic'),
  hebrew: t('Hebrew'),
  thai: t('Thai'),
  devanagari: t('Devanagari'),
}

export function FontsSection() {
  const [words, setWords] = useState('')
  const [asked, setAsked] = useState('')
  const [kind, setKind] = useState('')
  const [script, setScript] = useState('')
  const [fonts, setFonts] = useState<CatalogFont[] | null>(null)
  const [total, setTotal] = useState(0)
  const [problem, setProblem] = useState('')
  const [nonce, setNonce] = useState(0)
  const jobs = useStore((state) => state.downloads)

  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(words.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [words])

  useEffect(() => {
    const control = new AbortController()
    setProblem('')
    api
      .fontCatalog({ q: asked, category: kind, subset: script }, control.signal)
      .then((found) => {
        setFonts(found.fonts)
        setTotal(found.total)
      })
      .catch((error: Error) => !control.signal.aborted && (setFonts([]), setProblem(error.message)))
    return () => control.abort()
  }, [asked, kind, script, nonce])

  useEffect(() => {
    void useStore.getState().readDownloads()
  }, [])

  // A family's jobs: running ones keep the list fresh, and once they end it is read again.
  const busy = (font: CatalogFont) =>
    jobs.some((job) => job.kind === 'fonts' && job.model === font.id && (job.state === 'waiting' || job.state === 'running'))
  const failed = (font: CatalogFont) => jobs.find((job) => job.kind === 'fonts' && job.model === font.id && job.state === 'failed')
  const anyBusy = (fonts ?? []).some(busy)
  useEffect(() => {
    if (!anyBusy) return
    const timer = window.setInterval(() => void useStore.getState().readDownloads(), 1000)
    return () => {
      window.clearInterval(timer)
      setNonce((count) => count + 1)
    }
  }, [anyBusy])

  const fetchFont = async (font: CatalogFont) => {
    try {
      await api.fetchFont(font.id)
      useStore.setState({ error: '' })
    } catch (error) {
      useStore.setState({ error: (error as Error).message })
    }
    await useStore.getState().readDownloads()
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">
        {t('Google’s fonts, free to use in pictures and to share. A family comes whole, with its licence beside it, into the fonts folder of the data folder; Letter and the text tool draw with it.')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative block w-64">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            aria-label={t('Search fonts')}
            placeholder={t('Search fonts')}
            value={words}
            onChange={(event) => setWords(event.target.value)}
            className="h-8 w-full rounded-md border border-input bg-transparent pl-7 pr-2 text-xs outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
          />
        </label>
        <Select
          label={t('Script')}
          className="h-8 w-48 text-xs"
          value={script || 'any'}
          options={SCRIPTS.map((one) => one || 'any')}
          renderOption={(value) => SCRIPT_WORDS[value === 'any' ? '' : value]}
          onValueChange={(value) => setScript(value === 'any' ? '' : value)}
        />
      </div>
      <div role="group" aria-label={t('Kind of font')} className="flex flex-wrap gap-1.5">
        {KINDS.map((one) => (
          <button key={one.value} type="button" aria-pressed={kind === one.value} onClick={() => setKind(one.value)} className={cn(CHIP, chipLook(kind === one.value))}>
            {one.label}
          </button>
        ))}
      </div>
      {problem ? (
        <p className="text-xs text-destructive">{problem}</p>
      ) : fonts === null ? (
        <p className="text-xs text-muted-foreground">{t('Reading the list…')}</p>
      ) : fonts.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('No font matches.')}</p>
      ) : (
        <>
          <p className="text-[11px] text-muted-foreground">
            {total > fonts.length ? t('The first {0} of {1}: enter more of the name to find others.', fonts.length, counted(total)) : t('{0} fonts', fonts.length)}</p>
          <ul aria-label={t('Fonts')} className="flex flex-col divide-y rounded-md border">
            {fonts.map((font) => {
              const coming = busy(font)
              const broke = !coming && !font.fetched ? failed(font) : undefined
              return (
                <li key={font.id} aria-label={font.family} className="flex items-center gap-3 px-3 py-2">
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm">{font.family}</span>
                    <span className="truncate text-[11px] text-muted-foreground">
                      {[KINDS.find((one) => one.value === font.category)?.label ?? font.category, font.subsets.map((one) => SCRIPT_WORDS[one] ?? one).join(', '), font.license].join(' · ')}
                    </span>
                    {broke && <span className="text-[11px] text-destructive">{broke.error}</span>}
                  </div>
                  {font.fetched ? (
                    <span className="text-xs text-muted-foreground">{t('Fetched')}</span>
                  ) : (
                    <Button variant="outline" className="h-7 px-3 text-xs" disabled={coming} onClick={() => void fetchFont(font)}>
                      {coming ? t('Coming…') : t('Fetch')}</Button>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      )}
      <p className="text-[11px] text-muted-foreground">{t('The list is Fontsource’s; the files come from Google’s fonts repository on GitHub.')}</p>
    </div>
  )
}
