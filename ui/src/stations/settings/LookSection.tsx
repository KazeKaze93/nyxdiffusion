import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Popover } from 'radix-ui'
import { Activity, Check, CircleHelp, DoorOpen, Eye, FolderOpen, Footprints, History, Images, Languages, Palette, Play, SunMoon, Upload, ZoomIn, type LucideIcon } from 'lucide-react'

import { api } from '@/api'
import { chooseLanguage, storedLanguage, t, type Language } from '@/lib/i18n'
import { hslOf } from '@/lib/accent'
import { chooseAccent, chooseTheme, storedAccent, storedChoice, type Theme } from '@/lib/theme'
import { chooseMotion, storedMotion, type Motion } from '@/lib/motion'
import { canScale, chooseScale, SCALES, storedScale, watchScale } from '@/lib/scale'
import { chooseLive, storedLive } from '@/lib/livePicture'
import { chooseFigure, chooseSplash, storedFigure, storedSplash, type Figure, type Splash } from '@/lib/splash'
import { Button, FOCUS, FOCUS_OUT } from '@/components/ui/button'
import { Select, Switch } from '@/components/ui/controls'
import { chooseRestore, storedRestore, type Restore } from '@/lib/session'
import { arranged } from '@/lib/layout'
import { beginTour } from '@/lib/tour'
import { cn } from '@/lib/utils'
import { START_LAST, START_USUAL, startOf, useStore } from '@/store'

import { Ask } from './Ask'
import { names } from './names'
import { MiniWindow } from './Preview'

const BUILT_IN: [string, string][] = [
  ['system', t('Like the system')],
  ['dark', t('Dark')],
  ['light', t('Light')],
]

/** One of a few, in a row: what is chosen stands on grey. */
function Segments<T extends string | number>({ label, value, items, onPick }: { label: string; value: T; items: { value: T; label: string; lang?: string; hint?: string }[]; onPick: (value: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-0.5 rounded-md bg-sunken p-0.5">
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          role="radio"
          aria-checked={value === item.value}
          lang={item.lang}
          title={item.hint}
          onClick={() => onPick(item.value)}
          className={cn('inline-flex min-h-7 items-center rounded-[5px] px-2.5 text-xs font-medium tabular-nums', FOCUS, value === item.value ? 'bg-selected text-selected-foreground' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground')}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

/** One setting: its sign, its name with a line about it, its choice at the right, and what does not
 * fit there under it. What one rarely needs to know stands under a sign beside the name. */
function Setting({ id, icon: Icon, title, hint, about, control, children }: { id?: string; icon: LucideIcon; title: string; hint?: string; about?: string; control?: ReactNode; children?: ReactNode }) {
  return (
    <section data-setting={id} className="rounded-lg border bg-card">
      <div className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="flex min-w-0 flex-1 basis-44 flex-col gap-0.5">
          <div className="flex items-center gap-1.5">
            <h3 className="text-sm font-medium">{title}</h3>
            {hint && (
              <Popover.Root>
                <Popover.Trigger title={hint} aria-label={t('About: {0}', title)} className={cn('rounded text-faint hover:text-foreground data-[state=open]:text-foreground', FOCUS)}>
                  <CircleHelp className="size-3.5" aria-hidden />
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content align="start" sideOffset={6} className="z-50 max-w-72 rounded-lg border bg-popover p-3 text-xs leading-snug shadow-lg outline-none">
                    {hint}
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            )}
          </div>
          {about && <p className="text-xs leading-snug text-muted-foreground">{about}</p>}
        </div>
        {control}
      </div>
      {children && <div className="flex flex-col gap-3 border-t border-divider py-3 pl-12 pr-4">{children}</div>}
    </section>
  )
}

/** A choice drawn as a small picture of itself, its name under it. */
function Tile({ checked, onPick, label, note, children }: { checked: boolean; onPick: () => void; label: string; note?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onPick}
      className={cn('flex min-w-0 flex-col gap-1.5 rounded-lg border p-2 text-left outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', checked && 'border-chosen bg-chosen-soft')}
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
  const [asking, setAsking] = useState('')
  const unkept = useStore((state) => state.unkept)
  const pick = (code: string) => code !== now && (unkept ? setAsking(code) : chooseLanguage(code))
  const items = [
    { value: 'en', label: t('English'), lang: 'en', hint: undefined as string | undefined },
    ...languages.map(({ code, name, from }) => ({ value: code, label: name, lang: code, hint: from === 'own' ? t('Your own file') : from ? t('from {0}', from) : undefined })),
  ]
  return (
    <>
    {asking && (
      <Ask
        title={t('Change the language?')}
        yes={t('Change the language')}
        busy={false}
        onClose={() => setAsking('')}
        onYes={() => {
          useStore.getState().setUnkept('') // answered here: the browser does not ask it again
          chooseLanguage(asking)
        }}
      >
        <p>{t('{0}. The page opens anew in the other language, and what is unsaved is lost.', unkept)}</p>
      </Ask>
    )}
    <Setting
      id="language"
      icon={Languages}
      title={t('Language')}
      hint={t('A custom translation is a .json file in {0}, or in an add-on\'s locales folder. Missing texts stay in English.', folder || 'locales')}
      control={
        items.length > 6 ? (
          <Select label={t('Language')} className="w-52" value={now} onValueChange={pick} items={items} />
        ) : (
          <Segments label={t('Language')} value={now} items={items} onPick={pick} />
        )
      }
    />
    </>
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
    <Setting
      id="theme"
      icon={SunMoon}
      title={t('Theme')}
      hint={t('A theme of your own is a .json file of colours in {0}, or in an add-on’s themes folder. It shows here under the others.', folder || 'themes')}
      control={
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
          <Button variant="outline" className="h-8 gap-1.5" onClick={opened}>
            <FolderOpen className="size-3.5" aria-hidden />
            {t('Open the folder')}</Button>
        </div>
      }
    >
      <div role="radiogroup" aria-label={t('Theme')} className="grid max-w-4xl gap-3" style={TILES}>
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
      {themes.length === 0 && <p data-no-own-theme className="text-xs text-muted-foreground">{t('No theme of your own yet.')}</p>}
    </Setting>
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
const PICKED = 'ring-2 ring-chosen ring-offset-2 ring-offset-card'

/** The colour of what is chosen and of progress, over any theme (lib/accent.ts). */
function AccentChoice() {
  const [accent, setAccent] = useState(() => (hslOf(storedAccent()) ? storedAccent() : ''))
  const pick = (next: string) => {
    setAccent(next)
    chooseAccent(next)
  }
  const own = accent !== '' && !ACCENTS.some(([colour]) => colour === accent)
  return (
    <Setting
      id="accent"
      icon={Palette}
      title={t('Accent colour')}
      hint={t('Its brightness is adjusted to the theme, so that it can always be read. The main button and the logo keep their colours.')}
      about={t('For what is chosen or switched on, sliders and progress.')}
      control={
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
      }
    />
  )
}

/** How large everything on the page is: the desktop app's window zoomed. */
function ScaleChoice() {
  const [scale, setScale] = useState(storedScale)
  useEffect(() => watchScale(() => setScale(storedScale())), [])
  return (
    <Setting
      id="scale"
      icon={ZoomIn}
      title={t('Interface size')}
      about={canScale() ? t('Anywhere in the app: Ctrl + larger, Ctrl − smaller, Ctrl 0 back to 100%.') : t('In a browser, use the browser’s zoom: Ctrl + and Ctrl −.')}
      control={canScale() && <Segments label={t('Interface size')} value={scale} items={SCALES.map((percent) => ({ value: percent, label: `${percent}%` }))} onPick={chooseScale} />}
    />
  )
}

const MOTIONS: [Motion, string][] = [
  ['system', t('Like the system')],
  ['less', t('Reduced')],
  ['none', t('Off')],
]

const RESTORES: Record<Restore, string> = { all: t('Everything'), model: t('Model, LoRAs and settings'), nothing: t('Nothing') }

/** What of the last session a start brings back. */
function SessionChoice() {
  const [what, setWhat] = useState(storedRestore)
  return (
    <Setting
      id="session"
      icon={History}
      title={t('Restore the last session')}
      about={what === 'all' ? t('The prompt, styles, LoRAs, ControlNet, Regional Prompter, reference images, generation settings and results open as you left them.') : what === 'model' ? t('Each start has the model, its LoRAs and the generation settings as you left them, without the prompt and results. After a recipe its own words and Hires fix come back too. The pictures stay in the library.') : t('Each start is empty, with the usual settings. The pictures stay in the library.')}
      control={
        <Select
          label={t('Restore the last session')}
          className="w-64"
          value={what}
          items={(Object.keys(RESTORES) as Restore[]).map((value) => ({ value, label: RESTORES[value] }))}
          onValueChange={(value) => {
            const next = value as Restore
            setWhat(next)
            const { request, options, pins, applied, finish } = useStore.getState()
            chooseRestore(next, request, options?.model, pins, { applied, finish })
          }}
        />
      }
    />
  )
}

/** The picture seen while it is made (lib/livePicture.ts). */
function LiveChoice() {
  const [live, setLive] = useState(storedLive)
  // The other way to see a picture early stands beside it: the same switch as in the generation settings.
  const early = useStore((state) => state.early)
  const canEarly = useStore((state) => !!state.options?.early?.length)
  return (
    <div data-setting="live" className="flex flex-col gap-1.5 rounded-lg">
      <Setting
        icon={Eye}
        title={t('Show each step on the tile')}
        hint={t('The steps come from the model itself and do not slow the generation down.')}
        about={t('The picture is seen from its first steps on, so a bad one can be skipped early.')}
        control={
          <Switch
            aria-label={t('Show each step on the tile')}
            checked={live}
            onCheckedChange={(on) => {
              setLive(on)
              chooseLive(on)
            }}
          />
        }
      />
      {canEarly && (
        <Setting
          icon={Images}
          title={t('Show pictures at halfway')}
          about={t('The whole batch is shown unfinished at half of its steps, then completed. The first look comes sooner, the finished pictures come later.')}
          control={<Switch aria-label={t('Show pictures at halfway')} checked={early} onCheckedChange={(on) => useStore.getState().setEarly(on)} />}
        />
      )}
    </div>
  )
}

/** How much the page moves: panels opening, tiles lifting, the lines that run while work goes on. */
function MotionChoice() {
  const [motion, setMotion] = useState<Motion>(storedMotion)
  return (
    <Setting
      id="motion"
      icon={Activity}
      title={t('Interface animation')}
      hint={t('Like the system follows the system\'s reduced motion setting. Reduced keeps short transitions and stops automatic animation. Off stops all of it.')}
      control={
        <Segments
          label={t('Interface animation')}
          value={motion}
          items={MOTIONS.map(([value, label]) => ({ value, label }))}
          onPick={(next) => {
            setMotion(next)
            chooseMotion(next)
          }}
        />
      }
    />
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

/** The station a start of the program opens on: kept in the layout (`setup.start`), its only place. */
function OpensChoice() {
  const setup = useStore((state) => state.options?.setup)
  const canMerge = useStore((state) => !!state.options?.merge?.can)
  const named = names()
  // Fix and Letter open for a picture: a start has none to give them.
  const starts = arranged('stations', setup).filter((part) => !part.hidden && part.id !== 'fix' && part.id !== 'letter' && (part.id !== 'merge' || canMerge)).map((part) => part.id)
  return (
    <Setting
      id="opens"
      icon={DoorOpen}
      title={t('Opens on')}
      about={t('The station shown at startup')}
      control={
        <Select
          label={t('Opens on')}
          className="w-64"
          value={startOf(setup)}
          options={[...starts, START_LAST]}
          renderOption={(option) => (option === START_LAST ? t('The last one open') : (named[option]?.[0] ?? option))}
          onValueChange={(value) => {
            const next = { ...(setup ?? { kind: 'nyxdiffusion-setup' as const, version: 1, name: '', note: '', known: [], places: {} }) }
            if (value === START_USUAL) delete next.start
            else next.start = value
            void useStore.getState().setSetup(next)
          }}
        />
      }
    />
  )
}

/** The app's own start page: how it shows the steps of a start, and what runs along its line. */
function StartChoice() {
  const [splash, setSplash] = useState<Splash>(storedSplash)
  const [figure, setFigure] = useState<Figure>(storedFigure)
  const [played, setPlayed] = useState(0)
  return (
    <Setting
      id="start"
      icon={Play}
      title={t('Start screen')}
      hint={t('How the app shows the engine starting, from its next start. With reduced animation the light stands still.')}
      control={
        <Button variant="ghost" size="sm" onClick={() => setPlayed(played + 1)}>
          <Play aria-hidden />
          {t('Preview the start screen')}
        </Button>
      }
    >
      <div role="radiogroup" aria-label={t('Start screen')} className="grid max-w-4xl gap-3" style={TILES}>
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
      <div className="flex flex-wrap items-center gap-3">
        <h4 className="text-xs text-muted-foreground">{t('Progress effect')}</h4>
        <Segments
          label={t('Progress effect')}
          value={figure}
          items={FIGURES.map(([value, label]) => ({ value, label }))}
          onPick={(next) => {
            setFigure(next)
            chooseFigure(next)
          }}
        />
      </div>
    </Setting>
  )
}

/** The newcomer's tour once more, from its first step; nothing on the page is reset by it. */
function TourChoice() {
  return (
    <Setting
      id="tour"
      icon={Footprints}
      title={t('First picture, step by step')}
      about={t('Hints beside the buttons, from a model to a saved file. Your prompt, models and pictures stay as they are.')}
      control={<Button variant="outline" onClick={() => beginTour()}>{t('Go through it again')}</Button>}
    />
  )
}

/** How the page looks: its language, its theme, how much it moves and how the app's start looks. */
export function LookSection() {
  return (
    <div className="flex flex-col gap-1.5">
      <LanguageChoice />
      <ThemeChoice />
      <AccentChoice />
      <ScaleChoice />
      <MotionChoice />
      <LiveChoice />
      <OpensChoice />
      <SessionChoice />
      <StartChoice />
      <TourChoice />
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
