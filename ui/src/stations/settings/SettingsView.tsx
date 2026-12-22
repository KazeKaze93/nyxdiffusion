import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Lock } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Select, Switch } from '@/components/ui/controls'
import { FIELD, Labeled } from '@/components/Sheet'
import { FIX_TOOLS, TOOL_GROUPS } from '@/components/FixPalette'
import { STATIONS } from '@/components/Rail'
import { PinButton, StationSign, UNAVAILABLE_WORDS } from '@/components/AddonFolder'
import { folderRows } from '@/lib/addonStations'
import { DISABLED } from '@/components/Shell'
import { FIXED, STATION_GROUP, TOOL_GROUP, arranged, columnsOf, moved, pinned, usual, withColumns, type Arranged, type Group, type PlaceName, type StationId, type ToolId } from '@/lib/layout'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { SavedSetup } from '@/types'
import { DeveloperSection } from './DeveloperSection'
import { FontsSection } from './FontsSection'
import { LookSection } from './LookSection'
import { ModelsSection } from './ModelsSection'
import { SoundsSection } from './SoundsSection'
import { StorageSection } from './StorageSection'
import { TagsSection } from './TagsSection'
import { UpdatesSection, desktopInvoke } from './UpdatesSection'
import { t } from '@/lib/i18n'

type Section = 'look' | 'stations' | 'fixTools' | 'request' | 'compose' | 'fixPanel' | 'setups' | 'tags' | 'fonts' | 'sounds' | 'models' | 'storage' | 'updates' | 'developer'

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60'
const ARROW =
  'flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:text-disabled-foreground'

/** The names of the parts, as the top bar says them. */
/** The name and the line of every part: the stations and the tools of Fix as the rail and the palette
 * name them, then the fields and blocks. */
const names = (): Record<string, [string, string]> => ({
  ...Object.fromEntries(Object.entries(STATIONS).map(([id, entry]) => [id, [entry.label, entry.hint]])),
  ...Object.fromEntries(Object.entries(FIX_TOOLS).map(([id, entry]) => [id, [entry.label, entry.hint]])),
  words: [t('Prompt'), t('What the pictures should show')],
  loras: [t('LoRAs'), t('The LoRAs in use, with their weights')],
  negative: [t('Negative prompt'), t('What the pictures should not show')],
  model: [t('Checkpoint'), t('The checkpoint, and a second one for the last steps')],
  vae: ['VAE', t('The VAE the pictures are decoded with')],
  width: [t('Width'), ''],
  height: [t('Height'), ''],
  steps: [t('Steps'), ''],
  cfg: ['CFG', ''],
  shift: [t('Shift (empty: the model’s)'), t('Anima and Z-Image')],
  prediction: [t('Prediction'), t('SD 1.5 and SDXL checkpoints whose file does not say')],
  sampler: [t('Sampler'), ''],
  scheduler: [t('Schedule'), ''],
  seed: [t('Seed (-1: random)'), ''],
  clipSkip: [t('Clip skip (0: the model’s)'), ''],
  count: [t('Pictures'), t('How many pictures one press of Generate makes')],
  batch: [t('Batch size'), t('Only where the engine can make several in one pass')],
  early: [t('Show pictures at halfway'), t('Only where the engine can')],
  turbo: [t('Turbo (TensorRT)'), t('Only where the engine has it')],
  transparent: [t('Transparent background'), t('Only where LayerDiffuse is on disk')],
  seamless: [t('Seamless tile'), t('Textures and patterns; SD 1.5 and SDXL checkpoints')],
  likeness: [t('More like this: how different'), ''],
  sampling: [t('Sampling options'), t('FreeU, PAG, DeepCache and the rest')],
  cards: [t('Chosen styles, in prompt order'), t('With the styles of each region')],
  references: [t('Reference images'), t('The reference images in use')],
  guides: [t('ControlNet'), t('Pose, depth, outline and the rest the pictures follow')],
  regions: [t('Regional Prompter'), t('The frame split into regions, each with its own prompt')],
  prompt: [t('Full prompt'), t('The prompt and the styles put together, each tag once')],
  held: [t('Full negative prompt'), t('The full negative prompt, and the tags left out of it')],
  tool: [t('Tool'), t('What the chosen tool adds to the picture: bones, a model or a mask')],
  guide: [t('ControlNet'), t('Depth, skeleton or outline from the same marks')],
  draft: [t('Draft'), t('Colour, roundness and light of what is drawn')],
  strength: [t('Strength'), t('How much the model redraws each kind of fix')],
  run: [t('Model pass'), t('Prompt, steps, seed and sampler of the fix')],
})

/** The parts of one place: shown or hidden, one step up or down. */
function PartList({ place, parts, only, absent }: { place: PlaceName; parts: Arranged[]; only?: (id: string) => boolean; absent?: (id: string) => boolean }) {
  const arrange = useStore((state) => state.arrange)
  const named = names()
  const listed = parts.filter((part) => (!only || only(part.id)) && !absent?.(part.id))
  return (
    <ul className="divide-y rounded-[6px] border bg-card">
      {listed.map((part) => {
        const [label, hint] = named[part.id] ?? [part.id, '']
        const fixed = FIXED[place].includes(part.id)
        const still = pinned(place, part.id)
        const up = moved(place, parts, part.id, -1, absent)
        const down = moved(place, parts, part.id, 1, absent)
        return (
          <li key={part.id} className="flex items-center gap-3 px-3 py-2" data-part={part.id}>
            {fixed ? (
              <Lock className="size-4 shrink-0 text-muted-foreground" aria-label={t('Always shown')} />
            ) : (
              <Switch
                checked={!part.hidden}
                aria-label={t('Show {0}', label)}
                onCheckedChange={(on) => void arrange(place, parts.map((other) => (other.id === part.id ? { ...other, hidden: !on } : other)))}
              />
            )}
            <span className="min-w-0 flex-1">
              <span className={cn('block text-sm', part.hidden && 'text-muted-foreground')}>{label}</span>
              <span className="block truncate text-xs text-muted-foreground" title={hint}>
                {hint}
              </span>
            </span>
            {!still && (
              <span className="flex shrink-0">
                <button type="button" className={ARROW} aria-label={t('Move {0} up', label)} disabled={up === parts} onClick={() => void arrange(place, up)}>
                  <ChevronUp className="size-4" aria-hidden />
                </button>
                <button type="button" className={ARROW} aria-label={t('Move {0} down', label)} disabled={down === parts} onClick={() => void arrange(place, down)}>
                  <ChevronDown className="size-4" aria-hidden />
                </button>
              </span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function StationsSection() {
  const setup = useStore((state) => state.options?.setup)
  const canMerge = useStore((state) => !!state.options?.merge?.can)
  const hasSounds = useStore((state) => (state.options?.audio?.models.length ?? 0) > 0)
  const hasShapes = useStore((state) => (state.options?.mesh?.models.length ?? 0) > 0)
  const setSetup = useStore((state) => state.setSetup)
  const parts = arranged('stations', setup)
  const named = names()
  const groups: [Group, string, string][] = [
    ['path', t('The path a picture goes through'), t('Always in this order. Generate and Fix stay: every way back leads to them.')],
    ['beside', t('Beside the path'), ''],
    ['side', t('What is kept'), ''],
  ]
  const starts = parts.filter((part) => !part.hidden && part.id !== 'fix' && part.id !== 'letter').map((part) => part.id)
  const start = setup?.start && starts.includes(setup.start) ? setup.start : 'last'
  return (
    <div className="flex flex-col gap-5">
      {groups.map(([group, title, hint]) => (
        <section key={group} className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{title}</h3>
          {hint && <p className="-mt-1 text-xs text-muted-foreground">{hint}</p>}
          <PartList
            place="stations"
            parts={parts}
            only={(id) => STATION_GROUP[id as StationId] === group}
            absent={(id) => (id === 'merge' && !canMerge) || (id === 'audio' && !hasSounds) || (id === 'mesh' && !hasShapes)}
          />
        </section>
      ))}
      <Labeled label={t('Open on')} hint={t('The station the page shows when it opens')}>
        {(id) => (
          <Select
            id={id}
            className="w-64"
            value={start}
            options={['last', ...starts]}
            renderOption={(option) => (option === 'last' ? t('The one it was left on') : named[option]?.[0] ?? option)}
            onValueChange={(value) => {
              const base = setup ?? { kind: 'nyxdiffusion-setup' as const, version: 1, name: '', note: '', known: [], places: {} }
              const next = { ...base }
              if (value === 'last') delete next.start
              else next.start = value
              void setSetup(next)
            }}
          />
        )}
      </Labeled>
      <AddonStationsPart />
    </div>
  )
}

/** The stations of add-ons: each pinned to the rail or not, the pinned ones in their order. */
function AddonStationsPart() {
  const all = useStore((state) => state.allStations)
  const pins = useStore((state) => state.options?.setup?.addonPins)
  const station = useStore((state) => state.station)
  const movePin = useStore((state) => state.movePin)
  const rows = folderRows(all, pins ?? [], station)
  // In the pins' order, those that cannot be opened among them; then the others by name.
  const pinnedRows = (pins ?? []).map((pin) => [...rows.pinned, ...rows.unavailable].find((row) => row.addon === pin.addon && row.name === pin.name)!).filter(Boolean)
  const listed = [...pinnedRows, ...rows.other]
  return (
    <section className="flex flex-col gap-2" data-part-group="addon-stations">
      <h3 className="text-sm font-medium">{t('Add-on stations')}</h3>
      <p className="-mt-1 text-xs text-muted-foreground">{t('Pin the stations you use often. Move pinned stations up or down to change their order in the rail.')}</p>
      {listed.length === 0 ? (
        <p className="rounded-[6px] border bg-card px-3 py-2 text-xs text-muted-foreground">{t('No add-on stations yet.')}</p>
      ) : (
        <ul className="divide-y rounded-[6px] border bg-card">
          {listed.map((row, index) => (
            <li key={row.key} className="flex items-center gap-3 px-3 py-2" data-station={row.key}>
              <PinButton row={row} size="bar" />
              <StationSign icon={row.icon} className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className={cn('block text-sm', row.unavailable && 'text-muted-foreground')}>{row.label}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {t('From {0}', row.addonName)}
                  {row.unavailable && ` · ${UNAVAILABLE_WORDS[row.unavailable]}`}
                </span>
              </span>
              {row.pinned && (
                <span className="flex shrink-0">
                  <button type="button" className={ARROW} aria-label={t('Move {0} up', row.label)} disabled={index === 0} onClick={() => void movePin(row.key, -1)}>
                    <ChevronUp className="size-4" aria-hidden />
                  </button>
                  <button type="button" className={ARROW} aria-label={t('Move {0} down', row.label)} disabled={index === pinnedRows.length - 1} onClick={() => void movePin(row.key, 1)}>
                    <ChevronDown className="size-4" aria-hidden />
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function ToolsSection() {
  const setup = useStore((state) => state.options?.setup)
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">{t('The tools of Fix, in their three groups at the left of the picture. A tool moves inside its group; a hidden tool is not offered; Fix opens on the first one shown.')}</p>
      {TOOL_GROUPS.map(([group, caption]) => (
        <section key={group} className="mt-3 flex flex-col gap-2">
          <h3 className="text-sm font-medium">{caption}</h3>
          <PartList place="fixTools" parts={arranged('fixTools', setup)} only={(id) => TOOL_GROUP[id as ToolId] === group} />
        </section>
      ))}
    </div>
  )
}

function RequestSection() {
  const setup = useStore((state) => state.options?.setup)
  const setSetup = useStore((state) => state.setSetup)
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">
        {t('The generation settings. Hidden fields keep their values and are still used; when one of them changes the pictures, a mark over the Generate button says so.')}</p>
      <Labeled label={t('Numbers and lists')} hint={t('Size, steps, CFG, sampler, seed and the rest: side by side, or one under another')}>
        {(id) => (
          <Select
            id={id}
            className="w-64"
            value={String(columnsOf('request', setup))}
            options={['2', '1']}
            renderOption={(option) => (option === '2' ? t('Two columns') : t('One column'))}
            onValueChange={(value) => void setSetup(withColumns(setup, 'request', value === '1' ? 1 : 2))}
          />
        )}
      </Labeled>
      <PartList place="request" parts={arranged('request', setup)} />
    </div>
  )
}

function PanelSection({ place, about }: { place: 'compose' | 'fixPanel'; about: string }) {
  const setup = useStore((state) => state.options?.setup)
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">{about}</p>
      <PartList place={place} parts={arranged(place, setup)} />
    </div>
  )
}

function SetupCard({ setup }: { setup: SavedSetup }) {
  const { useSetup, renameSetup, deleteSetup } = useStore.getState()
  const [name, setName] = useState(setup.name)
  const [sure, setSure] = useState(false)
  return (
    <li className="flex flex-col gap-2 rounded-[6px] border bg-card p-3" data-setup={setup.name}>
      <div className="flex items-center gap-2">
        <input
          className={cn(FIELD, 'h-8 min-w-0 flex-1')}
          aria-label={t('Name')}
          value={name}
          maxLength={80}
          disabled={!!setup.addon}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => name.trim() && name !== setup.name && void renameSetup(setup.id, name.trim(), setup.note)}
        />
        {setup.addon && <span className="shrink-0 text-xs text-muted-foreground">{t('from {0}', setup.addon)}</span>}
      </div>
      {setup.note && <p className="text-xs text-muted-foreground">{setup.note}</p>}
      <div className="flex gap-2">
        <Button className="h-8" onClick={() => void useSetup(setup.id)}>
          {t('Use')}</Button>
        <Button variant="outline" className="h-8" asChild>
          <a href={api.setupFileUrl(setup.id)} download>
            {t('Save as a file')}</a>
        </Button>
        {!setup.addon &&
          (sure ? (
            <Button variant="outline" className="h-8 border-destructive text-destructive" onClick={() => void deleteSetup(setup.id)}>
              {t('Delete for good')}</Button>
          ) : (
            <Button variant="outline" className="h-8" onClick={() => setSure(true)}>
              {t('Delete')}</Button>
          ))}
      </div>
    </li>
  )
}

function SetupsSection() {
  const setup = useStore((state) => state.options?.setup)
  const saved = useStore((state) => state.savedSetups)
  const { saveSetup, importSetup, setSetup } = useStore.getState()
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => {
    void useStore.getState().loadSetups()
  }, [])
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('The page now')}</h3>
        <p className="text-xs text-muted-foreground">
          {usual(setup) ? t('Laid out as it always is.') : t('Custom layout.')}</p>
        <Button variant="outline" className={cn('h-8 w-fit', DISABLED)} disabled={usual(setup)} onClick={() => void setSetup(null)}>
          {t('Back to the usual layout')}</Button>
      </section>
      <section className="flex max-w-md flex-col gap-2">
        <h3 className="text-sm font-medium">{t('Keep this layout')}</h3>
        <Labeled label={t('Name')}>
          {(id) => <input id={id} className={FIELD} value={name} maxLength={80} placeholder={t('e.g. {0}', t('My layout'))} onChange={(event) => setName(event.target.value)} />}
        </Labeled>
        <Labeled label={t('Note')} hint={t('For whoever opens the setup: what it is for')}>
          {(id) => <textarea id={id} rows={2} className={AREA} value={note} maxLength={600} onChange={(event) => setNote(event.target.value)} />}
        </Labeled>
        <Button
          className={cn('h-8 w-fit', DISABLED)}
          disabled={!name.trim()}
          onClick={() => {
            void saveSetup(name.trim(), note.trim())
            setName('')
            setNote('')
          }}
        >
          {t('Keep as a setup')}</Button>
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('Kept setups')}</h3>
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(event) => {
            const picked = event.target.files?.[0]
            if (picked) void importSetup(picked)
            event.target.value = ''
          }}
        />
        <div className="flex items-center gap-3">
          <Button variant="outline" className="h-8" onClick={() => file.current?.click()}>
            {t('Open a setup file')}</Button>
          <span className="text-xs text-muted-foreground">
            {t('Or drop a')}{' '}<code>.nyxd-setup.json</code>{' '}{t('file anywhere on the page.')}</span>
        </div>
        {saved.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('None yet.')}</p>
        ) : (
          <ul className="grid max-w-3xl gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))' }}>
            {saved.map((one) => (
              <SetupCard key={`${one.id}:${one.name}`} setup={one} />
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

/** The page's settings: how it is laid out, and setups to keep and hand to others. */
export function SettingsView() {
  const [section, setSection] = useState<Section>(() => (useStore.getState().settingsAsk as Section) || 'look')
  useEffect(() => useStore.setState({ settingsAsk: '' }), [])
  const sections: [Section, string][] = [
    ['look', t('Look')],
    ['stations', t('Stations')],
    ['fixTools', t('Fix tools')],
    ['request', t('Request form')],
    ['compose', t('Generate panel')],
    ['fixPanel', t('Fix panel')],
    ['setups', t('Setups')],
    ['models', t('Optional models')],
    ['storage', t('Storage')],
    ['tags', t('Tag suggestions')],
    ['fonts', t('Fonts')],
    ['sounds', t('Sounds')],
    // Only in the desktop app's window: a browser tab has nothing to update.
    ...(desktopInvoke() ? [['updates', t('Updates')] as [Section, string]] : []),
    ['developer', t('Developer')],
  ]
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <nav aria-label={t('Settings')} className="flex w-52 shrink-0 flex-col gap-0.5 border-r bg-card p-2">
        <h2 className="px-2 pb-2 pt-1 text-sm font-semibold">{t('Settings')}</h2>
        {sections.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-current={section === id ? 'page' : undefined}
            onClick={() => setSection(id)}
            className={cn(
              'flex h-8 items-center rounded-md px-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
              section === id ? 'bg-secondary font-semibold text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            {label}
          </button>
        ))}
      </nav>
      <main className="scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto px-6 pb-6 pt-4">
        <div key={section} className="nx-show max-w-2xl">
          {section === 'look' ? <LookSection /> : section === 'stations' ? <StationsSection /> : section === 'fixTools' ? <ToolsSection /> : section === 'request' ? (
            <RequestSection />
          ) : section === 'compose' ? (
            <PanelSection
              place="compose"
              about={t('The blocks in the right column of Generate. Hidden blocks keep their settings and are still used; the column shows which active blocks are hidden.')}
            />
          ) : section === 'fixPanel' ? (
            <PanelSection place="fixPanel" about={t('The sections of the panel of Anatomy in Fix. A hidden section keeps its values, and the fix is made with them.')} />
          ) : section === 'tags' ? (
            <TagsSection />
          ) : section === 'fonts' ? (
            <FontsSection />
          ) : section === 'models' ? (
            <ModelsSection />
          ) : section === 'storage' ? (
            <StorageSection />
          ) : section === 'sounds' ? (
            <SoundsSection />
          ) : section === 'updates' ? (
            <UpdatesSection />
          ) : section === 'developer' ? (
            <DeveloperSection />
          ) : (
            <SetupsSection />
          )}
        </div>
      </main>
    </div>
  )
}
