import { useEffect, useState } from 'react'
import { Check } from 'lucide-react'

import { api } from '@/api'
import { chooseLanguage, storedLanguage, t, type Language } from '@/lib/i18n'
import { chooseTheme, storedChoice, type Theme } from '@/lib/theme'
import { chooseMotion, storedMotion, type Motion } from '@/lib/motion'
import { chooseFigure, chooseSplash, storedFigure, storedSplash, type Figure, type Splash } from '@/lib/splash'
import { cn } from '@/lib/utils'

const BUILT_IN: [string, string][] = [
  ['system', t('Like the system')],
  ['dark', t('Dark')],
  ['light', t('Light')],
]

const ROW =
  'flex min-h-9 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60'

function Choice({ checked, onPick, children, lang }: { checked: boolean; onPick: () => void; children: React.ReactNode; lang?: string }) {
  return (
    <button type="button" role="radio" aria-checked={checked} lang={lang} onClick={onPick} className={cn(ROW, checked && 'bg-selected text-selected-foreground')}>
      <Check className={cn('size-3.5 shrink-0', !checked && 'invisible')} aria-hidden />
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  )
}

/** The language of the page: English and every translation there is. A choice draws the page anew. */
function LanguageChoice() {
  const [languages, setLanguages] = useState<Language[]>([])
  const [folder, setFolder] = useState('')
  const now = storedLanguage()
  useEffect(() => {
    void api
      .languages()
      .then((answer) => {
        setLanguages(answer.languages)
        setFolder(answer.folder)
      })
      .catch(() => undefined)
  }, [])
  const row = (code: string, name: string, note?: string) => (
    <Choice key={code} lang={code} checked={now === code} onPick={() => code !== now && chooseLanguage(code)}>
      {name}
      {note && <span className="block truncate text-xs text-muted-foreground">{note}</span>}
    </Choice>
  )
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-md font-semibold">{t('Language')}</h3>
      <div role="radiogroup" aria-label={t('Language')} className="flex max-w-md flex-col gap-0.5">
        {row('en', t('English'))}
        {languages.map((language) =>
          row(language.code, language.name, language.from === 'own' ? t('Your own file') : language.from ? t('from {0}', language.from) : undefined),
        )}
      </div>
      <p className="max-w-md text-xs text-muted-foreground">
        {t('A translation of your own is a .json file of texts in {0}, or in an add-on’s locales folder. A text it does not have stays in English.', folder || 'locales')}
      </p>
    </section>
  )
}

/** The theme of the page: the built-in ones and those made by others. */
function ThemeChoice() {
  const [choice, setChoice] = useState(storedChoice)
  const [themes, setThemes] = useState<Theme[]>([])
  const [folder, setFolder] = useState('')
  useEffect(() => {
    void api
      .themes()
      .then((answer) => {
        setThemes(answer.themes)
        setFolder(answer.folder)
        // A theme of one's own changed on disk since it was chosen: the page takes it as it is now.
        const now = storedChoice()
        const own = answer.themes.find((theme) => `own:${theme.id}` === now)
        if (own) chooseTheme(now, own)
      })
      .catch(() => undefined)
  }, [])
  const pick = (next: string, own?: Theme) => {
    setChoice(next)
    chooseTheme(next, own ?? null)
  }
  const row = (id: string, label: string, own?: Theme) => (
    <Choice key={id} checked={choice === id} onPick={() => pick(id, own)}>
      <span className="flex items-center gap-2">
        <span className="min-w-0 flex-1">
          {label}
          {own?.from && <span className="block truncate text-xs text-muted-foreground">{t('from')}{' '}{own.from}</span>}
        </span>
        {own && (
          <span aria-hidden className="flex shrink-0 gap-0.5">
            {['background', 'primary', 'foreground'].map((name) => (
              <span key={name} className="size-2.5 rounded-full ring-1 ring-border" style={{ background: own.tokens[name] ? `hsl(${own.tokens[name]})` : 'transparent' }} />
            ))}
          </span>
        )}
      </span>
    </Choice>
  )
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-md font-semibold">{t('Theme')}</h3>
      <div role="radiogroup" aria-label={t('Theme')} className="flex max-w-md flex-col gap-0.5">
        {BUILT_IN.map(([id, label]) => row(id, label))}
        <span aria-hidden className="mx-2.5 my-1 h-px bg-divider" />
        {themes.map((theme) => row(`own:${theme.id}`, theme.name, theme))}
      </div>
      {/* Own themes are listed only once there are some: say so, or nothing shows they exist. */}
      {themes.length === 0 && <p data-no-own-theme className="max-w-md px-2.5 text-sm text-muted-foreground">{t('No theme of your own yet.')}</p>}
      <p className="max-w-md text-xs text-muted-foreground">
        {t('A theme of your own is a .json file of colours in {0}, or in an add-on’s themes folder. It shows here under the others.', folder || 'themes')}</p>
    </section>
  )
}

const MOTIONS: [Motion, string][] = [
  ['system', t('Like the system')],
  ['less', t('Less')],
  ['none', t('None')],
]

/** How much the page moves: panels opening, tiles lifting, the lines that run while work goes on. */
function MotionChoice() {
  const [motion, setMotion] = useState<Motion>(storedMotion)
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-md font-semibold">{t('Motion')}</h3>
      <div role="radiogroup" aria-label={t('Motion')} className="flex max-w-md flex-col gap-0.5">
        {MOTIONS.map(([id, label]) => (
          <Choice
            key={id}
            checked={motion === id}
            onPick={() => {
              setMotion(id)
              chooseMotion(id)
            }}
          >
            {label}
          </Choice>
        ))}
      </div>
      <p className="max-w-md text-xs text-muted-foreground">
        {t('Like the system follows its setting to reduce motion. Less keeps short moves and stops what runs on its own; None stops everything.')}</p>
    </section>
  )
}

const SPLASHES: [Splash, string][] = [
  ['list', t('Steps in a list')],
  ['ring', t('A ring round the sign')],
  ['path', t('A path of parts')],
]

const FIGURES: [Figure, string][] = [
  ['spark', t('A spark')],
  ['moon', t('The moon of the sign')],
  ['none', t('Nothing')],
]

/** The app's own start page: how it shows the steps of a start, and what runs along its line. */
function StartChoice() {
  const [splash, setSplash] = useState<Splash>(storedSplash)
  const [figure, setFigure] = useState<Figure>(storedFigure)
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-md font-semibold">{t('The start')}</h3>
      <div role="radiogroup" aria-label={t('The start')} className="flex max-w-md flex-col gap-0.5">
        {SPLASHES.map(([id, label]) => (
          <Choice
            key={id}
            checked={splash === id}
            onPick={() => {
              setSplash(id)
              chooseSplash(id)
            }}
          >
            {label}
          </Choice>
        ))}
      </div>
      <h4 className="mt-2 text-sm font-semibold">{t('Along the line')}</h4>
      <div role="radiogroup" aria-label={t('Along the line')} className="flex max-w-md flex-col gap-0.5">
        {FIGURES.map(([id, label]) => (
          <Choice
            key={id}
            checked={figure === id}
            onPick={() => {
              setFigure(id)
              chooseFigure(id)
            }}
          >
            {label}
          </Choice>
        ))}
      </div>
      <p className="max-w-md text-xs text-muted-foreground">
        {t('How the app shows the engine starting, from its next start. Under less motion the light stands still.')}</p>
    </section>
  )
}

/** How the page looks: its language, its theme, how much it moves and how the app's start looks. */
export function LookSection() {
  return (
    <div className="flex flex-col gap-6">
      <LanguageChoice />
      <ThemeChoice />
      <MotionChoice />
      <StartChoice />
    </div>
  )
}

/** A theme of one's own kept from before is read again once at the start: its file may have changed. */
export function useOwnThemeAtStart() {
  useEffect(() => {
    if (!storedChoice().startsWith('own:')) return
    void api
      .themes()
      .then((answer) => {
        const now = storedChoice()
        const own = answer.themes.find((theme) => `own:${theme.id}` === now)
        if (own) chooseTheme(now, own)
      })
      .catch(() => undefined)
  }, [])
}
