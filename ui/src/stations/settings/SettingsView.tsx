import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Download, Eye, EyeOff, GripVertical, Pin, Search } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/controls'
import { FIELD, Labeled } from '@/components/Sheet'
import { TOOL_GROUPS } from '@/components/FixPalette'
import { useFaceMissing } from '@/components/KitInstall'
import { PinButton, StationSign, UNAVAILABLE_WORDS } from '@/components/AddonFolder'
import { folderRows } from '@/lib/addonStations'
import { DISABLED } from '@/components/Shell'
import { FIXED, LAYOUTS, REQUEST_PRESETS, STATION_GROUP, TOOL_GROUP, arranged, columnsOf, layoutOf, moved, movedTo, pinned, requestPreset, usual, withColumns, type Arranged, type Group, type LayoutName, type PlaceName, type RequestPreset, type StationId, type ToolId } from '@/lib/layout'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { SavedSetup } from '@/types'
import { DeveloperSection } from './DeveloperSection'
import { FontsSection } from './FontsSection'
import { LookSection } from './LookSection'
import { ModelsSection } from './ModelsSection'
import { names } from './names'
import { MiniWindow, PlacePreview } from './Preview'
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

/** What is dragged now: a row of one list may be let go only on a row of its own group. */
let dragged: { place: PlaceName; id: string } | null = null

/** The parts of one place: shown or hidden, dragged by the handle or moved a step by the arrows. */
function PartList({ place, parts, only, absent, waits }: { place: PlaceName; parts: Arranged[]; only?: (id: string) => boolean; absent?: (id: string) => boolean; waits?: (id: string) => boolean }) {
  const arrange = useStore((state) => state.arrange)
  const [over, setOver] = useState('')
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
        const Shown = part.hidden ? EyeOff : Eye
        const takes = () => (dragged?.place === place ? movedTo(place, parts, dragged.id, part.id) : parts)
        return (
          <li
            key={part.id}
            className={cn('flex items-center gap-2 px-2 py-1.5', over === part.id && 'bg-accent')}
            data-part={part.id}
            onDragOver={(event) => {
              if (takes() === parts) return
              event.preventDefault()
              if (over !== part.id) setOver(part.id)
            }}
            onDragLeave={() => setOver('')}
            onDrop={(event) => {
              const next = takes()
              setOver('')
              if (next === parts) return
              event.preventDefault()
              void arrange(place, next)
            }}
          >
            {still ? (
              <span className="w-4 shrink-0" />
            ) : (
              <span
                draggable
                aria-hidden
                title={t('Drag to change the order')}
                className="shrink-0 cursor-grab text-faint hover:text-foreground"
                onDragStart={(event) => {
                  dragged = { place, id: part.id }
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', label)
                  const row = event.currentTarget.closest('li')
                  if (row) event.dataTransfer.setDragImage(row, 10, 10)
                }}
                onDragEnd={() => {
                  dragged = null
                  setOver('')
                }}
              >
                <GripVertical className="size-4" />
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className={cn('flex items-center gap-1.5 text-sm', part.hidden && 'text-muted-foreground')}>
                <span className="truncate">{label}</span>
                {waits?.(part.id) && (
                  <span className="flex shrink-0 items-center gap-1 rounded border px-1.5 text-2xs text-muted-foreground">
                    <Download className="size-3" aria-hidden />
                    {t('Needs a model')}
                  </span>
                )}
              </span>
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
            {fixed ? (
              <span className="flex size-7 shrink-0 items-center justify-center" title={t('Always shown')}>
                <Pin className="size-4 text-faint" role="img" aria-label={t('Always shown')} />
              </span>
            ) : (
              <button
                type="button"
                role="switch"
                aria-checked={!part.hidden}
                aria-label={t('Show {0}', label)}
                title={part.hidden ? t('Hidden') : t('Shown')}
                className={cn(ARROW, 'shrink-0', !part.hidden && 'text-foreground')}
                onClick={() => void arrange(place, parts.map((other) => (other.id === part.id ? { ...other, hidden: !part.hidden } : other)))}
              >
                <Shown className="size-4" aria-hidden />
              </button>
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
    ['path', t('Main stations'), ''],
    ['beside', t('More tools'), ''],
    ['side', t('Library and management'), ''],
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
  const arrange = useStore((state) => state.arrange)
  const noColour = useStore((state) => state.options?.colour_models?.length === 0)
  const noInstruct = useStore((state) => state.options?.instruct?.models.length === 0)
  const noFace = !!useFaceMissing()
  const waits = (id: string) => (id === 'colour' && noColour) || (id === 'instruct' && noInstruct) || (id === 'face' && noFace)
  const parts = arranged('fixTools', setup)
  const idle = parts.filter((part) => waits(part.id) && !part.hidden)
  return (
    <div className="flex flex-col gap-2">
      {idle.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>{t('{0} {0|tool needs|tools need} a model that is not installed.', idle.length)}</span>
          <Button variant="outline" className="h-7 px-2 text-xs" onClick={() => useStore.getState().showSettings('models')}>
            {t('Install')}</Button>
          <Button variant="ghost" className="h-7 px-2 text-xs" onClick={() => void arrange('fixTools', parts.map((part) => (waits(part.id) ? { ...part, hidden: true } : part)))}>
            {t('Hide them')}</Button>
        </div>
      )}
      {TOOL_GROUPS.map(([group, caption]) => (
        <section key={group} className="mt-2 flex flex-col gap-2">
          <h3 className="text-sm font-medium">{caption}</h3>
          <PartList place="fixTools" parts={parts} only={(id) => TOOL_GROUP[id as ToolId] === group} waits={waits} />
        </section>
      ))}
    </div>
  )
}

const PRESET_WORDS: Record<RequestPreset | 'custom', string> = { minimal: t('Minimal'), standard: t('Standard'), all: t('All'), custom: t('Custom') }

function RequestSection() {
  const setup = useStore((state) => state.options?.setup)
  const { setSetup, arrange } = useStore.getState()
  const parts = arranged('request', setup)
  const preset = requestPreset(setup)
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-4">
        <Labeled label={t('Fields shown')}>
          {(id) => (
            <Select
              id={id}
              className="w-48"
              value={preset}
              options={[...Object.keys(REQUEST_PRESETS), ...(preset === 'custom' ? ['custom'] : [])]}
              renderOption={(option) => PRESET_WORDS[option as RequestPreset]}
              onValueChange={(value) => {
                const hidden = REQUEST_PRESETS[value as RequestPreset]
                if (hidden) void arrange('request', parts.map((part) => ({ ...part, hidden: hidden.includes(part.id) })))
              }}
            />
          )}
        </Labeled>
        <Labeled label={t('Numbers and lists')} hint={t('Size, steps, CFG, sampler, seed and the rest: side by side, or one under another')}>
          {(id) => (
            <Select
              id={id}
              className="w-48"
              value={String(columnsOf('request', setup))}
              options={['2', '1']}
              renderOption={(option) => (option === '2' ? t('Two columns') : t('One column'))}
              onValueChange={(value) => void setSetup(withColumns(setup, 'request', value === '1' ? 1 : 2))}
            />
          )}
        </Labeled>
      </div>
      <p className="text-xs text-muted-foreground">{t('A hidden field keeps its value and is still used; the settings line says so.')}</p>
      <PartList place="request" parts={parts} />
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

const LAYOUT_WORDS: Record<LayoutName, [string, string]> = {
  standard: [t('Standard'), t('Every station and field')],
  minimal: [t('Minimal'), t('Generate, Fix and the library, few fields')],
  artist: [t('Artist'), t('Generation and Fix')],
  comics: [t('Comics'), t('Generation, Fix and Letter')],
  research: [t('Researcher'), t('X/Y/Z plot, statistics and merging')],
  video: [t('Video'), t('Opens on Video, sound beside it')],
}

/** Put a layout that comes with the app on the page; the one before can be had back. The pinned
 * stations of add-ons stay. */
export function takeLayout(name: LayoutName) {
  const { options, setSetup } = useStore.getState()
  const before = options?.setup ?? null
  const layout = LAYOUTS[name]
  const pins = before?.addonPins
  const next = pins?.length ? { ...(layout ?? { kind: 'nyxdiffusion-setup' as const, version: 1, name: '', note: '', known: [], places: {} }), addonPins: pins } : layout
  void setSetup(next).then(() => {
    const notice = t('Layout: {0}', LAYOUT_WORDS[name][0])
    useStore.setState({ notice, noticeUndo: { notice, run: () => void useStore.getState().setSetup(before) } })
  })
}

/** The layouts that come with the app, each drawn small. */
function BuiltInLayouts() {
  const setup = useStore((state) => state.options?.setup)
  const now = layoutOf(setup?.addonPins ? { ...setup, addonPins: undefined } : setup)
  return (
    <ul aria-label={t('Layouts of the app')} className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))' }}>
      {(Object.keys(LAYOUTS) as LayoutName[]).map((name) => (
        <li key={name}>
          <button
            type="button"
            aria-pressed={now === name}
            onClick={() => now !== name && takeLayout(name)}
            className={cn('flex w-full flex-col gap-1.5 rounded-lg border p-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60', now === name && 'border-primary')}
          >
            <MiniWindow setup={LAYOUTS[name]} />
            <span className="text-sm font-medium">{LAYOUT_WORDS[name][0]}</span>
            <span className="text-xs text-muted-foreground">{LAYOUT_WORDS[name][1]}</span>
          </button>
        </li>
      ))}
    </ul>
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
        <h3 className="text-sm font-medium">{t('Current layout')}</h3>
        <BuiltInLayouts />
        <div className="flex items-center gap-3">
          <Button variant="outline" className={cn('h-8 w-fit', DISABLED)} disabled={usual(setup)} onClick={() => void setSetup(null)}>
            {t('Restore the standard layout')}</Button>
          <span className="text-xs text-muted-foreground">{usual(setup) ? '' : t('Changed by hand or taken from a layout.')}</span>
        </div>
      </section>
      <section className="flex max-w-md flex-col gap-2">
        <h3 className="text-sm font-medium">{t('Save the current layout')}</h3>
        <Labeled label={t('Name')}>
          {(id) => <input id={id} className={FIELD} value={name} maxLength={80} placeholder={t('e.g. {0}', t('My layout'))} onChange={(event) => setName(event.target.value)} />}
        </Labeled>
        <Labeled label={t('Note')} hint={t('For whoever opens the layout: what it is for')}>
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
          {t('Save the layout')}</Button>
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('Saved layouts')}</h3>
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
            {t('Open a layout file')}</Button>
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

const FLASH = 'nx-found'

/** The page's settings: how it is laid out, and layouts to keep and hand to others. */
export function SettingsView() {
  const [section, setSection] = useState<Section>(() => (useStore.getState().settingsAsk as Section) || 'look')
  const ask = useStore((state) => state.settingsAsk)
  useEffect(() => {
    if (!ask) return
    setSection(ask as Section)
    useStore.setState({ settingsAsk: '' })
  }, [ask])
  const [words, setWords] = useState('')
  const [target, setTarget] = useState('')
  const setup = useStore((state) => state.options?.setup)
  const area = useRef<HTMLElement>(null)
  const groups: [string, [Section, string][]][] = [
    [t('General'), [
      ['look', t('Appearance')],
      ['sounds', t('Sounds')],
      // Only in the desktop app's window: a browser tab has nothing to update.
      ...(desktopInvoke() ? [['updates', t('Updates')] as [Section, string]] : []),
    ]],
    [t('Workspace'), [
      ['setups', t('Layouts')],
      ['stations', t('Stations')],
      ['fixTools', t('Fix tools')],
      ['request', t('Generation settings')],
      ['compose', t('Generate panel')],
      ['fixPanel', t('Anatomy panel')],
    ]],
    [t('Resources'), [
      ['models', t('Optional models')],
      ['tags', t('Tag suggestions')],
      ['fonts', t('Fonts')],
      ['storage', t('Storage')],
      ['developer', t('Developer')],
    ]],
  ]
  const sections = groups.flatMap(([, list]) => list)

  // Every setting by its name and its line, found by any word of either; its section's name counts.
  const asked = words.trim().toLowerCase()
  const named = names()
  const inside: [Section, string, string, string][] = [
    ...(['stations', 'fixTools', 'request', 'compose', 'fixPanel'] as const).flatMap((place) =>
      arranged(place, setup).map(({ id }): [Section, string, string, string] => [place, named[id]?.[0] ?? id, named[id]?.[1] ?? '', `[data-part="${id}"]`]),
    ),
    ['look', t('Language'), '', '[data-setting="language"]'],
    ['look', t('Theme'), `${t('Dark')} ${t('Light')}`, '[data-setting="theme"]'],
    ['look', t('Interface size'), '', '[data-setting="scale"]'],
    ['look', t('Interface animation'), '', '[data-setting="motion"]'],
    ['look', t('Start screen'), '', '[data-setting="start"]'],
    ['sounds', t('Volume'), '', ''],
    ['fonts', t('Google Fonts'), '', ''],
    ['tags', t('Danbooru’s tags'), '', ''],
  ]
  const found = asked
    ? [
        ...sections.filter(([, label]) => label.toLowerCase().includes(asked)).map(([id, label]): [Section, string, string, string] => [id, label, '', '']),
        ...inside.filter(([, label, hint]) => `${label} ${hint}`.toLowerCase().includes(asked)),
      ]
    : []

  // What was found is brought into sight and lit for a moment.
  useEffect(() => {
    if (!target) return
    const node = area.current?.querySelector(target)
    setTarget('')
    if (!node) return
    node.scrollIntoView({ block: 'center' })
    node.classList.add(FLASH)
    window.setTimeout(() => node.classList.remove(FLASH), 1600)
  }, [target, section])

  const place = (['stations', 'fixTools', 'request', 'compose', 'fixPanel'] as const).find((one) => one === section)
  const wide = section === 'setups' || section === 'fonts' || section === 'look'
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <nav aria-label={t('Settings')} className="scroll-thin flex w-56 shrink-0 flex-col gap-0.5 overflow-y-auto border-r bg-card p-2">
        <label className="relative mb-2 block">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input type="search" aria-label={t('Search settings')} placeholder={t('Search settings')} value={words} onChange={(event) => setWords(event.target.value)} className={cn(FIELD, 'h-8 pl-7')} />
        </label>
        {asked ? (
          found.length === 0 ? (
            <p role="status" className="px-2 text-xs text-muted-foreground">{t('Nothing found.')}</p>
          ) : (
            <ul aria-label={t('Found settings')} className="flex flex-col gap-0.5">
              {found.map(([id, label, , at], index) => (
                <li key={`${id}:${label}:${index}`}>
                  <button
                    type="button"
                    onClick={() => {
                      setSection(id)
                      setTarget(at)
                    }}
                    className="flex w-full flex-col rounded-md px-2 py-1 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
                  >
                    <span className="text-sm">{label}</span>
                    <span className="text-2xs text-muted-foreground">{sections.find(([one]) => one === id)?.[1]}</span>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : (
          groups.map(([caption, list]) => (
            <div key={caption} role="group" aria-label={caption} className="mb-2 flex flex-col gap-0.5">
              <span className="px-2 pb-1 text-2xs text-muted-foreground">{caption}</span>
              {list.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-current={section === id ? 'page' : undefined}
                  onClick={() => setSection(id)}
                  className={cn(
                    'relative flex h-8 items-center rounded-md px-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                    section === id ? 'bg-selected font-semibold text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          ))
        )}
      </nav>
      <main ref={area} className="scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto px-6 pb-6 pt-4">
        <div className="flex items-start gap-8">
          <div key={section} className={cn('nx-show min-w-0 flex-1', wide ? 'max-w-4xl' : 'max-w-2xl')}>
            {section === 'look' ? <LookSection /> : section === 'stations' ? <StationsSection /> : section === 'fixTools' ? <ToolsSection /> : section === 'request' ? (
              <RequestSection />
            ) : section === 'compose' ? (
              <PanelSection place="compose" about={t('A hidden block keeps what it holds and is still used; the panel says so.')} />
            ) : section === 'fixPanel' ? (
              <PanelSection place="fixPanel" about={t('The panel of Anatomy in Fix. A hidden section keeps its values and is still used.')} />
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
          {place && (
            <aside aria-label={t('Preview')} className="sticky top-0 hidden w-[340px] shrink-0 flex-col gap-2 min-[1180px]:flex">
              <h3 className="text-xs text-muted-foreground">{t('Preview')}</h3>
              <PlacePreview place={place} />
            </aside>
          )}
        </div>
      </main>
    </div>
  )
}
