import { useEffect, useRef, useState } from 'react'
import { Check, CircleHelp, RotateCcw, Upload } from 'lucide-react'

import { api } from '@/api'
import { chooseLanguage, storedLanguage, t, type Language } from '@/lib/i18n'
import { hslOf } from '@/lib/accent'
import { chooseAccent, chooseTheme, storedAccent, storedChoice, type Theme } from '@/lib/theme'
import { chooseMotion, storedMotion, type Motion } from '@/lib/motion'
import { canScale, chooseScale, SCALES, storedScale, watchScale } from '@/lib/scale'
import { chooseLive, storedLive } from '@/lib/livePicture'
import { chooseFigure, chooseSplash, storedFigure, storedSplash, type Figure, type Splash } from '@/lib/splash'
import { Button, FOCUS_OUT } from '@/components/ui/button'
import { SwitchField } from '@/components/ui/controls'
import { chooseRestore, storedRestore } from '@/lib/session'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'

import { MiniWindow } from './Preview'

const BUILT_IN: [string, string][] = [
  ['system', t('Like the system')],
  ['dark', t('Dark')],
  ['light', t('Light')],
]

const ROW =
  'flex min-h-9 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

function Choice({ checked, onPick, children, lang }: { checked: boolean; onPick: () => void; children: React.ReactNode; lang?: string }) {
  return (
    <button type="button" role="radio" aria-checked={checked} lang={lang} onClick={onPick} className={cn(ROW, checked && 'bg-chosen-soft text-foreground')}>
      <Check className={cn('size-3.5 shrink-0', !checked && 'invisible')} aria-hidden />
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  )
}

/** A section's name, with what one rarely needs to know under a sign. */
function Heading({ children, hint }: { children: string; hint?: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <h3 className="text-md font-semibold">{children}</h3>
      {hint && (
        <button type="button" title={hint} aria-label={t('About: {0}', children)} className="rounded text-faint outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
          <CircleHelp className="size-3.5" aria-hidden />
        </button>
      )}
    </div>
  )
}

/** A choice drawn as a small picture of itself, its name under it. */
function Tile({ checked, onPick, label, note, children }: { checked: boolean; onPick: () => void; label: string; note?: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onPick}
      className={cn('flex min-w-0 flex-col gap-1.5 rounded-lg border p-2 text-left outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', checked && 'border-chosen')}
    >
      {children}
      <span className="flex items-center gap-1.5 text-sm font-medium">
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {checked && <Check className="size-3.5 shrink-0" aria-hidden />}
      </span>
      {note && <span className="truncate text-xs text-muted-foreground">{note}</span>}
    </button>
  )
}

const TILES = { gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))' }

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
    <section data-setting="language" className="flex flex-col gap-2">
      <Heading hint={t('A custom translation is a .json file in {0}, or in an add-on\'s locales folder. Missing texts stay in English.', folder || 'locales')}>{t('Language')}</Heading>
      <div role="radiogroup" aria-label={t('Language')} className="flex max-w-md flex-col gap-0.5">
        {row('en', t('English'))}
        {languages.map((language) =>
          row(language.code, language.name, language.from === 'own' ? t('Your own file') : language.from ? t('from {0}', language.from) : undefined),
        )}
      </div>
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
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const take = async (given: File) => {
    setBusy(true)
    try {
      const { theme } = await api.importTheme(given)
      const answer = await api.themes()
      setThemes(answer.themes)
      if (theme) pick(`own:${theme.id}`, theme)
      useStore.setState({ error: '', notice: t('Theme added: {0}', theme?.name ?? given.name) })
    } catch (error) {
      useStore.setState({ error: (error as Error).message })
    }
    setBusy(false)
  }
  const opened = () => void api.openNamedFolder('themes').catch((error: Error) => useStore.setState({ error: error.message }))
  return (
    <section data-setting="theme" className="flex flex-col gap-2">
      <Heading hint={t('A theme of your own is a .json file of colours in {0}, or in an add-on’s themes folder. It shows here under the others.', folder || 'themes')}>{t('Theme')}</Heading>
      <div role="radiogroup" aria-label={t('Theme')} className="grid gap-3" style={TILES}>
        {BUILT_IN.map(([id, label]) => (
          <Tile key={id} checked={choice === id} onPick={() => pick(id)} label={label}>
            {id === 'system' ? (
              // Both halves of one picture: the system decides which.
              <span className="relative block">
                <MiniWindow className="light" />
                <MiniWindow className="dark absolute inset-0" style={{ clipPath: 'polygon(100% 0, 100% 100%, 0 100%)' }} />
              </span>
            ) : (
              <MiniWindow className={id} />
            )}
          </Tile>
        ))}
        {themes.map((theme) => (
          <Tile key={theme.id} checked={choice === `own:${theme.id}`} onPick={() => pick(`own:${theme.id}`, theme)} label={theme.name} note={theme.from ? t('from {0}', theme.from) : undefined}>
            <MiniWindow className={theme.base} style={Object.fromEntries(Object.entries(theme.tokens).map(([name, value]) => [`--${name}`, value]))} />
          </Tile>
        ))}
      </div>
      {/* Own themes are listed only once there are some: say so, or nothing shows they exist. */}
      {themes.length === 0 && <p data-no-own-theme className="text-sm text-muted-foreground">{t('No theme of your own yet.')}</p>}
      <div className="flex gap-2">
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          aria-label={t('Theme file')}
          className="hidden"
          onChange={(event) => {
            const given = event.target.files?.[0]
            if (given) void take(given)
            event.target.value = ''
          }}
        />
        <Button variant="outline" className="h-8 gap-1.5" disabled={busy} onClick={() => file.current?.click()}>
          <Upload className="size-3.5" aria-hidden />
          {t('Import a theme')}</Button>
        <Button variant="outline" className="h-8" onClick={opened}>
          {t('Open the folder')}</Button>
      </div>
    </section>
  )
}

// None near the orange of the main button or the red of an error.
const ACCENTS: [string, string][] = [
  ['#3d9bf5', t('Blue')],
  ['#17a8a8', t('Teal')],
  ['#3fae62', t('Green')],
  ['#9a6cf0', t('Purple')],
  ['#e061ac', t('Pink')],
]
const SWATCH = 'size-7 rounded-full border border-input'
const PICKED = 'ring-2 ring-chosen ring-offset-2 ring-offset-background'

/** The colour of what is chosen and of progress, over any theme (lib/accent.ts). */
function AccentChoice() {
  const [accent, setAccent] = useState(() => (hslOf(storedAccent()) ? storedAccent() : ''))
  const pick = (next: string) => {
    setAccent(next)
    chooseAccent(next)
  }
  const own = accent !== '' && !ACCENTS.some(([colour]) => colour === accent)
  return (
    <section data-setting="accent" className="flex flex-col gap-2">
      <Heading hint={t('Its brightness is adjusted to the theme, so that it can always be read. The main button and the logo keep their colours.')}>{t('Accent colour')}</Heading>
      <p className="max-w-md text-xs text-muted-foreground">{t('For what is chosen or switched on, sliders and progress.')}</p>
      <div role="group" aria-label={t('Accent colour')} className="flex flex-wrap items-center gap-2.5">
        <Button variant="outline" aria-pressed={!accent} onClick={() => pick('')}>{t('As in the theme')}</Button>
        {ACCENTS.map(([colour, name]) => (
          <button key={colour} type="button" title={name} aria-label={name} aria-pressed={accent === colour} onClick={() => pick(colour)} className={cn(SWATCH, FOCUS_OUT, accent === colour && PICKED)} style={{ background: colour }} />
        ))}
        {/* The colours of the wheel until one of its own is chosen, as at the other stations. */}
        <label
          title={t('Another colour')}
          className={cn('relative cursor-pointer overflow-hidden focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring', SWATCH, own && PICKED)}
          style={{ background: own ? accent : 'conic-gradient(red, yellow, lime, aqua, blue, magenta, red)' }}
        >
          <input type="color" aria-label={t('Another colour')} value={accent || ACCENTS[0][0]} onChange={(event) => pick(event.target.value)} className="absolute inset-0 size-full cursor-pointer opacity-0" />
        </label>
      </div>
    </section>
  )
}

/** How large everything on the page is: the desktop app's window zoomed. */
function ScaleChoice() {
  const [scale, setScale] = useState(storedScale)
  useEffect(() => watchScale(() => setScale(storedScale())), [])
  return (
    <section data-setting="scale" className="flex flex-col gap-2">
      <Heading>{t('Interface size')}</Heading>
      {canScale() ? (
        <>
          <div role="radiogroup" aria-label={t('Interface size')} className="flex max-w-md flex-wrap gap-1">
            {SCALES.map((percent) => (
              <button
                key={percent}
                type="button"
                role="radio"
                aria-checked={scale === percent}
                onClick={() => chooseScale(percent)}
                className={cn(
                  'h-8 rounded-md border px-3 text-sm tabular-nums outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                  scale === percent ? 'border-chosen bg-chosen-soft text-foreground' : 'border-input text-muted-foreground hover:bg-accent hover:text-foreground',
                )}
              >
                {percent}%
              </button>
            ))}
          </div>
          <p className="max-w-md text-xs text-muted-foreground">{t('Anywhere in the app: Ctrl + larger, Ctrl − smaller, Ctrl 0 back to 100%.')}</p>
        </>
      ) : (
        <p className="max-w-md text-xs text-muted-foreground">{t('In a browser, use the browser’s zoom: Ctrl + and Ctrl −.')}</p>
      )}
    </section>
  )
}

const MOTIONS: [Motion, string][] = [
  ['system', t('Like the system')],
  ['less', t('Reduced')],
  ['none', t('Off')],
]

/** Whether the prompt panel opens as it was left. */
function SessionChoice() {
  const [on, setOn] = useState(storedRestore)
  return (
    <section data-setting="session" className="flex flex-col gap-2">
      <Heading>{t('Session')}</Heading>
      <div className="flex max-w-md flex-col gap-2.5 px-2.5">
        <SwitchField
          label={t('Restore the last session')}
          hint={t('The prompt, styles, LoRAs, ControlNet, Regional Prompter, reference images and generation settings open as you left them. Off: each start is empty, and what was kept is deleted.')}
          checked={on}
          onChange={(next) => {
            setOn(next)
            chooseRestore(next, useStore.getState().request)
          }}
        />
      </div>
    </section>
  )
}

/** The picture seen while it is made (lib/livePicture.ts). */
function LiveChoice() {
  const [live, setLive] = useState(storedLive)
  // The other way to see a picture early stands beside it: the same switch as in the generation settings.
  const early = useStore((state) => state.early)
  const canEarly = useStore((state) => !!state.options?.early?.length)
  return (
    <section data-setting="live" className="flex flex-col gap-2">
      <Heading hint={t('The steps come from the model itself and do not slow the generation down.')}>{t('Live preview')}</Heading>
      <div className="flex max-w-md flex-col gap-2.5 px-2.5">
        <SwitchField
          label={t('Show each step on the tile')}
          hint={t('The picture is seen from its first steps on, so a bad one can be skipped early.')}
          checked={live}
          onChange={(on) => {
            setLive(on)
            chooseLive(on)
          }}
        />
        {canEarly && (
          <SwitchField
            label={t('Show pictures at halfway')}
            hint={t('The whole batch is shown unfinished at half of its steps, then completed. The first look comes sooner, the finished pictures come later.')}
            checked={early}
            onChange={(on) => useStore.getState().setEarly(on)}
          />
        )}
      </div>
    </section>
  )
}

/** How much the page moves: panels opening, tiles lifting, the lines that run while work goes on. */
function MotionChoice() {
  const [motion, setMotion] = useState<Motion>(storedMotion)
  return (
    <section data-setting="motion" className="flex flex-col gap-2">
      <Heading hint={t('Like the system follows the system\'s reduced motion setting. Reduced keeps short transitions and stops automatic animation. Off stops all of it.')}>{t('Interface animation')}</Heading>
      <div role="radiogroup" aria-label={t('Interface animation')} className="flex max-w-md flex-col gap-0.5">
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
    </section>
  )
}

const SPLASHES: [Splash, string][] = [
  ['list', t('Steps in a list')],
  ['ring', t('A ring round the logo')],
  ['path', t('A path of parts')],
]

const FIGURES: [Figure, string][] = [
  ['spark', t('Spark')],
  ['none', t('No effect')],
]

/** A start screen, small; its steps come one after another once. */
function StartPicture({ splash, spark }: { splash: Splash; spark: boolean }) {
  const steps = [0, 1, 2, 3]
  return (
    <svg viewBox="0 0 160 90" aria-hidden data-start={splash} className="nx-start h-24 w-full rounded-md border bg-background">
      {splash === 'list' &&
        steps.map((step) => (
          <g key={step} className="nx-start-step" style={{ animationDelay: `${step * 350}ms` }}>
            <circle cx="48" cy={21 + step * 16} r="3.5" className="fill-chosen" />
            <rect x="58" y={18.5 + step * 16} width={54 - step * 7} height="5" rx="2.5" className="fill-muted-foreground" />
          </g>
        ))}
      {splash === 'ring' && (
        <>
          <circle cx="80" cy="45" r="27" fill="none" strokeWidth="3" className="stroke-border" />
          <circle cx="80" cy="45" r="27" fill="none" strokeWidth="3" strokeLinecap="round" pathLength={100} strokeDasharray="100" transform="rotate(-90 80 45)" className="nx-start-line stroke-chosen" />
          <path d="M71 55V35l18 20V35" fill="none" strokeWidth="4" className="stroke-foreground" />
        </>
      )}
      {splash === 'path' && (
        <>
          <path d="M26 45H134" strokeWidth="3" className="stroke-border" />
          <path d="M26 45H134" strokeWidth="3" pathLength={100} strokeDasharray="100" className="nx-start-line stroke-chosen" />
          {steps.map((step) => (
            <circle key={step} cx={26 + step * 36} cy="45" r="7" strokeWidth="2.5" className="nx-start-step fill-background stroke-chosen" style={{ animationDelay: `${step * 400}ms` }} />
          ))}
        </>
      )}
      {spark && (
        <circle
          r="3"
          className="nx-start-spark fill-foreground"
          style={{ offsetPath: splash === 'ring' ? "path('M80 18a27 27 0 1 1 -0.1 0')" : splash === 'path' ? "path('M26 45H134')" : "path('M48 21V69')" }}
        />
      )}
    </svg>
  )
}

/** The app's own start page: how it shows the steps of a start, and what runs along its line. */
function StartChoice() {
  const [splash, setSplash] = useState<Splash>(storedSplash)
  const [figure, setFigure] = useState<Figure>(storedFigure)
  const [played, setPlayed] = useState(0)
  return (
    <section data-setting="start" className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <Heading hint={t('How the app shows the engine starting, from its next start. With reduced animation the light stands still.')}>{t('Start screen')}</Heading>
        <button type="button" onClick={() => setPlayed(played + 1)} className="flex items-center gap-1.5 rounded text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
          <RotateCcw className="size-3" aria-hidden />
          {t('Play again')}
        </button>
      </div>
      <div role="radiogroup" aria-label={t('Start screen')} className="grid gap-3" style={TILES}>
        {SPLASHES.map(([id, label]) => (
          <Tile
            key={id}
            checked={splash === id}
            label={label}
            onPick={() => {
              setSplash(id)
              chooseSplash(id)
            }}
          >
            <StartPicture key={`${played}:${figure}`} splash={id} spark={figure === 'spark'} />
          </Tile>
        ))}
      </div>
      <h4 className="mt-2 text-sm font-semibold">{t('Progress effect')}</h4>
      <div role="radiogroup" aria-label={t('Progress effect')} className="flex max-w-md flex-col gap-0.5">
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
    </section>
  )
}

/** How the page looks: its language, its theme, how much it moves and how the app's start looks. */
export function LookSection() {
  return (
    <div className="flex flex-col gap-6">
      <LanguageChoice />
      <ThemeChoice />
      <AccentChoice />
      <ScaleChoice />
      <MotionChoice />
      <LiveChoice />
      <SessionChoice />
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
