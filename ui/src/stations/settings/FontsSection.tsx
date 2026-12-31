import { useEffect, useRef, useState } from 'react'
import { Star } from 'lucide-react'

import { Answered, api } from '@/api'
import { Button } from '@/components/ui/button'
import { Checkbox, Select, Slider } from '@/components/ui/controls'
import { counted } from '@/components/Shell'
import { SearchField } from '@/components/ui/search'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import { favouriteFonts, keepFavouriteFonts, showSample } from '@/lib/fontSamples'
import type { CatalogFont, FontCut } from '@/types'

import { CHIP, chipLook } from '../civitai/CivitaiStation'

/* Fonts for text put on a picture: Fontsource's list, Google's collection and others, each with
 * its licence said on it and to find by; each family fetched whole with its licence into the data folder's fonts, where Letter and the
 * text tool find it. */

const KINDS = [
  { value: '', label: t('All') },
  { value: 'display', label: t('Display') },
  { value: 'handwriting', label: t('Handwriting') },
  { value: 'sans-serif', label: t('Sans serif') },
  { value: 'serif', label: t('Serif') },
  { value: 'monospace', label: t('Monospace') },
]
const KIND_WORDS: Record<string, string> = { other: t('Other'), icons: t('Icons') }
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
  'latin-ext': t('Latin (extended)'),
  'cyrillic-ext': t('Cyrillic (extended)'),
  'greek-ext': t('Greek (extended)'),
  'chinese-traditional': t('Chinese (traditional)'),
  'chinese-hongkong': t('Chinese (Hong Kong)'),
  armenian: t('Armenian'),
  bengali: t('Bengali'),
  cherokee: t('Cherokee'),
  ethiopic: t('Ethiopic'),
  extra: t('More letters'),
  icons: t('Icons'),
  georgian: t('Georgian'),
  gujarati: t('Gujarati'),
  gurmukhi: t('Gurmukhi'),
  kannada: t('Kannada'),
  khmer: t('Khmer'),
  lao: t('Lao'),
  malayalam: t('Malayalam'),
  math: t('Mathematics'),
  myanmar: t('Burmese'),
  oriya: t('Odia'),
  sinhala: t('Sinhala'),
  symbols: t('Symbols'),
  tamil: t('Tamil'),
  telugu: t('Telugu'),
  tibetan: t('Tibetan'),
}
/** The page of a licence with its text, for a name SPDX has; not for several put together. */
const licencePage = (licence: string) => (/^[A-Za-z0-9.-]+$/.test(licence) ? `https://spdx.org/licenses/${licence}.html` : '')

type Tab = 'all' | 'installed' | 'favourites'
const TABS: [Tab, string][] = [
  ['all', t('All')],
  ['installed', t('Installed')],
  ['favourites', t('Favourites')],
]

/** The same words for every font, so that two of them can be compared. */
const PANGRAM = t('Sphinx of black quartz, judge my vow')
/** For a font without the letters of the usual line: another font's letters would say nothing of it. */
const LATIN_PANGRAM = 'Sphinx of black quartz, judge my vow'
const SIZES = [16, 24, 40, 64]
const WEIGHT_NAMES: Record<string, string> = { 100: 'Thin', 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black' }

/** A face by name, as an editor lists it: Regular, Bold, Bold Italic. */
const cutName = ([weight, style]: FontCut) => {
  const name = WEIGHT_NAMES[String(weight)] ?? String(weight)
  return style === 'italic' ? (name === 'Regular' ? 'Italic' : `${name} Italic`) : name
}
const byWeight = (a: FontCut, b: FontCut) => a[0] - b[0] || Number(a[1] === 'italic') - Number(b[1] === 'italic')

/** The faces of a family as the list of all fonts has them: its weights and its styles, apart. A
 * variable one names the ends of its range too (1, 840), which are no faces. */
const listedCuts = (font: CatalogFont): FontCut[] => {
  const weights = font.weights.map(Number)
  const usual = weights.filter((weight) => WEIGHT_NAMES[String(weight)])
  return (usual.length ? usual : weights).flatMap((weight) => font.styles.map((style): FontCut => [weight, style])).sort(byWeight)
}

/** The faces a family really has, asked for once its list is unfolded: not every weight has an italic. */
const realCuts = new Map<string, FontCut[]>()
const cutsComing = new Set<string>()
/** Of so many favourites the real faces are asked for without unfolding. */
const COMPARED = 40

/** The scripts of the words that a font has no letters for. */
const missing = (font: CatalogFont, words: string) =>
  [
    [/[\u0400-\u052f]/, 'cyrillic', t('No Cyrillic')],
    [/[\u0370-\u03ff]/, 'greek', t('No Greek')],
    [/[\u3040-\u30ff]/, 'japanese', t('No Japanese')],
    [/[\uac00-\ud7af]/, 'korean', t('No Korean')],
  ].filter(([letters, subset]) => (letters as RegExp).test(words) && !font.subsets.includes(subset as string)).map(([, , said]) => said as string)

/** Words drawn in a font that is not installed: its small cut is fetched once they are in sight.
 * `cut`: that face of it, else its usual one, with a word that it has not that face. `whole`: all
 * the words, over as many lines as they take. */
function Sample({ font, words, size, cut, whole }: { font: CatalogFont; words: string; size: number; cut?: FontCut; whole?: boolean }) {
  const place = useRef<HTMLSpanElement>(null)
  const [near, setNear] = useState(false)
  const [face, setFace] = useState('')
  const [lacks, setLacks] = useState('')
  const asked = cut?.join(' ') ?? ''
  useEffect(() => {
    const node = place.current
    if (!node) return
    const watcher = new IntersectionObserver(([entry]) => entry.isIntersecting && setNear(true), { rootMargin: '200px' })
    watcher.observe(node)
    return () => watcher.disconnect()
  }, [])
  useEffect(() => {
    if (!near) return
    let here = true
    const show = async () => {
      const [weight, style] = asked.split(' ')
      const wanted: FontCut | undefined = asked ? [Number(weight), style] : undefined
      const known = wanted && (realCuts.get(font.id) ?? listedCuts(font))
      const there = !wanted || known!.some((one) => one.join(' ') === asked)
      let name = there ? await showSample(font, words, wanted) : ''
      let without = !there
      if (wanted && !name) {
        name = await showSample(font, words)
        // The list of fonts may name a face that is not there; without a net neither comes.
        if (name) without = true
      }
      if (!here) return
      setFace(name)
      setLacks(wanted && without ? cutName(wanted) : '')
    }
    void show()
    return () => {
      here = false
    }
  }, [near, font, words, asked])
  return (
    <span ref={place} className="flex min-w-0 flex-col">
      <span data-sample={face ? 'shown' : ''} className={cn('block', whole ? 'break-words' : 'truncate', (!face || lacks) && 'text-faint')} style={{ fontSize: size, lineHeight: 1.5, fontSynthesis: 'none', ...(face ? { fontFamily: `"${face}", sans-serif` } : {}) }}>
        {words}
      </span>
      {lacks && <span className="w-fit rounded border border-warning/60 px-1 text-2xs text-warning">{t('No {0}: shown in its usual style', lacks)}</span>}
    </span>
  )
}

export function FontsSection() {
  const [words, setWords] = useState('')
  const [asked, setAsked] = useState('')
  const [kind, setKind] = useState('')
  const [script, setScript] = useState('')
  const [licence, setLicence] = useState('')
  const [licences, setLicences] = useState<string[]>([])
  /** A font whose licence's text could not be fetched, and what was said of it. */
  const [unlicensed, setUnlicensed] = useState({ id: '', said: '' })
  const [tab, setTab] = useState<Tab>('all')
  const [sample, setSample] = useState('')
  const [size, setSize] = useState(24)
  const [cuts, setCuts] = useState('')
  const [, setCutsRead] = useState(0)
  /** In Favourites: the face all are shown in ('' : the usual one of each), those ticked, and whether only they are shown. */
  const [face, setFace] = useState('')
  const [ticked, setTicked] = useState<string[]>([])
  const [onlyTicked, setOnlyTicked] = useState(false)
  const [more, setMore] = useState(false)
  const end = useRef<HTMLDivElement>(null)
  const [stars, setStars] = useState(favouriteFonts)
  const [fonts, setFonts] = useState<CatalogFont[] | null>(null)
  const [total, setTotal] = useState(0)
  const [problem, setProblem] = useState('')
  const [nonce, setNonce] = useState(0)
  const jobs = useStore((state) => state.downloads)

  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(words.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [words])

  // Only the tab of favourites is read again when one is marked.
  const compared = ticked.filter((id) => stars.includes(id))
  const only = tab === 'favourites' && onlyTicked && compared.length > 0
  const starred = tab === 'favourites' ? (only ? compared : stars).join(',') : ''
  const query = JSON.stringify({ q: asked, category: kind, subset: script, licence, ...(tab === 'installed' ? { fetched: '1' } : tab === 'favourites' ? { ids: starred } : {}) })
  const seen = useRef({ query: '', count: 0 })
  useEffect(() => {
    const control = new AbortController()
    setProblem('')
    setMore(false)
    // Read again after a download: as many as were shown, so that the place in the list is kept.
    const again = seen.current.query === query ? seen.current.count : 0
    const read = async () => {
      let found = await api.fontCatalog({ ...JSON.parse(query) }, control.signal)
      let all = found.fonts
      while (all.length < Math.min(again, found.total) && found.fonts.length) {
        found = await api.fontCatalog({ ...JSON.parse(query), from: String(all.length) }, control.signal)
        all = [...all, ...found.fonts]
      }
      if (control.signal.aborted) return
      seen.current = { query, count: all.length }
      setFonts(all)
      setTotal(found.total)
      setLicences(found.licences ?? [])
    }
    read().catch((error: Error) => !control.signal.aborted && (setFonts([]), setProblem(error.message)))
    return () => control.abort()
  }, [query, nonce])

  // The next part of the list comes when the end of it is near.
  const left = !!fonts && fonts.length < total
  useEffect(() => {
    const node = end.current
    if (!node || !left) return
    const watcher = new IntersectionObserver(([entry]) => entry.isIntersecting && setMore(true), { rootMargin: '1200px' })
    watcher.observe(node)
    return () => watcher.disconnect()
  }, [left, fonts])
  const count = fonts?.length ?? 0
  useEffect(() => {
    if (!more) return
    const control = new AbortController()
    api.fontCatalog({ ...JSON.parse(query), from: String(count) }, control.signal).then(
      (found) => {
        setFonts((now) => {
          const known = new Set((now ?? []).map((font) => font.id))
          const all = [...(now ?? []), ...found.fonts.filter((font) => !known.has(font.id))]
          seen.current = { query, count: all.length }
          return all
        })
        // Nothing new: the list has become shorter meanwhile.
        setTotal(found.fonts.length ? found.total : count)
        setMore(false)
      },
      (error: Error) => {
        if (control.signal.aborted) return
        setMore(false)
        setTotal(count)
        useStore.setState({ error: error.message })
      },
    )
    return () => control.abort()
  }, [more, query, count])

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

  const readCuts = (font: CatalogFont) => {
    if (realCuts.has(font.id) || cutsComing.has(font.id)) return
    cutsComing.add(font.id)
    // What the list of fonts says stays where they cannot be had.
    void api.fontCuts(font.id).then(({ cuts }) => {
      realCuts.set(font.id, cuts)
      setCutsRead((count) => count + 1)
    }, () => undefined).finally(() => cutsComing.delete(font.id))
  }
  const unfoldCuts = (font: CatalogFont) => {
    setCuts(cuts === font.id ? '' : font.id)
    if (cuts !== font.id) readCuts(font)
  }
  const cutsOf = (font: CatalogFont) => realCuts.get(font.id) ?? listedCuts(font)
  const favourites = tab === 'favourites'
  // Those compared are few: what each really has is asked at once.
  useEffect(() => {
    // Right after the tab is opened the list is still that of the one before.
    if (favourites) fonts?.filter((font) => stars.includes(font.id)).slice(0, COMPARED).forEach(readCuts)
  }, [favourites, fonts])
  const faces = favourites ? [...new Map((fonts ?? []).flatMap(cutsOf).map((cut) => [cut.join(' '), cut])).values()].sort(byWeight) : []
  const shownFace = faces.find((cut) => cut.join(' ') === face)

  const fetchFont = async (font: CatalogFont, without = false) => {
    setUnlicensed({ id: '', said: '' })
    try {
      const answer = await api.fetchFont(font.id, without)
      useStore.setState({ error: '' })
      // Only the licence's text was missing.
      if (!answer.jobs.length) setNonce((count) => count + 1)
    } catch (error) {
      if (error instanceof Answered && error.body.unlicensed) setUnlicensed({ id: font.id, said: error.message })
      else useStore.setState({ error: (error as Error).message })
    }
    await useStore.getState().readDownloads()
  }

  const drop = (id: string) => setTicked(ticked.filter((one) => one !== id))
  const shownWords = sample.trim() || PANGRAM
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">
        {t('Each font shows its licence: read it before you use the font in work for others or share it. A family comes whole, with the text of its licence beside it, into the fonts folder of the data folder; Letter and the text tool draw with it.')}</p>
      <div data-fonts-head className="sticky -top-4 z-10 -mx-1 flex flex-col gap-2 border-b bg-background px-1 pb-2 pt-1">
      <div role="tablist" aria-label={t('Fonts shown')} className="flex gap-4 border-b">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={cn('-mb-px border-b-2 pb-1.5 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', tab === id ? 'border-chosen font-medium' : 'border-transparent text-muted-foreground hover:text-foreground')}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <SearchField aria-label={t('Search fonts')} placeholder={t('Search fonts')} value={words} onChange={setWords} wrapClass="w-64" />
        <Select
          label={t('Script')}
          className="h-8 w-48 text-xs"
          value={script || 'any'}
          options={SCRIPTS.map((one) => one || 'any')}
          renderOption={(value) => SCRIPT_WORDS[value === 'any' ? '' : value]}
          onValueChange={(value) => setScript(value === 'any' ? '' : value)}
        />
        <button type="button" aria-pressed={script === 'cyrillic'} onClick={() => setScript(script === 'cyrillic' ? '' : 'cyrillic')} className={cn(CHIP, chipLook(script === 'cyrillic'))}>
          {t('With Cyrillic')}
        </button>
        <Select
          label={t('Licence')}
          className="h-8 w-40 text-xs"
          value={licence || 'any'}
          options={['any', ...licences]}
          renderOption={(value) => (value === 'any' ? t('Any licence') : value)}
          onValueChange={(value) => setLicence(value === 'any' ? '' : value)}
        />
        <input
          aria-label={t('Sample text')}
          placeholder={PANGRAM}
          value={sample}
          maxLength={80}
          onChange={(event) => setSample(event.target.value)}
          className="h-8 min-w-40 flex-1 rounded-md border border-input bg-transparent px-2 text-xs outline-none placeholder:text-placeholder focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div role="group" aria-label={t('Kind of font')} className="flex flex-wrap gap-1.5">
        {KINDS.map((one) => (
          <button key={one.value} type="button" aria-pressed={kind === one.value} onClick={() => setKind(one.value)} className={cn(CHIP, chipLook(kind === one.value))}>
            {one.label}
          </button>
        ))}
      </div>
      {favourites && faces.length > 1 && (
        <Select
          label={t('Style of the sample')}
          title={t('One style for all the fonts, to compare them')}
          className="h-8 w-40 text-xs"
          value={shownFace ? face : ''}
          items={[{ value: '', label: t('Usual style of each') }, ...faces.map((cut) => ({ value: cut.join(' '), label: cutName(cut) }))]}
          onValueChange={setFace}
        />
      )}
      {favourites && compared.length > 0 && (
        <button type="button" aria-pressed={only} onClick={() => setOnlyTicked(!onlyTicked)} className={cn(CHIP, chipLook(only))}>
          {t('Only the ticked: {0}', compared.length)}
        </button>
      )}
      <div role="group" aria-label={t('Size of the sample')} className="ml-auto flex items-center gap-1.5">
        <Slider aria-label={t('Size of the sample')} className={favourites ? 'w-20' : 'w-28'} min={12} max={72} step={1} value={[size]} onValueChange={([next]) => setSize(next)} />
        {SIZES.map((one) => (
          <button key={one} type="button" aria-pressed={size === one} onClick={() => setSize(one)} className={cn(CHIP, 'px-2 tabular-nums', chipLook(size === one))}>{one}</button>
        ))}
      </div>
      </div>
      </div>
      {problem ? (
        <p role="alert" className="flex items-center gap-3 text-xs text-destructive">
          {problem}
          <Button variant="outline" size="sm" className="h-7 text-foreground" onClick={() => setNonce(nonce + 1)}>{t('Try again')}</Button>
        </p>
      ) : fonts === null ? (
        <p className="text-xs text-muted-foreground">{t('Reading the list…')}</p>
      ) : fonts.length === 0 ? (
        <p className="text-xs text-muted-foreground">{tab === 'favourites' && !stars.length ? t('Mark a font with the star and it will be here.') : tab === 'installed' && !asked && !kind && !script && !licence ? t('No font installed from here yet.') : t('No font matches.')}</p>
      ) : (
        <>
          <p className="text-2xs text-muted-foreground">
            {t('{0} fonts', counted(total))}</p>
          <ul aria-label={t('Fonts')} className="flex flex-col divide-y rounded-md border">
            {fonts.map((font) => {
              const coming = busy(font)
              const broke = !coming && !font.fetched ? failed(font) : undefined
              return (
                <li key={font.id} aria-label={font.family} className="flex items-center gap-3 px-3 py-2 [content-visibility:auto] [contain-intrinsic-size:auto_88px]">
                  {favourites && (
                    <Checkbox
                      aria-label={t('Compare {0}', font.family)}
                      title={t('Tick to compare')}
                      checked={ticked.includes(font.id)}
                      onCheckedChange={(on) => (on === true ? setTicked([...ticked, font.id]) : drop(font.id))}
                    />
                  )}
                  <div className="flex min-w-0 flex-1 flex-col">
                    {/* Over the sample: the letters of a tall font reach out of their line, and would take the press. */}
                    <span className="relative z-[1] flex min-w-0 items-baseline gap-2 text-sm">
                      <span className="truncate font-medium">{font.family}</span>
                      <button
                        type="button"
                        aria-expanded={cuts === font.id}
                        title={cutsOf(font).map(cutName).join(', ')}
                        onClick={() => unfoldCuts(font)}
                        className="shrink-0 rounded text-2xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                      >
                        {t('{0} {0|style|styles}', cutsOf(font).length)}
                      </button>
                      {missing(font, shownWords).map((said) => <span key={said} className="shrink-0 rounded border border-warning/60 px-1 text-2xs text-warning">{said}</span>)}
                    </span>
                    {cuts === font.id && <span className="text-xs text-muted-foreground">{cutsOf(font).map(cutName).join(', ')}{font.variable && ` · ${t('variable')}`}</span>}
                    <Sample font={font} words={!sample.trim() && missing(font, PANGRAM).length ? LATIN_PANGRAM : shownWords} size={size} cut={favourites ? shownFace : undefined} whole={favourites} />
                    <span className="relative z-[1] flex min-w-0 gap-1 text-2xs text-muted-foreground">
                      {licencePage(font.license) ? (
                        <a href={licencePage(font.license)} target="_blank" rel="noreferrer" title={t('The licence of this font')} className="shrink-0 text-foreground underline-offset-2 hover:underline">{font.license}</a>
                      ) : (
                        <span title={t('The licence of this font')} className="shrink-0 text-foreground">{font.license}</span>
                      )}
                      <span aria-hidden>·</span>
                      <span className="truncate">
                        {[KINDS.find((one) => one.value === font.category)?.label ?? KIND_WORDS[font.category] ?? font.category, font.subsets.map((one) => SCRIPT_WORDS[one] ?? one).join(', ')].join(' · ')}</span>
                    </span>
                    {font.fetched && font.licenceHere === false && !coming && unlicensed.id !== font.id && (
                      <span className="flex flex-wrap items-center gap-x-2 text-2xs text-warning">
                        {t('The text of its licence is not here.')}
                        <button type="button" onClick={() => void fetchFont(font)} className="rounded text-foreground underline underline-offset-2 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                          {t('Fetch it')}</button>
                      </span>
                    )}
                    {unlicensed.id === font.id && (
                      <span role="alert" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-destructive">
                        {font.fetched ? t('The text of its licence could not be fetched.') : unlicensed.said}
                        <Button variant="outline" className="h-6 px-2 text-2xs text-foreground" onClick={() => void fetchFont(font)}>{t('Try again')}</Button>
                        {!font.fetched && <Button variant="outline" className="h-6 px-2 text-2xs text-foreground" onClick={() => void fetchFont(font, true)}>{t('Install without it')}</Button>}
                      </span>
                    )}
                    {broke && <span className="text-2xs text-destructive">{broke.error}</span>}
                  </div>
                  <button
                    type="button"
                    aria-pressed={stars.includes(font.id)}
                    aria-label={t('Favourite: {0}', font.family)}
                    title={stars.includes(font.id) ? t('Remove from favourites') : t('Add to favourites')}
                    onClick={() => setStars(keepFavouriteFonts(stars.includes(font.id) ? stars.filter((one) => one !== font.id) : [...stars, font.id]))}
                    className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                  >
                    <Star className={cn('size-4', stars.includes(font.id) && 'fill-chosen text-chosen')} aria-hidden />
                  </button>
                  {font.fetched ? (
                    <span className="text-xs text-muted-foreground">{t('Installed')}</span>
                  ) : (
                    <Button variant="outline" className="h-7 px-3 text-xs" disabled={coming} onClick={() => void fetchFont(font)}>
                      {coming ? t('Installing…') : t('Install')}</Button>
                  )}
                </li>
              )
            })}
          </ul>
          <div ref={end} className="h-6 text-xs text-muted-foreground">{left && t('Reading the list…')}</div>
        </>
      )}
      <p className="text-2xs text-muted-foreground">{t('The list is Fontsource’s. The files of Google’s fonts come from their repository on GitHub, those of the others from Fontsource.')}</p>
    </div>
  )
}
