/** The stations of add-ons in the rail: one folder of them all, and those pinned beside it.
 *
 * Every station of an add-on that is installed is a row of the folder's list. Those that can be
 * opened (the add-on on, trusted, with no problem) are pinned or not; a pin is the setup's
 * (`addonPins`, nyxdiffusion/setups.py), kept by the add-on's id and the station's name, with
 * the words it had, so that a pin whose add-on is off, waits for trust or is not installed here
 * still shows, as unavailable, and comes back when its station does. */
import type { Addon, AddonPin, AddonStation, Setup } from '@/types'
import { SETUP_MARK, SETUP_VERSION } from '@/lib/layout'

/** Why a station cannot be opened: its add-on is off, its code changed since it was trusted, it
 * cannot be read, or it is not installed here. */
export type Unavailable = 'off' | 'trust' | 'problem' | 'missing'

export interface StationRow {
  key: `station:${string}`
  addon: string
  name: string
  label: string
  description: string
  icon: string
  addonName: string
  /** null: it can be opened. */
  unavailable: Unavailable | null
  pinned: boolean
}

/** From this many rows on, the list has a field to find a station in. */
export const FIND_FROM = 8

export const stationKey = (addon: string, name: string): `station:${string}` => `station:${addon}:${name}`

/** Why the stations of an add-on cannot be opened, or null. */
export const whyNot = (addon: Addon): Unavailable | null => (!addon.on ? 'off' : addon.problem ? 'problem' : addon.code && !addon.trusted ? 'trust' : null)

/** Every station of every add-on installed, with why it cannot be opened. */
/** A station of an add-on installed, with why it cannot be opened (null: it can). */
export type KnownStation = AddonStation & { unavailable: Unavailable | null }

export const everyStation = (addons: Addon[]): KnownStation[] =>
  addons.flatMap((addon) =>
    (addon.stations ?? []).map((station) => ({
      ...station,
      key: stationKey(addon.id, station.name),
      addon: addon.id,
      addonName: addon.name,
      unavailable: whyNot(addon),
    })),
  )

const byWords = (a: StationRow, b: StationRow) =>
  a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }) ||
  a.addonName.localeCompare(b.addonName, undefined, { sensitivity: 'base' }) ||
  a.key.localeCompare(b.key)

/** The rows of the folder: the pinned ones that can be opened, in the pins' order; the others
 * that can be opened, by their names; and the unavailable ones, pinned or on the page now. */
export function folderRows(
  stations: KnownStation[],
  pins: AddonPin[],
  current: string,
): { pinned: StationRow[]; other: StationRow[]; unavailable: StationRow[] } {
  const pinnedKeys = pins.map((pin) => stationKey(pin.addon, pin.name))
  const row = (station: KnownStation): StationRow => ({
    key: station.key,
    addon: station.addon,
    name: station.name,
    label: station.label,
    description: station.description,
    icon: station.icon,
    addonName: station.addonName,
    unavailable: station.unavailable,
    pinned: pinnedKeys.includes(station.key),
  })
  const rows = stations.map(row)
  const found = (key: string) => rows.find((one) => one.key === key)
  const pinned: StationRow[] = []
  const unavailable: StationRow[] = []
  pins.forEach((pin) => {
    const key = stationKey(pin.addon, pin.name)
    const known = found(key)
    if (known && !known.unavailable) pinned.push(known)
    else
      unavailable.push(
        known ?? { key, addon: pin.addon, name: pin.name, label: pin.label || pin.name, description: '', icon: '', addonName: pin.from || pin.addon, unavailable: 'missing', pinned: true },
      )
  })
  const here = found(current)
  if (here?.unavailable && !here.pinned) unavailable.push(here)
  const other = rows.filter((one) => !one.unavailable && !one.pinned).sort(byWords)
  return { pinned, other, unavailable }
}

/** Whether a row is one of those asked for: its name, what it does or its add-on's name holds the words. */
export const matches = (row: StationRow, query: string) => {
  const words = query.trim().toLocaleLowerCase()
  return !words || [row.label, row.description, row.addonName].some((text) => text.toLocaleLowerCase().includes(words))
}

const base = (setup: Setup | null | undefined): Setup => setup ?? { kind: SETUP_MARK, version: SETUP_VERSION, name: '', note: '', known: [], places: {} }

/** The setup with a station pinned (last) or not. */
export function withPin(setup: Setup | null | undefined, row: Pick<StationRow, 'addon' | 'name' | 'label' | 'addonName'>, on: boolean): Setup {
  const pins = (setup?.addonPins ?? []).filter((pin) => pin.addon !== row.addon || pin.name !== row.name)
  if (on) pins.push({ addon: row.addon, name: row.name, label: row.label.slice(0, 40), from: row.addonName.slice(0, 80) })
  return { ...base(setup), addonPins: pins }
}

/** The setup with a pin moved one step up or down; as it was when it cannot move. */
export function movedPin(setup: Setup | null | undefined, key: string, step: -1 | 1): Setup {
  const pins = [...(setup?.addonPins ?? [])]
  const from = pins.findIndex((pin) => stationKey(pin.addon, pin.name) === key)
  const to = from + step
  if (from < 0 || to < 0 || to >= pins.length) return base(setup)
  ;[pins[from], pins[to]] = [pins[to], pins[from]]
  return { ...base(setup), addonPins: pins }
}
