/** How the page is laid out: the parts of each place that can be changed, in their usual
 * order, and how a setup (nyxdiffusion/setups.py) changes them.
 *
 * A place is a list of parts. A setup gives, for a place, the order of its parts and those
 * hidden. What a setup does not name keeps its usual place: a part added in a later version
 * is shown where it stands here, so a new feature is never hidden by a setup made before it.
 * Parts the setup names that are not here (taken away since) are left out. Some parts are
 * fixed: they are always shown, and a group of the stations (the path) keeps its order. */
import type { Setup } from '../types'

export const SETUP_MARK = 'nyxdiffusion-setup'
export const SETUP_VERSION = 1

export type PlaceName = 'stations' | 'fixTools' | 'request' | 'compose' | 'fixPanel'
export type StationId = 'compose' | 'fix' | 'compare' | 'letter' | 'video' | 'audio' | 'mesh' | 'library' | 'recipes' | 'stats' | 'civitai' | 'merge' | 'addons'
export type ToolId = 'anatomy' | 'text' | 'repaint' | 'extend' | 'redraw' | 'instruct' | 'light' | 'adjust' | 'frame' | 'motion' | 'warp' | 'pixel' | 'colour' | 'face' | 'retouch'

/** The groups of the top bar: the path a picture goes through, the stations beside it, and the
 * views of what is kept, at the right. A station moves only inside its group. */
export type Group = 'path' | 'beside' | 'side'
export const STATION_GROUP: Record<StationId, Group> = {
  compose: 'path', fix: 'path',
  compare: 'beside', letter: 'beside', video: 'beside', audio: 'beside', mesh: 'beside',
  library: 'side', recipes: 'side', stats: 'side', civitai: 'side', merge: 'side', addons: 'side',
}

/** The groups of the tools of Fix: what a model mends, what a model changes, what is done by
 * hand. A tool moves only inside its group. */
export type ToolGroup = 'mend' | 'change' | 'hand' | 'move'
export const TOOL_GROUP: Record<ToolId, ToolGroup> = {
  anatomy: 'mend', text: 'mend', repaint: 'mend', retouch: 'mend',
  extend: 'change', redraw: 'change', instruct: 'change', light: 'change', colour: 'change',
  adjust: 'hand', frame: 'hand', pixel: 'hand',
  motion: 'move', warp: 'move', face: 'move',
}
const TOOL_GROUPS: ToolGroup[] = ['mend', 'change', 'hand', 'move']

/** Every part of each place, in the usual order. */
export const PARTS: Record<PlaceName, readonly string[]> = {
  stations: ['compose', 'fix', 'compare', 'letter', 'video', 'audio', 'mesh', 'library', 'recipes', 'stats', 'civitai', 'merge', 'addons'] satisfies StationId[],
  fixTools: ['anatomy', 'text', 'repaint', 'retouch', 'extend', 'redraw', 'instruct', 'light', 'colour', 'adjust', 'frame', 'pixel', 'motion', 'warp', 'face'] satisfies ToolId[],
  compose: ['cards', 'loras', 'references', 'guides', 'regions', 'words', 'negative', 'prompt', 'held'],
  fixPanel: ['tool', 'guide', 'draft', 'strength', 'run'],
  request: ['model', 'vae', 'width', 'height', 'count', 'transparent', 'seamless', 'steps', 'cfg', 'sampler', 'scheduler', 'seed', 'shift', 'prediction', 'clipSkip', 'likeness', 'sampling', 'batch', 'early', 'turbo'],
}
/** The groups of the generation settings, in their order. A field moves only inside its group. */
export type RequestGroup = 'model' | 'picture' | 'sampling' | 'more' | 'speed'
export const REQUEST_GROUPS: readonly RequestGroup[] = ['model', 'picture', 'sampling', 'more', 'speed']
export const REQUEST_GROUP: Record<string, RequestGroup> = {
  model: 'model', vae: 'model',
  width: 'picture', height: 'picture', count: 'picture', transparent: 'picture', seamless: 'picture',
  steps: 'sampling', cfg: 'sampling', sampler: 'sampling', scheduler: 'sampling', seed: 'sampling', shift: 'sampling', prediction: 'sampling',
  clipSkip: 'more', likeness: 'more', sampling: 'more',
  batch: 'speed', early: 'speed', turbo: 'speed',
}
/** The fields short enough to stand two in a row, unless the setup says one column. */
export const REQUEST_HALF: readonly string[] = ['width', 'height', 'steps', 'cfg', 'sampler', 'scheduler', 'seed', 'shift', 'count', 'batch']
/** The parts that are always shown. Compose is where every way back leads; Fix is where a picture's
 * own buttons lead. */
export const FIXED: Record<PlaceName, readonly string[]> = { stations: ['compose', 'fix'], fixTools: [], request: ['model'], compose: ['cards'], fixPanel: ['tool'] }
/** Whether a part keeps its place: the path's stations go in the order a picture goes through
 * them. */
export const pinned = (place: PlaceName, id: string) =>
  (place === 'stations' && STATION_GROUP[id as StationId] === 'path') ||
  (place === 'compose' && id === 'cards') ||
  (place === 'fixPanel' && id === 'tool')

export interface Arranged {
  id: string
  hidden: boolean
}

/** The parts of a place as the setup has them: in its order, each new one in its usual place. */
export function arranged(place: PlaceName, setup: Setup | null | undefined): Arranged[] {
  const parts = PARTS[place]
  const given = setup?.places?.[place]
  const order = (given?.order ?? []).filter((id, index, all) => parts.includes(id) && all.indexOf(id) === index && !pinned(place, id))
  const hidden = new Set((given?.hidden ?? []).filter((id) => parts.includes(id) && !FIXED[place].includes(id)))
  // Those the setup does not order go after the part before them in the usual order.
  const result = [...order]
  parts.forEach((id, index) => {
    if (result.includes(id)) return
    const before = parts.slice(0, index).reverse().find((earlier) => result.includes(earlier))
    result.splice(before ? result.indexOf(before) + 1 : 0, 0, id)
  })
  // The path keeps its order whatever the setup says: its parts are put back in sequence.
  const path = parts.filter((id) => pinned(place, id))
  let next = 0
  let sequenced = result.map((id) => (pinned(place, id) ? path[next++] : id))
  // The tools of Fix stand in their groups, whatever order a setup made before them gives.
  if (place === 'fixTools') {
    const rank = (id: string) => TOOL_GROUPS.indexOf(TOOL_GROUP[id as ToolId])
    sequenced = sequenced.map((id, index) => ({ id, index })).sort((a, b) => rank(a.id) - rank(b.id) || a.index - b.index).map((entry) => entry.id)
  }
  // So do the generation settings.
  if (place === 'request') {
    const rank = (id: string) => REQUEST_GROUPS.indexOf(REQUEST_GROUP[id])
    sequenced = sequenced.map((id, index) => ({ id, index })).sort((a, b) => rank(a.id) - rank(b.id) || a.index - b.index).map((entry) => entry.id)
  }
  return sequenced.map((id) => ({ id, hidden: hidden.has(id) }))
}

/** The ids of a place that are shown, in order. */
export const shown = (place: PlaceName, setup: Setup | null | undefined) => arranged(place, setup).filter((part) => !part.hidden).map((part) => part.id)

/** A setup with one place as given: the order and the hidden ones, from a list of parts. Every
 * part the page has is written as known. */
export function withPlace(setup: Setup | null | undefined, place: PlaceName, parts: Arranged[]): Setup {
  const base: Setup = setup ?? { kind: SETUP_MARK, version: SETUP_VERSION, name: '', note: '', known: [], places: {} }
  return {
    ...base,
    kind: SETUP_MARK,
    version: SETUP_VERSION,
    known: [...new Set([...base.known, ...Object.values(PARTS).flat()])],
    places: { ...base.places, [place]: { ...base.places[place], order: parts.map((part) => part.id), hidden: parts.filter((part) => part.hidden).map((part) => part.id) } },
  }
}

/** The columns of a place's grid (the request form's numbers): two unless the setup says one. */
export const columnsOf = (place: PlaceName, setup: Setup | null | undefined): 1 | 2 => (setup?.places?.[place]?.columns === 1 ? 1 : 2)

/** A setup with a place's grid in one or two columns. */
export function withColumns(setup: Setup | null | undefined, place: PlaceName, columns: 1 | 2): Setup {
  const base = withPlace(setup, place, arranged(place, setup))
  return { ...base, places: { ...base.places, [place]: { ...base.places[place]!, columns } } }
}

/** The setup in use (or the usual layout) under a name, to be kept. */
export const named = (setup: Setup | null | undefined, name: string, note: string): Setup => {
  const base: Setup = setup ?? { kind: SETUP_MARK, version: SETUP_VERSION, name: '', note: '', known: [], places: {} }
  return { ...base, kind: SETUP_MARK, version: SETUP_VERSION, known: [...new Set([...base.known, ...Object.values(PARTS).flat()])], name, note, created: undefined }
}

/** The group a part moves in. */
const groupOf = (place: PlaceName, id: string): string =>
  place === 'stations' ? STATION_GROUP[id as StationId] : place === 'fixTools' ? TOOL_GROUP[id as ToolId] : place === 'request' ? REQUEST_GROUP[id] : 'all'

/** A part moved one step up or down inside its group, past the parts this host does not have
 * (`absent`); the list as it was when it cannot move. */
export function moved(place: PlaceName, parts: Arranged[], id: string, step: -1 | 1, absent: (id: string) => boolean = () => false): Arranged[] {
  const from = parts.findIndex((part) => part.id === id)
  if (from < 0 || pinned(place, id)) return parts
  let to = from + step
  while (to >= 0 && to < parts.length && (groupOf(place, parts[to].id) !== groupOf(place, id) || absent(parts[to].id))) to += step
  if (to < 0 || to >= parts.length || pinned(place, parts[to].id)) return parts
  const next = [...parts]
  ;[next[from], next[to]] = [next[to], next[from]]
  return next
}

/** A part put where another one stands, inside its group (a drag); the list as it was when it
 * cannot go there. */
export function movedTo(place: PlaceName, parts: Arranged[], id: string, onto: string): Arranged[] {
  const from = parts.findIndex((part) => part.id === id)
  const to = parts.findIndex((part) => part.id === onto)
  if (from < 0 || to < 0 || from === to || pinned(place, id) || pinned(place, onto) || groupOf(place, id) !== groupOf(place, onto)) return parts
  const next = parts.filter((part) => part.id !== id)
  next.splice(to, 0, parts[from])
  return next
}

/** The quick choices of the generation settings: what each hides. */
export type RequestPreset = 'minimal' | 'standard' | 'all'
const STANDARD_HIDES = ['vae', 'shift', 'prediction', 'clipSkip', 'likeness', 'batch', 'early']
export const REQUEST_PRESETS: Record<RequestPreset, readonly string[]> = {
  minimal: [...STANDARD_HIDES, 'transparent', 'seamless', 'sampler', 'scheduler', 'sampling', 'turbo'],
  standard: STANDARD_HIDES,
  all: [],
}
/** Which of them the fields shown are now, or 'custom'. */
export function requestPreset(setup: Setup | null | undefined): RequestPreset | 'custom' {
  const hidden = arranged('request', setup).filter((part) => part.hidden).map((part) => part.id).sort().join()
  return (Object.keys(REQUEST_PRESETS) as RequestPreset[]).find((name) => [...REQUEST_PRESETS[name]].sort().join() === hidden) ?? 'custom'
}

/** The layouts that come with the app. A setup of the user's own is never written over: each is
 * used in place of the layout on the page, and that one can be had back. */
export type LayoutName = 'standard' | 'minimal' | 'artist' | 'comics' | 'research' | 'video'
const hides = (places: Partial<Record<PlaceName, readonly string[]>>, start?: StationId): Setup =>
  ({
    kind: SETUP_MARK, version: SETUP_VERSION, name: '', note: '', known: [...new Set(Object.values(PARTS).flat())],
    places: Object.fromEntries(Object.entries(places).map(([place, hidden]) => [place, { order: [...PARTS[place as PlaceName]], hidden: [...hidden!] }])),
    ...(start ? { start } : {}),
  }) as Setup
export const LAYOUTS: Record<LayoutName, Setup | null> = {
  standard: null,
  minimal: hides({
    stations: ['compare', 'letter', 'video', 'audio', 'mesh', 'recipes', 'stats', 'merge', 'addons'],
    request: REQUEST_PRESETS.minimal,
    compose: ['guides', 'regions', 'prompt', 'held'],
  }),
  artist: hides({ stations: ['compare', 'video', 'audio', 'mesh', 'stats', 'merge'], request: STANDARD_HIDES }),
  comics: hides({ stations: ['compare', 'video', 'audio', 'mesh', 'stats', 'merge'], request: STANDARD_HIDES, fixTools: ['motion', 'warp', 'face', 'pixel'] }),
  research: hides({ stations: ['letter', 'video', 'audio', 'mesh'] }, 'compare'),
  video: hides({ stations: ['compare', 'letter', 'mesh', 'stats', 'merge'], request: STANDARD_HIDES }, 'video'),
}
/** The built-in layout the page is in, '' when it is one's own. */
export function layoutOf(setup: Setup | null | undefined): LayoutName | '' {
  const look = (one: Setup | null | undefined) =>
    JSON.stringify([one?.start ?? '', ...(Object.keys(PARTS) as PlaceName[]).map((place) => [columnsOf(place, one), arranged(place, one)])])
  const now = look(setup)
  return (Object.keys(LAYOUTS) as LayoutName[]).find((name) => look(LAYOUTS[name]) === now) ?? ''
}

/** Whether a setup leaves the page as it always is: nothing hidden, every part in its usual order. */
export const usual = (setup: Setup | null | undefined) =>
  !setup ||
  ((Object.keys(PARTS) as PlaceName[]).every((place) => arranged(place, setup).every((part, index) => !part.hidden && part.id === PARTS[place][index]) && columnsOf(place, setup) === 2) &&
    !setup.start &&
    !setup.addonPins?.length)
