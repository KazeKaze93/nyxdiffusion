import { create } from 'zustand'
import { api, type NewSession } from './api'
import { tellHost, type NodeState } from './bridge'
import { bodyOf, boxOf, bubbleShapes, extraShapes, fitted, tailTo, textless, turned, type Box } from './geometry'
import { lineFates, putLine, readLine, writeLine } from './lines'
import { areaKey, areaOf, numberIn } from './objects'
import { applyTemplate, layoutRects, mergePanel, onPaper, readingOrder, settledView, splitPanel, TEMPLATES } from './pageLayout'
import { firstLook, LOOKS } from './regionKinds'
import type { BubbleTemplate, ComicPageEntry, Flags, HostImage, LayoutNode, OpenedPage, Options, PageDoc, PageImage, PanelFill, PanelInfo, Pin, PrintSize, Region, RegionKind, RegionLook, RenderInfo, SectionId, Settings, Shape, Slot, Source, Texts, Stamp, Tool } from './types'
import { fromServer, t } from '@/lib/i18n'
import { useHeldView } from '@/lib/canvasView'
import { keptSoon } from '@/lib/keptSoon'
import { isGone, Refused } from '@/lib/refused'
import { useStore as useWorks } from '@/store'

const FONT_KEYS = ['font', 'caption_font', 'sfx_font']

/** Where a page is saved. `stamp`: which copy of it the page here was opened from, or saved as, last;
 * another one there is another window's, and is not written over. */
interface SavedAs {
  project: string
  number: number
  stamp?: string
}

interface State {
  options: Options | null
  /** Whether the page runs inside the host's overlay (a host gallery exists). */
  embedded: boolean
  /** In ComfyUI: the node keeps the texts, the look and the layout, and the page writes them back to it. */
  comfy: boolean
  source: Source
  slots: Record<Source, Slot | null>
  hostImage: HostImage | null
  text: string
  caption: string
  sfx: string
  settings: Settings
  auto: boolean
  /** Which parts of the side panel are unfolded. */
  open: Record<SectionId, boolean>
  showOriginal: boolean
  showFrames: boolean
  /** The id of the item picked on the image, if any. */
  selected: string | null
  /** The drawing tool, its brush width as a share of the image's shorter side, and the area drawn into. */
  tool: Tool
  brush: number
  region: string | null
  /** The template the bubble tool puts down next, and how its bubble is painted. */
  stamp: Stamp
  /** What a new area drawn with the brush is for, how it covers the art, and how soft its edge is. */
  paint: { kind: RegionKind; look: RegionLook; soft: number }
  /** The object whose text is typed on the picture itself, by its key (objects.ts). */
  editing: string | null
  /** The text being typed, on the picture or in the panel, not taken yet. */
  draft: { key: string; text: string } | null
  /** An area as a drag shows it, before it is let go. */
  live: Region | null
  /** Counts every render that has come to an end, changed or not: what a gesture showed meanwhile can go. */
  settled: number
  /** An area being dragged, and how far, in image pixels: its tint follows before anything is redrawn. */
  nudge: { id: string; dx: number; dy: number; factor?: number; turn?: number } | null
  /** The area under the pointer, with the arrow: its tint shows while the pointer is on it. */
  hover: string | null
  /** The marks used last, newest first: the four a text field's toolbar offers at once. */
  recentMarks: string[]
  /** Marks kept at the head of the list. */
  favouriteMarks: string[]
  busy: boolean
  status: string
  warning: boolean
  error: string | null
  /** Whether there is a step to take back, and one to do again. */
  canUndo: boolean
  canRedo: boolean
  /** The comic page being built, what the server made of its panels, and the panel picked on it. */
  page: PageDoc
  pageInfo: PanelInfo[]
  panel: string | null
  /** The newest images of the host's outputs folder, once asked for. */
  /** Where the pictures for the panels are taken from. */
  picturesFrom: 'tray' | 'recent' | 'library' | 'files'
  /** Every saved page, by comic and number; null until it is read. */
  comics: ComicPageEntry[] | null
  /** The last reading of them failed. */
  comicsFailed: boolean
  /** A page was deleted from this comic a moment ago and can be brought back. */
  deletedFrom: string | null
  /** What each saved page held when it was saved or opened, to tell a page that was changed since. */
  signs: Record<string, string>
  /** Where the page being built was saved or opened from last; null for a page never saved. */
  savedAs: SavedAs | null
  /** A page asked for from outside the editor (the tray's dialog, a kept page), done once the station is ready. */
  pending: PendingPage | null

  start:(embedded: boolean) => Promise<void>
  setSource: (source: Source) => void
  hostOpened: (image: HostImage, node?: NodeState) => Promise<void>
  /** Open a file; `of`: the picture of the library it is. False when it could not be opened: Letter then holds none. */
  loadFile: (file: Blob, name: string, of?: string) => Promise<boolean>
  /** Letter lets go of the picture it holds, one that is not the picture asked for any more. */
  dropOwn: () => void
  /** Read the list of fonts again: some may have been installed since. */
  readFonts: () => Promise<void>
  setField: (field: 'text' | 'caption' | 'sfx', value: string) => void
  setSetting: (key: string, value: string | number | boolean, render?: boolean) => void
  setAuto: (value: boolean) => void
  setOpen: (id: SectionId, value: boolean) => void
  setShowOriginal: (value: boolean) => void
  setShowFrames: (value: boolean) => void
  moveEffects: () => void
  select: (id: string | null) => void
  /** Pick an object by its key, whatever it is; null for none. */
  choose: (key: string | null) => void
  /** Type an object's text on the picture. */
  edit: (key: string) => void
  /** The text being typed, as it now stands. */
  type: (key: string, text: string) => void
  /** Take what was typed and draw it. */
  take: () => void
  /** The same, and stop typing on the picture. */
  commit: () => void
  /** Give an object another text: an area's own, or its line of the Bubbles, Caption or Sound effects text. */
  setText: (key: string, text: string) => void
  /** The largest font of one bubble found in the art, % of the picture's height; null for everybody's. */
  setLineSize: (bubble: number, size: number | null) => void
  /** Name, lock or hide an object. */
  setFlag: (key: string, change: Flags) => void
  duplicate: (key: string) => void
  /** Take an object off the picture. A bubble found in the art is left empty. */
  remove: (key: string) => void
  /** Put an area where another one stands in the order they are drawn in. */
  orderRegion: (id: string, to: number) => void
  setLive: (region: Region | null) => void
  /** Bring an area into another box. */
  fitRegion: (id: string, box: Box) => void
  /** Set an item's place, size or tilt by hand and draw again. */
  setPin: (id: string, pin: Pin) => void
  /** Hand one item, or all of them, back to the automatic placement. */
  clearPins: (id?: string) => void
  setTool: (tool: Tool) => void
  setBrush: (brush: number) => void
  pickRegion: (id: string | null) => void
  setNudge: (nudge: State['nudge']) => void
  setHover: (id: string | null) => void
  /** Note that a mark was put into a text: it goes to the front of the recent ones. */
  useMark: (symbol: string) => void
  /** Keep a mark among the favourites, or no longer. */
  likeMark: (symbol: string) => void
  setStamp: (change: Partial<Stamp>) => void
  setPaint: (change: Partial<State['paint']>) => void
  /** Put a bubble from the template into a box on the image and open the field for its text. */
  addBubble: (box: BubbleTemplate['box']) => void
  /** Give a template bubble another shape or tail. */
  reshape: (id: string, change: Partial<Pick<BubbleTemplate, 'shape' | 'tail'>>) => void
  /** Move an area, with everything painted in it, and draw again. */
  moveRegion: (id: string, dx: number, dy: number) => void
  /** Make an area larger or smaller about its middle, or turn it (degrees, clockwise); its text turns with it. */
  transformRegion: (id: string, factor: number, turn: number) => void
  /** Add what was just drawn to the picked area, or start a new area with it. */
  addShape: (shape: Shape) => void
  /** Change an area; `render` false while its text is being typed. */
  changeRegion: (id: string, change: Partial<Region>, render?: boolean) => void
  removeRegion: (id: string) => void
  /** Take back the last thing drawn in an area; an area left with nothing painted goes. */
  undoShape: (id: string) => void
  resetLook: (keepFonts: boolean) => void
  /** `record: false` for a render nobody's edit caused (another image shown): it is no step to take back. */
  /** `again`: the drawing asked for while another was under way; its step is kept already. */
  render: (options?: { record?: boolean; again?: boolean }) => Promise<void>
  save: () => Promise<void>
  /** Take back the last change of the texts, the look, a place or an area; and do it again. */
  /** Another picture is opened: the steps taken on the last one are not of it. */
  forgetOwn: () => void
  undo: () => void
  redo: () => void

  /** Change the page's paper or layout and build it again. */
  changePage: (change: Partial<PageDoc>) => void
  /** Put the page on other paper: with what is lettered on it, which stays where it stood on the pictures. */
  resizePage: (size: [number, number], print?: PrintSize) => void
  pickPanel: (id: string | null) => void
  /** Show another part of a panel's image: its middle in source pixels and its zoom. */
  setPanelView: (id: string, view: Pick<PanelFill, 'cx' | 'cy' | 'zoom'>) => void
  /** Put an image file into a panel. */
  fillPanelFile: (id: string, file: Blob, name: string) => Promise<void>
  /** Put an image into a panel: the one given, else the picked one, else the first empty one. */
  putImage: (image: PageImage, id?: string | null) => void
  /** Image files into the tray; the first into a panel (as putImage), the next ones into the empty panels after it. */
  addFiles: (files: File[], id?: string | null) => Promise<void>
  /** Every image of the host gallery's last generation into the tray. */
  addGallery: () => Promise<void>
  /** Put a picture of the library into a panel: the named one, else as putImage does. */
  putPicture: (picture: string, id?: string | null) => Promise<void>
  removeFromTray: (session: string) => void
  /** Put the image the editor was opened with (from txt2img or img2img) into a panel. */
  fillPanelGeneration: (id: string) => void
  clearPanel: (id: string) => void
  useTemplate: (layout: LayoutNode) => void
  splitPanel: (id: string, axis: 'rows' | 'cols') => void
  mergePanel: (id: string) => void
  /** Write the lettered page into the host's outputs/comic-pages/<project>/page_NN.png. */
  exportPage: (again?: boolean) => Promise<boolean>
  /** Ask for a page from outside the editor: the station starts it when it is ready. */
  requestPage: (pending: PendingPage | null) => void
  /** A new page of the chosen layout with these pictures of the tray in its panels, in reading
   * order: one step that undo takes back. Name, number and size of the page stay as they are. */
  startPage: (pictures: { id: string; path: string; name: string }[], layoutId: string) => Promise<void>
  loadComics: () => Promise<void>
  /** Save the open page into its comic: in its place, or after the last page when it is new there. */
  savePage: () => Promise<boolean>
  /** Save the open page if it was changed since it was saved; false when that failed. */
  keepOpen: () => Promise<boolean>
  /** The strip of pages. Each saves the open page first, so nothing on it is lost. */
  newPage: () => Promise<void>
  openComicPage: (number: number) => Promise<void>
  duplicatePage: (number: number) => Promise<void>
  /** Put a page where the page at this place of the strip (from 0) stands. */
  movePage: (number: number, to: number) => Promise<void>
  /** `shown`: how the page stood (ComicPageEntry.stands) when its menu was opened. */
  deletePage: (number: number, shown?: string) => Promise<void>
  /** Bring back the page deleted last. */
  restorePage: () => Promise<void>
  /** Open another comic by its name, or start one; a page not saved yet goes into it instead. */
  chooseComic: (name: string) => Promise<void>
  /** Another name for a whole comic; the open page and the steps of Undo go with it. Says why not, or ''. */
  renameComic: (project: string, name: string) => Promise<string>
  /** A copy of a whole comic, opened. */
  copyComic: (project: string) => Promise<void>
  /** A whole comic into the Recycle Bin, with Undo in the notice. */
  deleteComic: (project: string, forever?: boolean) => Promise<void>
  /** The comic asked about before it is deleted for good: the Recycle Bin does not take it. */
  askedForever: string | null
  /** Put a voice box or a form into a box drawn on the image and open the field for its text. */
  addBox: (kind: 'voice' | 'card', box: Box) => void
  /** A bubble, voice box or form in a panel of the page, for the placement engine to place once it has its text. */
  addAuto: (kind: 'bubble' | 'voice' | 'card', panel: string) => void
  /** Lead a template bubble's tail to a place (a mouth); null, or a place in the bubble, for no tail. */
  setTip: (id: string, tip: [number, number] | null) => void
  /** Run the placement engine on panels of the page (every panel without ids): it moves the areas marked auto. */
  autoPlace: (panels?: string[]) => Promise<void>
  /** The panel of the page an area is in, by the middle of its box. */
  panelOf: (region: Region) => string | null
  /** Open a page saved by the editor (by its project and number). `undoable`: the page it replaces comes back with undo. */
  openSaved: (project: string, number: number, undoable?: boolean) => Promise<void>
  /** Open a page of a spec file; its texts are placed by the engine. */
  openSpec: (path: string, page: string | null) => Promise<void>
}

/** The outline of a box, as the shape of a voice box or a form. */
function boxShape(box: Box): Shape {
  const [x0, y0, x1, y1] = box
  const round = (value: number) => Math.round(value * 10) / 10
  return { type: 'polygon', points: [[round(x0), round(y0)], [round(x1), round(y0)], [round(x1), round(y1)], [round(x0), round(y1)]] }
}

/** Placeholder texts of new areas, so the engine has something to size until the real text is typed. */
const CARD_EXAMPLE = t('APPLICATION FORM\nName: \nRace: ')

/** A new page: the size of a printed comic page, two panels one above the other. */
const NEW_PAGE: PageDoc = {
  size: [1600, 2100],
  margin: 40,
  gutter: 30,
  border: 6,
  background: '#ffffff',
  layout: { split: 'rows', sizes: [1, 1], children: [{ panel: '1' }, { panel: '2' }] },
  panels: {},
  project: 'comic',
  number: 1,
  tray: [],
}

/** Where a developer's files of a page are asked for (Settings, Developer). */
export const DEBUG_KEY = 'nyxdiffusion.letter:debug'

/** The saved pages of the comic the open page belongs to, in their order. */
export const comicPages = (state: Pick<State, 'comics' | 'page'>) => (state.comics ?? []).filter((entry) => entry.project === folderName(state.page.project))

const MOST_PAGES = 999
const PAGE_KEY = 'nyxdiffusion.letter:page'
const MAX_TRAY = 32

/** What was lettered on the page when it was left: put back on the page the first time it is built again. */
let savedLettering: { pins: Slot['pins']; regions: Region[]; flags?: Slot['flags']; texts?: Texts; settings?: Settings } | null = null
/** Where the page that was left is saved. */
let leftSavedAs: SavedAs | null = null
/** What that saved copy holds (signOf), to tell after a restart whether the page was changed since. */
let leftSign: string | null = null
/** A change of the comic of the open page that the server is asked for; `name`: a new one for the
 * comic. It is kept with the page until the answer is on it: loaded anew before that, the page
 * finds out what became of its comic (whatBecame). */
interface Asked {
  project: string
  name?: string
}
let asked: Asked | null = null
let leftAsked: Asked | null = null
/** A save the server was asked for and has not answered, kept with the page as `asked` is: the copy it
 * may have written is this page's own, not another window's. */
let sent: { mark: string; project: string; number: number } | null = null

const NO_WORDS: Texts = { text: '', caption: '', sfx: '' }
/** The words of the source that is not shown: a page has its own, and so has a picture. */
const words: Record<Source, Texts> = { generation: NO_WORDS, own: NO_WORDS, page: NO_WORDS }

/** The words of a source, shown or not. */
export function wordsOf(source: Source): Texts {
  const { source: shown, text, caption, sfx } = useStore.getState()
  return source === shown ? { text, caption, sfx } : words[source]
}

/** Give a source its words, shown or not. */
export function setWords(source: Source, given: Texts) {
  words[source] = given
  const state = useStore.getState()
  if (state.source !== source) return
  for (const field of ['text', 'caption', 'sfx'] as const) if (state[field] !== given[field]) state.setField(field, given[field])
}

/** The look of the source that is not shown: a page has its own, and so has a picture. */
const looks: Partial<Record<Source, Settings>> = {}
/** The editor's own look, what was set last: a picture and a page without a look of their own start with it. */
let usual: Settings = {}
let defaults: Settings = {}

/** The look of a source, shown or not. */
export function lookOf(source: Source): Settings {
  const { source: shown, settings } = useStore.getState()
  return source === shown ? settings : looks[source] ?? usual
}

/** A look that was kept, whole: a setting that came later has its usual value. Without one, the editor's own. */
const wholeLook = (kept: Settings | undefined): Settings =>
  kept ? { ...defaults, ...Object.fromEntries(Object.entries(kept).filter(([key, value]) => typeof value === typeof defaults[key])) } : usual

/** Give a source its look, shown or not; none for the editor's own. */
export function setLook(source: Source, kept?: Settings) {
  looks[source] = wholeLook(kept)
  if (useStore.getState().source === source) useStore.setState({ settings: looks[source] })
}

/** What was changed by hand is the editor's own look from now on; the rest of a page's look is not. */
function usualFrom(before: Settings, after: Settings) {
  usual = { ...usual, ...Object.fromEntries(Object.entries(after).filter(([key, value]) => before[key] !== value)) }
}

/** The fonts of a page or a picture that are not on this computer, as a line; '' when all are. */
export function goneFonts(settings: Settings, regions: Region[], own?: string): string {
  const { options } = useStore.getState()
  if (!options) return ''
  const named = [...FONT_KEYS.map((key) => settings[key]), own, ...regions.map((region) => region.font)]
  const gone = [...new Set(named)].filter((font): font is string => typeof font === 'string' && !!font && font !== options.sameFont && !options.fonts.includes(font))
  return gone.length ? t('Not on this computer: the {0|font|fonts} {1}. Another one is drawn instead.', gone.length, gone.join(', ')) : ''
}

/** The page as it was left, when the editor's window was opened again (a reload of the browser or of the host's UI). */
function savedPage(): PageDoc {
  try {
    const raw = window.localStorage.getItem(PAGE_KEY)
    if (!raw) return NEW_PAGE
    const saved = JSON.parse(raw) as Partial<PageDoc> & { lettering?: typeof savedLettering; savedAs?: typeof leftSavedAs; sign?: string; asked?: Asked; sent?: typeof sent }
    if (!saved || !saved.layout || !Array.isArray(saved.size)) return NEW_PAGE
    if (saved.lettering && Array.isArray(saved.lettering.regions)) savedLettering = saved.lettering
    if (savedLettering?.texts) words.page = savedLettering.texts
    if (savedLettering?.settings) looks.page = savedLettering.settings
    if (saved.savedAs && typeof saved.savedAs.project === 'string') leftSavedAs = saved.savedAs
    if (leftSavedAs && typeof saved.sign === 'string') leftSign = saved.sign
    delete saved.lettering
    delete saved.savedAs
    delete saved.sign
    if (typeof saved.asked?.project === 'string') leftAsked = saved.asked
    delete saved.asked
    if (typeof saved.sent?.mark === 'string') sent = saved.sent
    delete saved.sent
    return { ...NEW_PAGE, ...saved, tray: Array.isArray(saved.tray) ? saved.tray : [] }
  } catch {
    return NEW_PAGE
  }
}

const MARKS_KEY = 'nyxdiffusion.letter:marks'

/** The marks used last and the favourites, as this browser keeps them. */
function savedMarks(): { recentMarks: string[]; favouriteMarks: string[] } {
  const list = (value: unknown, usual: string[]) => (Array.isArray(value) && value.every((mark) => typeof mark === 'string') ? (value as string[]) : usual)
  let saved: { recent?: unknown; favourites?: unknown } = {}
  try {
    saved = (JSON.parse(window.localStorage.getItem(MARKS_KEY) ?? 'null') as typeof saved | null) ?? {}
  } catch {
    // nothing kept, or nothing that can be read
  }
  return { recentMarks: list(saved.recent, ['♥', '★', '✦', '♪']), favouriteMarks: list(saved.favourites, []) }
}

function keepMarks(state: { recentMarks: string[]; favouriteMarks: string[] }) {
  try {
    window.localStorage.setItem(MARKS_KEY, JSON.stringify({ recent: state.recentMarks, favourites: state.favouriteMarks }))
  } catch {
    // no storage: they last as long as the window
  }
}

/** The same image twice in the tray is one: by its session, its file or its place in a generation. */
function sameImage(a: PageImage, b: PageImage) {
  return a.session === b.session || (!!a.path && a.path === b.path) || (!!a.origin && a.origin === b.origin)
}

/** New images first; what was there stays after them, at most MAX_TRAY in all. */
/** A page asked for from outside the editor: a new one of pictures of the tray, or a saved one opened again. */
export type PendingPage =
  | { kind: 'start'; pictures: { id: string; path: string; name: string }[]; layoutId: string }
  | { kind: 'saved'; project: string; number: number }

/** A project's folder name, as the tool's export names it (web._slug). */
export const folderName = (project: string) => Array.from(project.replace(/[^\p{L}\p{N}_-]+/gu, '_').replace(/^_+|_+$/g, '')).slice(0, 60).join('') || 'comic'

/** The comic a name stands for: one that is there, whatever its case (on Windows "book" is the folder of "Book"), else a new one. */
export const comicNamed = (comics: { project: string }[], name: string) => {
  const project = folderName(name)
  const there = comics.map((entry) => entry.project)
  return there.includes(project) ? project : there.find((entry) => entry.toLowerCase() === project.toLowerCase()) ?? project
}

/** The folder of a comic in a path, or in a text with paths, after the comic was named otherwise. */
const inComic = (text: string, from: string, to: string) => text.replace(new RegExp(`(comic-pages[\\\\/]+)${from}(?=[\\\\/])`, 'gu'), (_, before: string) => before + to)
/** The page with the pictures its comic keeps where they are now. */
function pageOf(page: PageDoc, from: string, to: string): PageDoc {
  const moved = <T extends PageImage>(image: T): T => {
    const { kept } = image as PageImage & { kept?: string }
    return { ...image, ...(image.path ? { path: inComic(image.path, from, to) } : {}), ...(kept ? { kept: inComic(kept, from, to) } : {}) }
  }
  return {
    ...page,
    project: folderName(page.project) === from ? to : page.project,
    panels: Object.fromEntries(Object.entries(page.panels).map(([id, fill]) => [id, moved(fill)])),
    tray: page.tray.map(moved),
  }
}

/** Which picture a panel shows: its file. One with no file yet is known by its session, and is not opened again under another. */
const pictureOf = (fill: PanelFill) => fill.kept ?? fill.path ?? fill.session

/** What a page holds, to tell whether it was changed: not the sessions, which are new each time it is opened. */
export function signOf(state: Pick<State, 'page' | 'slots' | 'source' | 'text' | 'caption' | 'sfx' | 'settings'>, withLook = true): string {
  const { page, slots } = state
  const panels = Object.fromEntries(Object.entries(page.panels).map(([id, fill]) => [id, [pictureOf(fill), fill.width, fill.height, fill.cx, fill.cy, fill.zoom]]))
  const written = state.source === 'page' ? { text: state.text, caption: state.caption, sfx: state.sfx } : words.page
  const lettering = slots.page ?? savedLettering // the second until the page is built for the first time
  const held = [{ ...page, panels, tray: [], project: '', number: 0, lost: undefined }, lettering?.pins ?? {}, lettering?.regions ?? [], lettering?.flags ?? {}, written]
  if (!withLook) return stable(held)
  // Only what is not as usual: a setting a later version brings does not make every page a changed one.
  const look = state.source === 'page' ? state.settings : looks.page ?? usual
  return stable([...held, Object.fromEntries(Object.entries(look).filter(([key, value]) => value !== defaults[key]))])
}

/** Whether a note of the server says something the page does not show itself: an empty or a soft panel says so on the canvas. */
const untold = (note: string) => !/^panel \S+(: upscale| is empty)/.test(note)

export const pageKey = (page: { project: string; number: number }) => `${page.project}/${page.number}`

/** Whether the open page has something its saved copy has not; a page never saved, whether there is anything on it. */
export function pageChanged(state: State): boolean {
  if (!state.slots.page) return false
  if (state.savedAs) return state.signs[pageKey(state.savedAs)] !== signOf(state)
  const { text, caption, sfx } = state.source === 'page' ? state : words.page
  return Object.keys(state.page.panels).length > 0 || state.slots.page.regions.length > 0 || !!(text || caption || sfx)
}

/** Panels of the open page that lost their pictures (compose) and have none yet. */
const emptied = (page: PageDoc) => (page.lost ?? []).some((id) => !page.panels[id])

function withTray(tray: PageImage[], added: PageImage[]): PageImage[] {
  const plain = added.map(({ session, width, height, name, path, origin, picture }) => ({ session, width, height, name, path, origin, picture }))
  return [...plain, ...tray.filter((image) => !plain.some((other) => sameImage(image, other)))].slice(0, MAX_TRAY)
}

/** What undo goes back to. The texts and the look are the editor's; places and areas are an image's. */
interface HistoryEntry {
  text: string
  caption: string
  sfx: string
  settings: Settings
  source: Source
  session: string
  pins: Slot['pins']
  regions: Region[]
  /** The keys of what was hidden; names and locks are not taken back. */
  hidden: string[]
  /** The comic page's paper, layout and panels; its tray, project and number are not taken back. */
  page?: PageDoc
  /** Where the page was saved (NyxDiffusion): a page opened or started over another one gives back
   * the other's place with it, so that Keep after Undo saves it where it came from. */
  savedAs?: SavedAs | null
}

const HISTORY_LIMIT = 50

let rendering = false
let renderAgain = false
/** What each source was last asked to show, drawn yet or not. A step is told from it and not from what is drawn:
 * how many steps there are must not depend on how fast the machine draws. */
const wanted: Partial<Record<Source, { session: string; content: string }>> = {}
/** The latest hostOpened: an answer that comes after a newer call is dropped. */
let opened = 0
// One timeline for both images: the texts and the look are shared, so two would undo each other's changes.
let past: HistoryEntry[] = []
let future: HistoryEntry[] = []
// Builds of the page take turns too: one at a time, and the latest change last.
let composing = false
let composeAgain = false

/** A value as text with its keys in order, to tell whether two hold the same. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined)
    return `{${entries
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function slotOf(created: NewSession): Slot {
  return {
    session: created.session,
    width: created.width,
    height: created.height,
    version: 0,
    empty: true,
    items: [],
    bubbles: [],
    applied: '',
    status: '',
    warning: false,
    pins: {},
    regions: [],
    flags: {},
  }
}

const hiddenIn = (flags: Slot['flags']) => Object.keys(flags).filter((key) => flags[key].hidden).sort()

/** The same flags with exactly these objects hidden. */
function withHidden(flags: Slot['flags'], hidden: string[]): Slot['flags'] {
  const next: Slot['flags'] = {}
  for (const key of new Set([...Object.keys(flags), ...hidden])) next[key] = { ...flags[key], hidden: hidden.includes(key) }
  return next
}

/** What the server did with a picture, in the page's words. */
function said(info: RenderInfo | undefined, status: string): string {
  if (!info) return fromServer(status)
  const parts = [t('Bubbles found: {0}, filled: {1}', info.bubbles_found ?? 0, info.bubbles_filled ?? 0)]
  if (info.sfx) parts.push(t('Effects: {0}', info.sfx))
  if (info.regions) parts.push(t('Drawn by hand: {0}', info.regions))
  parts.push(...(info.warnings ?? []).map(fromServer))
  if (info.characters === false) parts.push(t('No person detection model was found, so text may land on a character.'))
  return parts.join(' · ')
}

/** The sound effects as typed: one per line, blank lines aside. */
const effectLines = (text: string) => text.replace(/\r/g, '').split('\n').map((line) => line.trim()).filter(Boolean)

/** What is set by hand for the sound effects after one that went: each is one number less now. */
function withoutEffect<T>(held: Record<string, T>, gone: number): Record<string, T> {
  const next: Record<string, T> = {}
  for (const [key, value] of Object.entries(held)) {
    const number = numberIn(key, 'sfx')
    if (number !== gone) next[number > gone ? `sfx:${number - 1}` : key] = value
  }
  return next
}

/** Where each line of the Bubbles text went on the picture shown. */
const fatesOf = (state: State, slot: Slot) => lineFates(state.text, slot.applied || null, slot.items, slot.bubbles.length, Boolean(state.settings.spill))

/** The line of the Bubbles text that is in a bubble, read. */
export function bubbleLine(state: State, bubble: number): { size: number | null; text: string } {
  const slot = state.slots[state.source]
  if (!slot) return { size: null, text: '' }
  const at = fatesOf(state, slot).findIndex((fate) => 'number' in fate && fate.number === bubble + 1)
  return at < 0 ? { size: null, text: '' } : readLine(state.text.split('\n')[at] ?? '')
}

/** An object's text as it is typed. */
export function textOf(state: State, key: string): string {
  const area = areaOf(key)
  if (area) return state.slots[state.source]?.regions.find((region) => region.id === area)?.text ?? ''
  if (key === 'caption') return state.caption
  if (key.startsWith('sfx:')) return effectLines(state.sfx)[numberIn(key, 'sfx')] ?? ''
  return bubbleLine(state, numberIn(key, 'bubble')).text
}

/** The key of the object picked. */
export const chosenKey = (state: State) => (state.region ? areaKey(state.region) : state.selected)

/** Whether an area has words of its own to type. */
export const worded = (region: Region) => !textless(region) && region.kind !== 'mark'

/** The picture lettered, to give it to the server again when that has let go of it. */
let opening = 0 // the files opened, counted: only the last one asked for is shown
let fontsRead: Promise<void> = Promise.resolve() // the reading of the fonts that is on its way
let ownFile: { session: string; file: Blob; name: string } | null = null

/** A panel's view the wheel is still changing: put on the page when the wheel rests, or before the page is left. */
let viewing: { id: string; view: View; timer: ReturnType<typeof setTimeout> } | null = null
type View = Pick<PanelFill, 'cx' | 'cy' | 'zoom'>
export function viewSoon(id: string, view: View) {
  if (viewing?.id === id) clearTimeout(viewing.timer)
  else viewed()
  viewing = { id, view, timer: setTimeout(viewed, 350) }
}
function viewed() {
  const last = viewing
  viewing = null
  if (!last) return
  clearTimeout(last.timer)
  useStore.getState().setPanelView(last.id, last.view)
}

let regionCount = 0
/** An id no other area has. */
function newId() {
  regionCount += 1
  return `a${Date.now().toString(36)}${regionCount}`
}
/** In ComfyUI: the layout the node came with, kept for when there is no image to put it on yet. */
let nodeLayout: NodeState['layout'] = { pins: {}, regions: [] }

/** Is this one sweep of the brush along a line, not a scribble that fills a patch? A sweep is
 * not much longer than the box around it is across; a scribble goes back and forth inside it. */
function isLine(shape: Shape) {
  if (shape.type !== 'stroke' || shape.points.length < 2) return false
  let length = 0
  for (let index = 1; index < shape.points.length; index += 1) {
    length += Math.hypot(shape.points[index][0] - shape.points[index - 1][0], shape.points[index][1] - shape.points[index - 1][1])
  }
  const box = boxOf([{ ...shape, width: 0 }])
  if (!box) return false
  return length <= 1.8 * Math.hypot(box[2] - box[0], box[3] - box[1])
}

/** Does a new shape touch what a region already paints? Judged by their boxes. */
function touches(region: Region, shape: Shape) {
  const a = boxOf(region.shapes)
  const b = boxOf([shape])
  return !!a && !!b && a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]
}

/** Wait until what is typed is taken and drawn: the picture the server holds is the one shown. */
export async function drawn() {
  useStore.getState().commit()
  while (useStore.getState().busy) await new Promise((done) => setTimeout(done, 30))
}

// The page is left: what is being typed is taken, before anything that waits is kept.
window.addEventListener('pagehide', () => useStore.getState().commit())

export const useStore = create<State>((set, get) => {
  /** Remember the look and what is lettered onto new images, a moment after the last change. */
  const persist = keptSoon(() => {
    const { settings, auto, text, caption, sfx, comfy, slots } = get()
    // A page keeps its own look: what new pictures start with is what was set by hand.
    if (comfy) {
      // The node is the memory: hand it everything, so the next run of the workflow gives this picture.
      const slot = slots.generation
      tellHost({
        type: 'SDCL_STATE',
        state: { texts: { text, caption, sfx }, settings, layout: slot ? { pins: slot.pins, regions: slot.regions } : nodeLayout },
      })
      return
    }
    api.saveSettings(usual, { enabled: auto, text, caption, sfx }).catch(() => undefined)
  }, 400).soon

  const fail = (error: unknown) => set({ busy: false, error: error instanceof Error ? error.message : String(error) })

  const syncHistoryFlags = () => set({ canUndo: past.length > 0, canRedo: future.length > 0 })

  /** Everything undo can bring back, as it stands now. */
  const liveEntry = (source: Source = get().source): HistoryEntry => {
    const { slots } = get()
    const settings = lookOf(source)
    const { text, caption, sfx } = source === get().source ? get() : words[source]
    const slot = slots[source]
    return { text, caption, sfx, settings, source, session: slot?.session ?? '', pins: slot?.pins ?? {}, regions: slot?.regions ?? [], hidden: hiddenIn(slot?.flags ?? {}), page: get().page, savedAs: get().savedAs }
  }

  /** What of a page undo brings back: not its tray, project or number. */
  const pageShape = (page: PageDoc) => stable({ ...page, tray: [], project: '', number: 0 })

  /** Another source is shown from now on: the words and the look of the one left stay with it. */
  const leaveFor = (source: Source) => {
    if (get().source === source) return
    get().commit() // what is being typed is of the one left
    const left = get()
    words[left.source] = { text: left.text, caption: left.caption, sfx: left.sfx }
    looks[left.source] = left.settings
    set({ source, ...words[source], settings: looks[source] ?? usual })
  }

  const restore = (entry: HistoryEntry) => {
    const pageBack = entry.page && pageShape(entry.page) !== pageShape(get().page) ? entry.page : null
    if (pageBack) {
      set((state) => ({
        page: { ...pageBack, tray: state.page.tray, project: state.page.project, number: state.page.number },
        panel: state.panel && layoutRects({ ...pageBack }).rects[state.panel] ? state.panel : null,
      }))
    }
    const back = entry.savedAs
    if (back !== undefined && stable(back) !== stable(get().savedAs)) {
      set((state) => ({ savedAs: back, page: back ? { ...state.page, project: back.project, number: back.number } : state.page }))
    }
    // The step is of another source than the one shown: the words of that one are kept with it.
    const shown = get()
    if (shown.source !== entry.source && shown.slots[entry.source]) {
      words[shown.source] = { text: shown.text, caption: shown.caption, sfx: shown.sfx }
      looks[shown.source] = shown.settings
    } else if (!pageBack && back === undefined) usualFrom(shown.settings, entry.settings) // a setting taken back, not another page
    set((state) => {
      const slot = state.slots[entry.source]
      // Places and areas go back only onto the image they were made on.
      const slots =
        slot && slot.session === entry.session
          ? { ...state.slots, [entry.source]: { ...slot, pins: entry.pins, regions: entry.regions, flags: withHidden(slot.flags, entry.hidden) } }
          : state.slots
      const current = slots[entry.source]
      return {
        // The step is taken back on the image it was made on, and shown there: redo then has the same to bring back.
        source: state.slots[entry.source] ? entry.source : state.source,
        text: entry.text,
        caption: entry.caption,
        sfx: entry.sfx,
        settings: entry.settings,
        slots,
        region: current?.regions.some((region) => region.id === state.region) ? state.region : null,
        selected: current?.items.some((item) => item.id === state.selected) ? state.selected : null,
        editing: null,
        draft: null,
        live: null,
      }
    })
    // What was taken back is what is wanted now: it is no step of its own.
    want()
    syncHistoryFlags()
    // A page taken back is built again first; its lettering is drawn on the new picture.
    if (pageBack) void compose()
    else void get().render()
    persist()
  }

  /** All that is drawn on an image, to tell whether its picture shows it. */
  const contentOf = (slot: Slot, { text, caption, sfx }: Texts, settings: Settings) =>
    JSON.stringify([text, caption, sfx, settings, slot.pins, slot.regions, hiddenIn(slot.flags)])

  /** What is shown now is what its source is wanted to show. */
  const want = () => {
    const { slots, source, text, caption, sfx, settings } = get()
    const slot = slots[source]
    if (slot) wanted[source] = { session: slot.session, content: contentOf(slot, { text, caption, sfx }, settings) }
  }

  /** The server lost an image and holds it under another name: what was wanted of it stays wanted. */
  const wantedFollows = (source: Source, from: string, to: string) => {
    const held = wanted[source]
    if (held?.session === from) wanted[source] = { ...held, session: to }
  }

  /** Draw a source, shown or not, and put on it what came of it. */
  const drawOnto = async (source: Source, slot: Slot, texts: Texts, settings: Settings, { page, options }: Pick<State, 'page' | 'options'>) => {
    // A page may bring a font of its own for its bubbles; it is used for that page only and never saved as a setting.
    const font = source === 'page' && page.font && options?.fonts.includes(page.font) ? page.font : undefined
    // An area that is hidden is not sent: nothing keeps off it either.
    const shown = slot.regions.filter((region) => !slot.flags[areaKey(region.id)]?.hidden)
    const result = await api.render(slot.session, texts.text, texts.caption, texts.sfx, font ? { ...settings, font } : settings, slot.pins, shown, hiddenIn(slot.flags))
    const { version, empty, items, bubbles, warning } = result
    const status = said(result.info, result.status)
    set((now) => {
      const held = now.slots[source]
      if (held?.session !== slot.session) return {}
      // The page was built anew meanwhile, and what was drawn went with the page before: it is drawn once more. Else a
      // page was shown and saved without its words.
      const applied = held.revision === slot.revision ? contentOf(slot, texts, settings) : ''
      return { slots: { ...now.slots, [source]: { ...held, version, empty, items, bubbles, applied, status, warning } } }
    })
    return { status, warning }
  }

  /** A lost image was opened anew and nothing was drawn on it yet: lost again, that is said and not tried without end. */
  let reopened = false
  /** The image the server has let go of is given to it again, with all that is on it, and drawn. */
  const openAgain = async (source: Source, slot: Slot) => {
    if (reopened) return false
    if (source === 'page') {
      reopened = true
      void compose()
      return true
    }
    if (source !== 'own' || ownFile?.session !== slot.session) return false
    reopened = true
    const { file, name } = ownFile
    const created = await api.upload(file, name)
    if (get().slots.own?.session !== slot.session) return true // another picture was opened meanwhile
    ownFile = { session: created.session, file, name }
    for (const entry of [...past, ...future]) if (entry.source === 'own' && entry.session === slot.session) entry.session = created.session
    wantedFollows('own', slot.session, created.session)
    set((state) => (state.slots.own ? { slots: { ...state.slots, own: { ...state.slots.own, session: created.session, version: 0, applied: '' } } } : {}))
    // Once this drawing is over: it is asked for by the one that failed.
    renderAgain = true
    return true
  }

  /** The page stays open under another name or number: its place on the canvas stays too. */
  const sameView = (from: string) => {
    const [was, now] = [`page:${from}`, `page:${pageKey(get().page)}`]
    if (was !== now && useHeldView.getState().of === was) useHeldView.setState({ of: now })
  }

  /** A comic has another name: the open page, the steps of Undo and what is known of its pages go with it. */
  const renamed = (from: string, to: string) => {
    const open = pageKey(get().page)
    for (const entry of [...past, ...future]) {
      if (entry.page) entry.page = pageOf(entry.page, from, to)
      if (entry.savedAs?.project === from) entry.savedAs = { ...entry.savedAs, project: to }
    }
    set((state) => ({
      page: pageOf(state.page, from, to),
      savedAs: state.savedAs?.project === from ? { ...state.savedAs, project: to } : state.savedAs,
      deletedFrom: state.deletedFrom === from ? to : state.deletedFrom,
      // What a page held is known by where its pictures are.
      signs: Object.fromEntries(
        Object.entries(state.signs).map(([key, sign]) => {
          const at = key.lastIndexOf('/')
          return [key.slice(0, at) === from ? `${to}${key.slice(at)}` : key, inComic(sign, from, to)]
        }),
      ),
    }))
    sameView(open)
  }

  /** `work`: ask the server for a change of a comic and put the answer on the page. */
  const asking = async <T>(change: Asked | null, work: () => Promise<T>) => {
    asked = change
    writePage()
    try {
      const done = await work()
      asked = null
      return done
    } catch (error) {
      if (error instanceof Refused) asked = null // else it is not known whether it was done
      throw error
    } finally {
      writePage()
    }
  }

  /** `work`: a save, with its mark kept until the answer is there. */
  const marked = async <T>(mine: NonNullable<typeof sent>, work: () => Promise<T>) => {
    sent = mine
    writePage()
    try {
      const done = await work()
      sent = null
      return done
    } catch (error) {
      if (error instanceof Refused) sent = null
      throw error
    }
  }

  /** The page was loaded anew before the answer to a change of its comic came. Under a new name the
   * page goes on as it is. Its number may be another page's now: the one that has it is opened, or,
   * with changes on it that were not saved, it is a page of its own; nothing is written over. */
  let finding: Promise<void> | null = null
  const whatBecame = async (change: Asked) => {
    const { project, name } = change
    set({ busy: true, error: null })
    try {
      for (let turn = 0; !get().options && turn < 300; turn += 1) await new Promise((done) => setTimeout(done, 30))
      if (!get().options) return set({ busy: false })
      // The server may be at it still. An order of no pages changes nothing and waits for its turn.
      await api.changeComic('arrange', { project, order: [] }).catch((error: unknown) => {
        if (!(error instanceof Refused)) throw error
      })
      const { pages } = await api.savedPages()
      const has = (one: string) => pages.some((entry) => entry.project === one)
      leftAsked = null
      const { savedAs, signs } = get()
      if (name !== undefined) {
        if (!has(project) && has(folderName(name))) renamed(project, folderName(name))
      } else if (savedAs?.project === project) {
        if (signs[pageKey(savedAs)] !== signOf(get())) set({ savedAs: null })
        else {
          const left = pages.filter((entry) => entry.project === project).sort((a, b) => a.number - b.number)
          const next = left.find((entry) => entry.number === savedAs.number) ?? left[0]
          if (!next) return await blankPage(NEW_PAGE.project, 1)
          return await openPage(await api.loadPage(project, next.number), false, false, true)
        }
      }
      await compose()
    } catch (error) {
      leftAsked = change // the next change of the page asks again
      fail(error)
    } finally {
      finding = null
    }
  }

  /** Build the page again from its layout and images; then letter it as any image. */
  const compose = async (): Promise<void> => {
    if (leftAsked) return (finding ??= whatBecame(leftAsked))
    if (composing) {
      composeAgain = true
      return
    }
    composing = true
    set({ busy: true, error: null })
    let warnings: string[] = []
    try {
      const held = get().slots.page
      const result = await api.composePage(held?.session ?? null, get().page)
      warnings = result.warnings.filter(untold)
      // Images the server no longer has (it was restarted): those from the outputs folder are opened again.
      const lost = [
        ...result.missing.map((id) => get().page.panels[id]).filter(Boolean),
        ...get().page.tray.filter((image) => result.gone.includes(image.session)),
      ] as PageImage[]
      const fresh: Record<string, PageImage> = {}
      for (const image of lost) {
        for (const path of [image.path, (image as PanelFill).kept]) {
          if (!path || fresh[image.session]) continue
          try {
            const opened = await api.openOutput(path)
            fresh[image.session] = { ...image, session: opened.session, width: opened.width, height: opened.height }
          } catch (error) {
            // Gone from the folder too: the panel is left empty below. A request that failed says
            // nothing of the file: the page stays as it is.
            if (!(error instanceof Refused && (error.status === 404 || error.status === 400))) throw error
          }
        }
      }
      const reopened = Object.keys(fresh).length > 0
      if (reopened) {
        warnings = warnings.filter((note) => !note.includes('gone from memory'))
        composeAgain = true
      }
      set((state) => {
        const slot = state.slots.page
        let base = slot && slot.session === result.session ? slot : slotOf(result)
        if (base !== slot && savedLettering) {
          // The page built for the first time since the window opened: what was lettered on it comes back.
          base = { ...base, pins: savedLettering.pins ?? {}, regions: savedLettering.regions, flags: savedLettering.flags ?? {} }
          savedLettering = null
        } else if (base !== slot && slot) {
          // The server lost the page itself while it was open here: its lettering and its steps go to the new one.
          base = { ...base, pins: slot.pins, regions: slot.regions, flags: slot.flags }
          for (const entry of [...past, ...future]) if (entry.source === 'page' && entry.session === slot.session) entry.session = result.session
          wantedFollows('page', slot.session, result.session)
        }
        const panels: Record<string, PanelFill> = {}
        for (const [id, fill] of Object.entries(state.page.panels)) {
          // An image the server no longer has and that cannot be opened again: the panel is empty now, and says so.
          if (fresh[fill.session]) panels[id] = { ...fill, ...fresh[fill.session], cx: fill.cx, cy: fill.cy, zoom: fill.zoom }
          else if (!result.missing.includes(id)) panels[id] = fill
        }
        const tray = state.page.tray
          .map((image) => fresh[image.session] ?? image)
          .filter((image) => !result.gone.includes(image.session))
        const changed = result.missing.length > 0 || result.gone.length > 0
        return {
          busy: false,
          pageInfo: result.panels,
          page: changed ? { ...state.page, panels, tray, lost: [...(state.page.lost ?? []), ...result.missing].filter((id) => !panels[id]) } : state.page,
          slots: { ...state.slots, page: { ...base, width: result.width, height: result.height, revision: result.revision, applied: '' } },
        }
      })
      if (get().source === 'page' && !reopened) await get().render({ record: false })
    } catch (error) {
      fail(error)
    } finally {
      composing = false
      if (warnings.length)
        set((state) => ({ status: [state.status, ...warnings].filter(Boolean).join(' · '), warning: true }))
      if (composeAgain) {
        composeAgain = false
        void compose()
      }
    }
  }

  /** A page change: a step undo takes back (unless `record` is false), then the page is built again. */
  const changePageDoc = (change: Partial<PageDoc>, record: boolean | HistoryEntry = true) => {
    if (record) {
      past.push(record === true ? liveEntry() : record)
      if (past.length > HISTORY_LIMIT) past.splice(0, past.length - HISTORY_LIMIT)
      future = []
      syncHistoryFlags()
    }
    set((state) => ({ page: { ...state.page, ...change } }))
    void compose()
  }

  /** A page opened from a file replaces the one being built: a new start, with nothing to take back. */
  /** `saved`: it is a saved page. Said at once, not after the page is built: what is changed meanwhile is a change. */
  const openPage = async (opened: OpenedPage, place: boolean, undoable = false, saved = false) => {
    await fontsRead // a font installed a moment ago is one of the editor's
    sent = null
    // The picture was asked for while the page was on its way: its words and look stay the picture's.
    leaveFor('page')
    const now = get()
    const doc: PageDoc = { ...NEW_PAGE, ...opened.page, tray: withTray(now.page.tray, opened.tray) } as PageDoc
    if (!doc.font) delete doc.font
    // Areas from a spec come without outlines: a bubble's is its template's.
    const regions = opened.lettering.regions.map((region) =>
      region.template && !region.shapes.length ? { ...region, shapes: bubbleShapes(region.template) } : region,
    )
    if (undoable) {
      past.push(liveEntry())
      if (past.length > HISTORY_LIMIT) past.splice(0, past.length - HISTORY_LIMIT)
    } else past = []
    // The page's own words and look; those of the page Letter held stay with that page, for Undo.
    const settings = wholeLook(opened.lettering.settings)
    set({ ...NO_WORDS, ...opened.lettering.texts, settings })
    persist()
    future = []
    syncHistoryFlags()
    set((state) => ({
      page: doc,
      panel: null,
      region: null,
      selected: null,
      source: 'page',
      tool: 'panels',
      slots: state.slots.page ? { ...state.slots, page: { ...state.slots.page, pins: opened.lettering.pins ?? {}, regions, flags: opened.lettering.flags ?? {} } } : state.slots,
    }))
    if (!get().slots.page) savedLettering = { pins: opened.lettering.pins ?? {}, regions, flags: opened.lettering.flags ?? {} }
    const at = saved ? { project: doc.project, number: doc.number, stamp: opened.stamp } : null
    set((state) => ({ savedAs: at, signs: at ? { ...state.signs, [pageKey(at)]: signOf(state) } : state.signs }))
    await compose()
    if (place) await get().autoPlace()
    const told = [goneFonts(settings, regions, doc.font), ...opened.warnings].filter(Boolean)
    const notes = told.length ? ` · ${told.join(' · ')}` : ''
    set((state) => ({ busy: false, status: `${t('Opened {0} / page {1}', doc.project, doc.number)}${notes}${state.status ? ` · ${state.status}` : ''}`, warning: state.warning || told.length > 0 }))
  }

  /** Where an image goes when no panel is named: the picked panel, else the first empty one in reading order. */
  const targetPanel = (id?: string | null): string | null => {
    const { page, panel } = get()
    if (id && layoutRects(page).rects[id]) return id
    if (panel && layoutRects(page).rects[panel]) return panel
    return readingOrder(layoutRects(page).rects, page.gutter).find((candidate) => !page.panels[candidate]) ?? null
  }

  /** The page is built, its lettering drawn and nothing is being typed. */
  const settled = async () => {
    await new Promise((done) => setTimeout(done, 0))
    get().commit()
    while (get().busy || composing || rendering || finding) await new Promise((done) => setTimeout(done, 30))
  }

  /** Whether the open page has empty panels only because their pictures are gone, while its saved copy has them. */
  const poorer = async () => {
    const { page, savedAs, signs } = get()
    if (!savedAs) return false
    if (emptied(page)) return true
    if (signs[pageKey(savedAs)] !== undefined) return false
    // Left by a program that did not write down what was lost: the saved copy tells.
    try {
      const copy = await api.loadPage(savedAs.project, savedAs.number)
      return Object.keys(copy.page.panels ?? {}).some((id) => !page.panels[id])
    } catch (error) {
      if (isGone(error)) return false
      throw error
    }
  }

  /** The place after the last saved page of a comic, and the comic's name as it is there. */
  const nextPlace = async (name: string) => {
    const { pages } = await api.savedPages()
    const project = comicNamed(pages, name)
    return { project, number: Math.max(0, ...pages.filter((entry) => entry.project === project).map((entry) => entry.number)) + 1 }
  }

  /** Whether the save that was not answered was of the page that stands here. */
  const sentHere = (page: PageDoc) => sent !== null && sent.project === page.project && sent.number === page.number

  /** Save the open page into its comic. Of a turn of the strip, or inside one: it does not wait for it. */
  let saving: Promise<unknown> = Promise.resolve()
  const saveOnce = async () => {
    await settled()
    const { page } = get()
    let { savedAs } = get()
    const was = savedAs
    try {
      // Without pictures its saved copy still has, it is a page of its own.
      if (await poorer()) savedAs = null
    } catch (error) {
      fail(error)
      return false
    }
    if (!savedAs && !(!was && sentHere(page))) {
      // A page's place is after the last one of its comic. Not a step of the page: nothing is drawn anew.
      const { project, number } = await nextPlace(page.project)
      if (number > MOST_PAGES) {
        set({ error: t('A comic holds up to {0} pages.', MOST_PAGES) })
        return false
      }
      const open = pageKey(get().page)
      set((state) => ({ page: { ...state.page, project, number } }))
      sameView(open)
    }
    if (!(await get().exportPage())) return false
    if (was && !savedAs) {
      useWorks.setState({ notice: t('Page {0} stays as it was saved: this one lacks some of its pictures and became page {1}.', was.number, get().page.number), noticeUndo: null })
    }
    await get().loadComics()
    return true
  }

  const saveOpen = () => {
    // One after another: a second press finds the page as the first left it, with its number.
    const mine = saving.then(saveOnce).catch((error: unknown) => {
      fail(error)
      return false
    })
    saving = mine
    return mine
  }

  /** Save the open page, shown or not, if it was changed since it was saved; false when that failed. */
  const keepIt = async () => {
    await saving
    await settled()
    if (!pageChanged(get())) return true
    try {
      if (await poorer()) {
        useWorks.setState({ notice: t('Page {0} was not saved here: some of its pictures are gone. Its copy in the comic is as it was.', get().page.number), noticeUndo: null })
        return true
      }
    } catch (error) {
      fail(error)
      return false
    }
    return saveOpen()
  }

  /** The changes of the strip go one after another, so that a quick second click finds the pages as the first left them. */
  let turn: Promise<void> = Promise.resolve()
  let leaving = 0 // the changes on their way that may open another page
  const inTurn = (work: () => Promise<void>, stays = false) => {
    if (!stays) leaving += 1
    turn = turn
      .then(() => finding)
      .then(work)
      .catch(fail)
      .then(() => {
        if (!stays) leaving -= 1
      })
    return turn
  }
  /** A picture put while another page is asked for goes on that one, not on the page being saved and left. */
  const arrived = async () => {
    while (leaving) await turn
  }
  /** A save asked for while a move, a renaming or a deletion is on its way comes after it, and finds
   * the page under the number and the name it has then. */
  const savedInTurn = async (save: () => Promise<boolean>) => {
    let done = false
    await inTurn(async () => {
      done = await save()
    }, true)
    return done
  }

  /** Open a saved page in place of the open one, whatever that holds. */
  const loadSaved = async (project: string, number: number, undoable = true) => {
    set({ busy: true, error: null })
    try {
      await openPage(await api.loadPage(project, number), false, undoable, true)
      void get().loadComics()
    } catch (error) {
      fail(error)
    }
  }

  /** Open a saved page once the open one is saved. The page is shown when it is there, not when its turn
   * comes: the picture asked for meanwhile stays shown, and what is written on it is the picture's. */
  const goTo = async (project: string, number: number, undoable = true) => {
    if (await keepIt()) await loadSaved(project, number, undoable)
  }

  /** An empty page on the same paper, cut as the open one, not saved yet; undo takes it back. */
  const blankPage = async (project: string, number: number) => {
    const { size, margin, gutter, border, background, layout, print, font } = get().page
    await openPage({ page: { size, margin, gutter, border, background, layout, print, font, project, number, panels: {} }, lettering: { pins: {}, regions: [], settings: lookOf('page') }, tray: [], warnings: [] }, false, true)
  }

  /** Ask the server for a change of the comic's pages. The open page is saved first, and everything
   * that names pages by number follows: the open page, the steps of undo, what is known of each. */
  const changeComic = async (what: Parameters<typeof api.changeComic>[0], body: { number?: number; order?: number[]; seen?: string }, project = get().page.project) => {
    if (!(await keepIt())) return null
    try {
      const done = await asking(get().savedAs?.project === project ? { project } : null, async () => {
        const answer = await api.changeComic(what, { project, ...body })
        const moved = new Map(answer.moved)
        const gone = what === 'delete' ? body.number : undefined
        const follow = <T extends { project: string; number: number } | null | undefined>(at: T): T | null => {
          if (!at || at.project !== project) return at
          if (at.number === gone) return null
          const next = moved.get(at.number)
          return next ? { ...at, number: next } : at
        }
        for (const entry of [...past, ...future]) if (entry.savedAs) entry.savedAs = follow(entry.savedAs)
        const open = pageKey(get().page)
        set((state) => {
          const signs: Record<string, string> = {}
          for (const [key, sign] of Object.entries(state.signs)) {
            const at = follow({ project: key.slice(0, key.lastIndexOf('/')), number: Number(key.slice(key.lastIndexOf('/') + 1)) })
            if (at) signs[pageKey(at)] = sign
          }
          const savedAs = follow(state.savedAs)
          return { savedAs, signs, page: savedAs ? { ...state.page, number: savedAs.number } : state.page }
        })
        sameView(open)
        return answer
      })
      await get().loadComics()
      // The tray's pictures of pages follow their pages too.
      window.dispatchEvent(new Event('nyx:comic-pages'))
      return done
    } catch (error) {
      fail(error)
      await get().loadComics()
      return null
    }
  }

  /** What a comic held is gone from the steps of Undo and from what is known of each page. */
  const forgetComic = (project: string) => {
    for (const entry of [...past, ...future]) if (entry.savedAs?.project === project) entry.savedAs = null
    set((state) => ({
      signs: Object.fromEntries(Object.entries(state.signs).filter(([key]) => key.slice(0, key.lastIndexOf('/')) !== project)),
      savedAs: state.savedAs?.project === project ? null : state.savedAs,
      deletedFrom: state.deletedFrom === project ? null : state.deletedFrom,
    }))
  }

  /** The comic a first try is saved into does not stay in the list with nothing on its pages. */
  const tidied = async (left: string) => {
    if (left !== NEW_PAGE.project || folderName(get().page.project) === left || !(get().comics ?? []).some((entry) => entry.project === left)) return
    if (!(await api.wholeComic('tidy', { project: left })).gone) return
    forgetComic(left)
    await get().loadComics()
  }

  return {
    options: null,
    embedded: false,
    comfy: false,
    source: 'own',
    slots: { generation: null, own: null, page: null },
    hostImage: null,
    text: '',
    caption: '',
    sfx: '',
    settings: {},
    auto: false,
    open: { pictures: true, panel: true, layout: true, page: false, objects: true, bubbles: true, caption: false, sfx: false, all: false },
    showOriginal: false,
    showFrames: true,
    selected: null,
    tool: 'off',
    brush: 0.12,
    region: null,
    nudge: null,
    hover: null,
    ...savedMarks(),
    stamp: { shape: 'oval', tail: 'down-left', fill: 'light', angle: 0 },
    paint: { kind: 'text', look: 'bar', soft: 0 },
    editing: null,
    draft: null,
    live: null,
    settled: 0,
    busy: false,
    status: '',
    warning: false,
    error: null,
    canUndo: false,
    canRedo: false,
    page: savedPage(),
    pageInfo: [],
    panel: null,
    picturesFrom: 'tray',
    comics: null,
    comicsFailed: false,
    deletedFrom: null,
    signs: leftSavedAs && leftSign !== null ? { [pageKey(leftSavedAs)]: leftSign } : {},
    savedAs: leftSavedAs,
    pending: null,

    start:async (embedded) => {
      try {
        const options = await api.options()
        // The comic page was asked for while the options were on their way: it stays, with its words.
        const onPage = get().source === 'page'
        usual = options.settings
        defaults = options.defaults
        const kept = savedLettering?.settings
        if (looks.page) looks.page = wholeLook(looks.page)
        set({
          options,
          embedded,
          source: onPage ? 'page' : embedded ? 'generation' : 'own',
          settings: (onPage && looks.page) || usual,
          auto: options.auto.enabled,
          // The texts come back only while they are being lettered onto new images:
          // then the fields must show what the host is using.
          ...(onPage
            ? {}
            : {
                text: options.auto.enabled ? options.auto.text : '',
                caption: options.auto.enabled ? options.auto.caption : '',
                sfx: options.auto.enabled ? options.auto.sfx : '',
              }),
        })
        // The page left open by a version that kept no look with it is not a changed one for that.
        const at = get().savedAs
        if (at && leftSign !== null && !kept && leftSign === signOf(get(), false)) set((state) => ({ signs: { ...state.signs, [pageKey(at)]: signOf(state) } }))
        if (onPage && get().slots.page) void get().render({ record: false })
      } catch (error) {
        fail(error)
      }
    },

    setSource: (source) => {
      get().commit()
      const slot = get().slots[source]
      leaveFor(source)
      set((state) => ({
        error: null,
        status: slot?.status ?? '',
        warning: slot?.warning ?? false,
        // A page opens on its panels; the panels tool is the page's alone.
        tool: source === 'page' ? 'panels' : state.tool === 'panels' ? 'off' : state.tool,
        selected: null,
        region: null,
        editing: null,
      }))
      if (source === 'page' && !slot) {
        void compose()
        return
      }
      void get().render({ record: false })
    },

    hostOpened: async (image, node) => {
      opened += 1
      const mine = opened // the host says it on READY and on every opening: only the latest call's answer counts
      set({ hostImage: image, error: null })
      if (node) {
        // What the node holds wins over what the page had: its widgets may have been changed by hand.
        const now = get()
        const held = now.slots.generation
        const mine = {
          texts: { text: now.text, caption: now.caption, sfx: now.sfx },
          settings: now.settings,
          layout: held ? { pins: held.pins, regions: held.regions } : nodeLayout,
        }
        const theirs = { texts: node.texts, settings: { ...(now.options?.defaults ?? {}), ...node.settings }, layout: node.layout }
        if (stable(mine) !== stable(theirs)) {
          // The node was changed outside the editor: the steps taken here no longer lead back to it.
          past = []
          future = []
          syncHistoryFlags()
        }
        nodeLayout = node.layout
        set((state) => ({
          comfy: true,
          auto: false,
          text: node.texts.text,
          caption: node.texts.caption,
          sfx: node.texts.sfx,
          settings: { ...(state.options?.defaults ?? {}), ...node.settings },
        }))
      }
      if (!image.url && !node) {
        set((state) => ({ slots: { ...state.slots, generation: null } }))
        return
      }
      set({ busy: true })
      try {
        let created: NewSession
        const held = get().slots.generation
        try {
          // The host keeps the images of the last generation as they were before any lettering.
          const answer = await api.lastGeneration(image.tab, image.index, image.count, held?.origin, held?.session)
          if (mine !== opened) return // a newer opening has taken over
          if ('same' in answer) {
            // The image that is already open: what was placed and drawn on it stays, but in ComfyUI
            // the node's layout may have been changed outside the editor, and that one wins.
            set((state) => ({
              busy: false,
              slots: state.slots.generation && node
                ? { ...state.slots, generation: { ...state.slots.generation, pins: node.layout.pins, regions: node.layout.regions } }
                : state.slots,
            }))
            await get().render({ record: false })
            return
          }
          created = answer
        } catch (error) {
          if (!image.url) {
            // ComfyUI: the node has not run yet, so there is no image of its own to show.
            set((state) => ({ busy: false, slots: { ...state.slots, generation: null } }))
            return
          }
          void error
          // Not from the last generation (or the host was restarted): take what the gallery shows.
          const blob = await fetch(image.url).then((response) => {
            if (!response.ok) throw new Error(t('Could not read the image from the gallery.'))
            return response.blob()
          })
          created = await api.upload(blob, 'generation')
        }
        if (mine !== opened) return
        set((state) => ({
          busy: false,
          region: null,
          selected: null,
          slots: {
            ...state.slots,
            // In ComfyUI the layout the node holds goes onto the image the node last saw.
            generation: { ...slotOf(created), origin: created.origin, ...(node ? { pins: node.layout.pins, regions: node.layout.regions } : {}) },
          },
        }))
        await get().render({ record: false })
      } catch (error) {
        fail(error)
      }
    },

    dropOwn: () => {
      opening += 1
      ownFile = null
      set((state) => ({ region: null, selected: null, editing: null, draft: null, live: null, slots: { ...state.slots, own: null } }))
    },

    readFonts: () => {
      fontsRead = api.options().then(
        (options) => set({ options }),
        () => undefined, // the list that is there stays
      )
      return fontsRead
    },

    loadFile: async (file, name, of) => {
      opening += 1
      const mine = opening
      // Opened behind a page (the picture of the tray): what went wrong with the page stays said.
      set((state) => ({ busy: true, error: state.source === 'page' ? state.error : null }))
      try {
        const created = await api.upload(file, name)
        if (mine !== opening) return false
        ownFile = { session: created.session, file, name }
        set((state) => ({ busy: false, region: null, selected: null, editing: null, draft: null, live: null, slots: { ...state.slots, own: { ...slotOf(created), of } } }))
        await get().render({ record: false })
        return true
      } catch (error) {
        if (mine !== opening) return false
        get().dropOwn()
        fail(error)
        return false
      }
    },

    setField: (field, value) => {
      set({ [field]: value } as Pick<State, 'text' | 'caption' | 'sfx'>)
      persist()
    },

    setSetting: (key, value, render = true) => {
      set((state) => ({ settings: { ...state.settings, [key]: value } }))
      usual = { ...usual, [key]: value }
      persist()
      if (render) void get().render()
    },

    setAuto: (value) => {
      set({ auto: value })
      persist()
    },

    setOpen: (id, value) => set((state) => ({ open: { ...state.open, [id]: value } })),
    setShowOriginal: (value) => set({ showOriginal: value, nudge: null }),
    setShowFrames: (value) => set({ showFrames: value, nudge: null }),

    moveEffects: () => {
      const current = Number(get().settings.sfx_seed) || 0
      get().setSetting('sfx_seed', current + 1)
    },

    select: (id) => {
      if (id !== get().selected) get().commit()
      set((state) => ({ selected: id, region: id === null ? state.region : null }))
    },

    choose: (key) => {
      const area = areaOf(key)
      if (area) get().pickRegion(area)
      else {
        if (key !== get().selected) get().commit()
        set({ selected: key, region: null })
      }
    },

    edit: (key) => {
      get().choose(key)
      set({ editing: key })
    },

    type: (key, text) => set({ draft: { key, text } }),

    commit: () => {
      viewed()
      if (get().editing) set({ editing: null })
      get().take()
    },

    take: () => {
      const { draft } = get()
      if (!draft) return
      set({ draft: null })
      get().setText(draft.key, draft.text)
    },

    setText: (key, text) => {
      const state = get()
      const slot = state.slots[state.source]
      if (!slot || text === textOf(state, key)) return
      const area = areaOf(key)
      if (area) {
        get().changeRegion(area, { text }, false)
        const region = get().slots[state.source]?.regions.find((candidate) => candidate.id === area)
        // An area the engine places is placed as soon as its text is in: its panel is placed again.
        const panel = state.source === 'page' && region?.auto && text.trim() ? state.panelOf(region) : null
        if (panel) void state.autoPlace([panel])
        else void state.render()
        return
      }
      if (key === 'caption') state.setField('caption', text)
      else if (key.startsWith('sfx:')) {
        const lines = effectLines(state.sfx)
        const number = Math.min(numberIn(key, 'sfx'), lines.length)
        const line = text.trim().replace(/\s*\n\s*/g, ' ')
        if (!line) {
          state.remove(key)
          return
        }
        lines[number] = line
        state.setField('sfx', lines.join('\n'))
      } else {
        const bubble = numberIn(key, 'bubble')
        state.setField('text', putLine(state.text, fatesOf(state, slot), bubble, writeLine(bubbleLine(state, bubble).size, text)))
      }
      void state.render()
    },

    setLineSize: (bubble, size) => {
      const state = get()
      const slot = state.slots[state.source]
      if (!slot) return
      state.setField('text', putLine(state.text, fatesOf(state, slot), bubble, writeLine(size, bubbleLine(state, bubble).text)))
      void state.render()
    },

    setFlag: (key, change) => {
      set((state) => {
        const slot = state.slots[state.source]
        if (!slot) return {}
        return { slots: { ...state.slots, [state.source]: { ...slot, flags: { ...slot.flags, [key]: { ...slot.flags[key], ...change } } } } }
      })
      if ('hidden' in change) void get().render()
    },

    duplicate: (key) => {
      get().commit()
      const state = get()
      const slot = state.slots[state.source]
      if (!slot) return
      if (key.startsWith('sfx:')) {
        const lines = effectLines(state.sfx)
        const line = lines[numberIn(key, 'sfx')]
        if (!line) return
        state.setField('sfx', [...lines, line].join('\n'))
        set({ selected: `sfx:${lines.length}`, region: null })
        void state.render()
        return
      }
      const step = Math.round(0.03 * Math.min(slot.width, slot.height))
      const away = ([x, y]: [number, number]): [number, number] => [x + step, y + step]
      const moved = ([x0, y0, x1, y1]: Box): Box => [x0 + step, y0 + step, x1 + step, y1 + step]
      const id = newId()
      let copy: Region
      const area = areaOf(key)
      const source = slot.regions.find((region) => region.id === area)
      if (source) {
        const { template } = source
        copy = {
          ...source,
          id,
          auto: false,
          shapes: source.shapes.map((shape) => ({ ...shape, points: shape.points.map(away) })),
          ...(template ? { template: { ...template, box: moved(template.box), ...(template.tip ? { tip: away(template.tip) } : {}) } } : {}),
        }
      } else {
        // There is one caption, and a bubble of the art is the art's: the copy is an object put by hand.
        const item = slot.items.find((entry) => entry.id === 'caption')
        const box = key === 'caption' ? item?.box : slot.bubbles[numberIn(key, 'bubble')]
        if (!box) return
        const text = textOf(state, key)
        const drawn = key !== 'caption' || item?.kind === 'balloon'
        const template: BubbleTemplate = { shape: 'oval', tail: 'none', box: moved(box) }
        copy = drawn
          ? { id, kind: 'text', shapes: bubbleShapes(template), text, fill: 'light', template }
          : { id, kind: 'text', shapes: [boxShape(moved(box))], text, fill: 'none' }
      }
      // Right in front of what it is a copy of.
      const at = source ? slot.regions.indexOf(source) + 1 : slot.regions.length
      const regions = [...slot.regions.slice(0, at), copy, ...slot.regions.slice(at)]
      set({ region: id, selected: null, slots: { ...state.slots, [state.source]: { ...slot, regions } } })
      void get().render()
    },

    remove: (key) => {
      set({ draft: null, editing: null })
      const state = get()
      const slot = state.slots[state.source]
      if (!slot) return
      const area = areaOf(key)
      if (area) {
        state.removeRegion(area)
        return
      }
      const number = numberIn(key, 'sfx')
      if (number >= 0) {
        const lines = effectLines(state.sfx)
        lines.splice(number, 1)
        set({ slots: { ...state.slots, [state.source]: { ...slot, pins: withoutEffect(slot.pins, number), flags: withoutEffect(slot.flags, number) } } })
        state.setField('sfx', lines.join('\n'))
      } else if (key === 'caption') {
        const { caption: _pin, ...pins } = slot.pins
        const { caption: _flag, ...flags } = slot.flags
        set({ slots: { ...state.slots, [state.source]: { ...slot, pins, flags } } })
        state.setField('caption', '')
      } else state.setField('text', putLine(state.text, fatesOf(state, slot), numberIn(key, 'bubble'), ''))
      set({ selected: null })
      void get().render()
    },

    orderRegion: (id, to) => {
      const state = get()
      const slot = state.slots[state.source]
      const from = slot ? slot.regions.findIndex((region) => region.id === id) : -1
      if (!slot || from < 0 || to < 0 || to >= slot.regions.length || to === from) return
      const regions = [...slot.regions]
      regions.splice(to, 0, ...regions.splice(from, 1))
      set({ slots: { ...state.slots, [state.source]: { ...slot, regions } } })
      void state.render()
    },

    setLive: (region) => set({ live: region }),

    fitRegion: (id, box) => {
      const region = get().slots[get().source]?.regions.find((candidate) => candidate.id === id)
      if (region && bodyOf(region)) get().changeRegion(id, { ...fitted(region, box), auto: false })
    },

    setPin: (id, pin) => {
      set((state) => {
        const slot = state.slots[state.source]
        if (!slot) return {}
        return { slots: { ...state.slots, [state.source]: { ...slot, pins: { ...slot.pins, [id]: pin } } } }
      })
      void get().render()
    },

    clearPins: (id) => {
      set((state) => {
        const slot = state.slots[state.source]
        if (!slot) return {}
        const pins = { ...slot.pins }
        if (id) delete pins[id]
        return { slots: { ...state.slots, [state.source]: { ...slot, pins: id ? pins : {} } } }
      })
      void get().render()
    },

    // A drag of an area under way has no end to wait for once the tool changes: its picture goes with it.
    // A drawing tool starts something new: nothing stays picked. The eraser and the brush go on with the area picked.
    setTool: (tool) => {
      get().commit()
      set((state) => ({ tool, selected: null, nudge: null, live: null, region: tool === 'off' || tool === 'brush' || tool === 'eraser' ? state.region : null }))
    },
    setBrush: (brush) => set({ brush }),
    pickRegion: (id) => {
      if (id !== get().region) get().commit()
      set((state) => ({ region: id, selected: id === null ? state.selected : null }))
    },
    setNudge: (nudge) => set({ nudge }),
    setHover: (id) => set({ hover: id }),
    useMark: (symbol) => {
      set((state) => ({ recentMarks: [symbol, ...state.recentMarks.filter((mark) => mark !== symbol)].slice(0, 6) }))
      keepMarks(get())
    },
    likeMark: (symbol) => {
      set((state) => ({
        favouriteMarks: state.favouriteMarks.includes(symbol) ? state.favouriteMarks.filter((mark) => mark !== symbol) : [...state.favouriteMarks, symbol],
      }))
      keepMarks(get())
    },
    setStamp: (change) => set((state) => ({ stamp: { ...state.stamp, ...change } })),
    setPaint: (change) =>
      set((state) => {
        const kind = change.kind ?? state.paint.kind
        // Another kind starts on its own first look; a look given with it (or alone) wins.
        const look = change.look ?? (change.kind ? firstLook(change.kind) : undefined) ?? state.paint.look
        return { paint: { kind, look, soft: change.soft ?? state.paint.soft } }
      }),

    addBubble: (box) => {
      const state = get()
      const slot = state.slots[state.source]
      if (!slot) return
      const id = newId()
      const { shape, tail, fill, line, line_width, angle } = state.stamp
      const template: BubbleTemplate = { shape, tail, box, ...(angle ? { angle } : {}) }
      const region: Region = {
        id, kind: 'text', shapes: bubbleShapes(template), text: '', fill, template,
        ...(angle ? { rotation: -angle } : {}), ...(line ? { line } : {}), ...(line_width === undefined ? {} : { line_width }),
      }
      // The arrow is back in hand: the new bubble is typed in, moved and pulled at once.
      set({ region: id, selected: null, editing: areaKey(id), tool: 'off', slots: { ...state.slots, [state.source]: { ...slot, regions: [...slot.regions, region] } } })
      void get().render()
    },

    reshape: (id, change) => {
      const slot = get().slots[get().source]
      const region = slot?.regions.find((candidate) => candidate.id === id)
      if (!region || !region.template) return
      const template = { ...region.template, ...change }
      // A side given to the tail: it no longer points at a place.
      if (change.tail) delete template.tip
      // What was painted or rubbed out on the bubble stays: only its own outline is drawn again.
      get().changeRegion(id, { template, shapes: [...bubbleShapes(template), ...extraShapes(region)] })
    },

    moveRegion: (id, dx, dy) => {
      const slot = get().slots[get().source]
      const region = slot?.regions.find((candidate) => candidate.id === id)
      if (!region) return
      const moved = (points: [number, number][]) =>
        points.map(([x, y]) => [Math.round((x + dx) * 10) / 10, Math.round((y + dy) * 10) / 10] as [number, number])
      set({ nudge: null })
      const box = region.template?.box
      const template: BubbleTemplate | undefined =
        region.template && box ? { ...region.template, box: [box[0] + dx, box[1] + dy, box[2] + dx, box[3] + dy] } : undefined
      // Moved by hand: the placement engine leaves it where it is from now on. A tail to a point
      // keeps pointing there: the bubble's outline is drawn again around its new place.
      get().changeRegion(id, {
        auto: false,
        shapes:
          template?.tip
            ? [...bubbleShapes(template), ...extraShapes(region).map((shape) => ({ ...shape, points: moved(shape.points) }))]
            : region.shapes.map((shape) => ({ ...shape, points: moved(shape.points) })),
        template,
      })
    },

    transformRegion: (id, factor, turn) => {
      const slot = get().slots[get().source]
      const region = slot?.regions.find((candidate) => candidate.id === id)
      const box = region ? boxOf(region.shapes) : null
      if (!region || !box) return
      set({ nudge: null })
      // The text tilts counter-clockwise for a positive number; the area turns clockwise.
      let rotation = (region.rotation ?? 0) - turn
      while (rotation > 180) rotation -= 360
      while (rotation < -180) rotation += 360
      const change: Partial<Region> = turn ? { rotation: Math.round(rotation * 2) / 2, auto: false } : { auto: false }
      if (region.template) {
        const [x0, y0, x1, y1] = region.template.box
        const cx = (x0 + x1) / 2
        const cy = (y0 + y1) / 2
        const template = {
          ...region.template,
          box: [cx - ((x1 - x0) / 2) * factor, cy - ((y1 - y0) / 2) * factor, cx + ((x1 - x0) / 2) * factor, cy + ((y1 - y0) / 2) * factor] as [number, number, number, number],
          angle: (region.template.angle ?? 0) + turn,
        }
        // What was painted on the bubble goes with it, larger or smaller and turned as it is.
        const extra = extraShapes(region).map((shape) =>
          shape.type === 'polygon'
            ? { ...shape, points: turned(shape.points, cx, cy, turn, factor) }
            : { ...shape, points: turned(shape.points, cx, cy, turn, factor), width: Math.max(2, shape.width * factor) },
        )
        get().changeRegion(id, { ...change, template, shapes: [...bubbleShapes(template), ...extra] })
        return
      }
      const cx = (box[0] + box[2]) / 2
      const cy = (box[1] + box[3]) / 2
      get().changeRegion(id, {
        ...change,
        shapes: region.shapes.map((shape) =>
          shape.type === 'polygon'
            ? { ...shape, points: turned(shape.points, cx, cy, turn, factor) }
            : { ...shape, points: turned(shape.points, cx, cy, turn, factor), width: Math.max(2, shape.width * factor) },
        ),
      })
    },

    addShape: (shape) => {
      const state = get()
      const slot = state.slots[state.source]
      if (!slot) return
      const picked = slot.regions.find((region) => region.id === state.region)
      const free = ({ id }: Region) => !slot.flags[areaKey(id)]?.locked && !slot.flags[areaKey(id)]?.hidden
      let regions: Region[]
      let id = state.region
      if (shape.type === 'erase') {
        // The eraser rubs out whatever it passes over, in every area, as in a paint program.
        if (!slot.regions.length) return
        // What is locked or hidden is left alone.
        regions = slot.regions.map((region) => (free(region) && touches(region, { ...shape, type: 'stroke' }) ? { ...region, shapes: [...region.shapes, shape] } : region))
      } else if (picked && free(picked) && touches(picked, shape)) {
        // More paint on the picked area. An area painted in several goes is a shape to
        // fill, not a line to write along.
        regions = slot.regions.map((region) =>
          region === picked ? { ...region, shapes: [...region.shapes, shape], follow: false } : region,
        )
      } else {
        // Paint away from the picked area starts a new one: one area per bubble, each with its own text.
        id = newId()
        // What is painted with the brush is a line to write along; an outline is a shape to fill.
        // Only text and effects are written along a line: a mark or a covered area is a shape.
        const { kind, look, soft } = state.paint
        const written = kind === 'text' || kind === 'sfx'
        regions = [
          ...slot.regions,
          { id, kind, shapes: [shape], text: '', fill: 'none', follow: written && isLine(shape), ...(LOOKS[kind] ? { look } : {}), ...(soft && (kind === 'censor' || kind === 'tone') ? { soft } : {}) },
        ]
      }
      set({ region: id, selected: null, slots: { ...state.slots, [state.source]: { ...slot, regions } } })
      void get().render()
    },

    changeRegion: (id, change, render = true) => {
      set((state) => {
        const slot = state.slots[state.source]
        if (!slot) return {}
        const regions = slot.regions.map((region) => (region.id === id ? { ...region, ...change } : region))
        return { slots: { ...state.slots, [state.source]: { ...slot, regions } } }
      })
      if (render) void get().render()
    },

    removeRegion: (id) => {
      set((state) => {
        const slot = state.slots[state.source]
        if (!slot) return {}
        return {
          region: state.region === id ? null : state.region,
          slots: { ...state.slots, [state.source]: { ...slot, regions: slot.regions.filter((region) => region.id !== id) } },
        }
      })
      void get().render()
    },

    undoShape: (id) => {
      const state = get()
      const slot = state.slots[state.source]
      const region = slot?.regions.find((candidate) => candidate.id === id)
      if (!slot || !region) return
      // The outline of a bubble made from a template is its template's, changed with its shape and tail: not a stroke to take back.
      if (region.template && region.shapes.length <= bubbleShapes(region.template).length) return
      const shapes = region.shapes.slice(0, -1)
      if (!shapes.some((shape) => shape.type !== 'erase')) {
        get().removeRegion(id)
        return
      }
      get().changeRegion(id, { shapes })
    },

    resetLook: (keepFonts) => {
      const { options, settings } = get()
      if (!options) return
      const next: Settings = { ...options.defaults }
      if (keepFonts) for (const key of FONT_KEYS) next[key] = settings[key]
      set({ settings: next })
      usual = next
      persist()
      void get().render()
    },

    render: async (options) => {
      const state = get()
      const slot = state.slots[state.source]
      if (!slot) return
      const { text, caption, sfx, settings, source } = state
      const signature = contentOf(slot, { text, caption, sfx }, settings)
      if (!options?.again) {
        // The step is kept when the change is made, also while an earlier one is still being drawn.
        const last = wanted[source]?.session === slot.session ? wanted[source].content : slot.applied
        if (options?.record !== false && last && signature !== last) {
          // What the image was to show until now is the step to go back to.
          const [oldText, oldCaption, oldSfx, oldSettings, oldPins, oldRegions, oldHidden] = JSON.parse(last) as [
            string,
            string,
            string,
            Settings,
            Slot['pins'],
            Region[],
            string[],
          ]
          past.push({
            text: oldText,
            caption: oldCaption,
            sfx: oldSfx,
            settings: oldSettings,
            source,
            session: slot.session,
            pins: oldPins,
            regions: oldRegions,
            hidden: oldHidden,
          })
          if (past.length > HISTORY_LIMIT) past.splice(0, past.length - HISTORY_LIMIT)
          future = []
        }
        want()
        syncHistoryFlags()
      }
      if (rendering) {
        renderAgain = true // drawn once more when the one under way is done
        return
      }
      if (signature === slot.applied) {
        set((now) => ({ settled: now.settled + 1 }))
        return
      }
      rendering = true
      set({ busy: true, error: null })
      try {
        const { status, warning } = await drawOnto(source, slot, { text, caption, sfx }, settings, state)
        set((now) => (now.slots[source]?.session === slot.session ? { busy: false, status, warning } : { busy: false }))
        if (get().comfy) persist()
        reopened = false
      } catch (error) {
        // The server has let go of the picture: it is opened there again, once, and drawn.
        if (!isGone(error) || !(await openAgain(source, slot).catch(() => false))) fail(error)
      } finally {
        rendering = false
        set((now) => ({ settled: now.settled + 1 }))
        if (renderAgain) {
          renderAgain = false
          void get().render({ again: true })
        }
      }
    },

    forgetOwn: () => {
      past = past.filter((entry) => entry.source !== 'own')
      future = future.filter((entry) => entry.source !== 'own')
      syncHistoryFlags()
    },

    undo: () => {
      const entry = past.pop()
      if (!entry) return
      future.push(liveEntry(entry.source))
      restore(entry)
    },

    redo: () => {
      const entry = future.pop()
      if (!entry) return
      past.push(liveEntry(entry.source))
      if (past.length > HISTORY_LIMIT) past.splice(0, past.length - HISTORY_LIMIT)
      restore(entry)
    },

    save: async () => {
      if (get().source === 'page') {
        await get().savePage()
        return
      }
      const slot = get().slots[get().source]
      if (!slot) return
      try {
        // Saved the way the host saves a generation of the tab the editor was opened from.
        const saved = await api.save(slot.session, get().hostImage?.tab ?? 'txt2img')
        set({ status: t('Saved to {0}', saved.path), warning: false, error: null })
      } catch (error) {
        fail(error)
      }
    },

    changePage: (change) => changePageDoc(change),

    resizePage: (size, print) => {
      const { page, slots } = get()
      if (stable([page.size, page.print]) === stable([size, print])) return
      const before = liveEntry()
      const made = onPaper(page, slots.page ?? savedLettering ?? { pins: {}, regions: [] }, size, print)
      // At once with the paper: the page on the screen is stretched to it until the new one is built.
      if (slots.page) set({ slots: { ...slots, page: { ...slots.page, ...made.places, width: size[0], height: size[1] } } })
      else if (savedLettering) savedLettering = { ...savedLettering, ...made.places }
      changePageDoc(made.page, before)
    },

    pickPanel: (id) => set({ panel: id }),

    setPanelView: (id, view) => {
      const { page } = get()
      const fill = page.panels[id]
      const rect = layoutRects(page).rects[id]
      if (!fill || !rect) return
      const settled = settledView([fill.width, fill.height], [rect[2] - rect[0], rect[3] - rect[1]], view)
      changePageDoc({ panels: { ...page.panels, [id]: { ...fill, ...settled } } })
    },

    fillPanelFile: async (id, file, name) => {
      await get().addFiles([new File([file], name, { type: file.type })], id)
    },

    fillPanelGeneration: (id) => {
      const slot = get().slots.generation
      if (!slot) {
        set({ error: t('There is no image from txt2img or img2img yet: open the editor from a generated image first.') })
        return
      }
      get().putImage({ session: slot.session, width: slot.width, height: slot.height, name: 'generation', origin: slot.origin }, id)
    },

    putImage: (image, id) => {
      if (leaving) return void arrived().then(() => get().putImage(image, id))
      const target = targetPanel(id)
      const { page } = get()
      const tray = withTray(page.tray, [image])
      if (!target) {
        changePageDoc({ tray }, false)
        set({ status: t('Every panel has an image: pick one to put this image in.'), warning: true })
        return
      }
      const panels = { ...page.panels, [target]: { ...image } }
      // Put without naming a panel (a click in Images): the next click fills the next empty panel.
      const next = id ? null : readingOrder(layoutRects(page).rects, page.gutter).find((candidate) => !panels[candidate])
      set({ panel: next ?? target })
      changePageDoc({ tray, panels })
    },

    addFiles: async (files, id) => {
      const images = files.filter((file) => file.type.startsWith('image/'))
      if (!images.length) return
      set({ busy: true, error: null })
      try {
        const added: PageImage[] = []
        const bad: string[] = []
        for (const file of images) {
          try {
            const created = await api.upload(file, file.name, true)
            added.push({ session: created.session, width: created.width, height: created.height, name: file.name })
          } catch (error) {
            // The others go in; which one did not is said below.
            bad.push(`${file.name} (${error instanceof Error ? error.message : String(error)})`)
          }
        }
        const notAdded = t('Not added: {0}', bad.join(', '))
        if (!added.length) {
          set({ busy: false, error: notAdded })
          return
        }
        set({ busy: false })
        await arrived()
        const { page } = get()
        const first = targetPanel(id)
        const panels = { ...page.panels }
        const empty = readingOrder(layoutRects(page).rects, page.gutter).filter((candidate) => !panels[candidate] && candidate !== first)
        const targets = first ? [first, ...empty] : empty
        added.forEach((image, index) => {
          if (targets[index]) panels[targets[index]] = { ...image }
        })
        if (first) set({ panel: first })
        const placed = Math.min(added.length, targets.length)
        changePageDoc({ tray: withTray(page.tray, added), panels }, placed > 0)
        if (added.length > placed) set({ status: t('{0} {0|image|images} went to Images only: no empty panel was left', added.length - placed), warning: false })
        if (bad.length) {
          // Said once the page is built: building it sets the line of its own.
          while (composing) await new Promise((done) => setTimeout(done, 50))
          set((state) => ({ status: [notAdded, state.status].filter(Boolean).join(' · '), warning: true }))
        }
      } catch (error) {
        fail(error)
      }
    },

    addGallery: async () => {
      const host = get().hostImage
      if (!host || !host.count) {
        set({ error: t('There is no generation to take images from: open the editor from a generated image first.') })
        return
      }
      set({ busy: true, error: null })
      const added: PageImage[] = []
      for (let index = 0; index < host.count; index += 1) {
        try {
          const answer = await api.lastGeneration(host.tab, index, host.count, undefined, undefined, true)
          if ('same' in answer) continue
          added.push({ session: answer.session, width: answer.width, height: answer.height, name: t('generation {0}', index + 1), origin: answer.origin })
        } catch {
          // the grid image of a batch, or an image the host no longer keeps
        }
      }
      set({ busy: false, status: added.length ? t('{0} images of the last generation are in Images.', added.length) : t('The host keeps no images of the last generation.') })
      if (added.length) changePageDoc({ tray: withTray(get().page.tray, added) }, false)
    },

    putPicture: async (picture, id) => {
      const known = get().page.tray.find((image) => image.picture === picture)
      if (known) {
        get().putImage(known, id)
        return
      }
      set({ busy: true, error: null })
      try {
        const { path, name } = await api.pagePicture(picture)
        const opened = await api.openOutput(path)
        set({ busy: false })
        get().putImage({ session: opened.session, width: opened.width, height: opened.height, name, path, picture }, id)
      } catch (error) {
        fail(error)
      }
    },

    removeFromTray: (session) => {
      changePageDoc({ tray: get().page.tray.filter((image) => image.session !== session) }, false)
    },

    clearPanel: (id) => {
      const panels = { ...get().page.panels }
      delete panels[id]
      changePageDoc({ panels })
    },

    useTemplate: (layout) => {
      const { page } = get()
      const next = applyTemplate(page.layout, page.panels, layout)
      set({ panel: null })
      changePageDoc(next)
    },

    splitPanel: (id, axis) => {
      const { page } = get()
      const done = splitPanel(page.layout, id, axis)
      if (!done) return
      // The panel keeps its view (fitted to its new shape); the new half shows the same image from its middle.
      const panels = { ...page.panels }
      const fill = panels[id]
      if (fill) panels[done.added] = { ...fill, cx: undefined, cy: undefined, zoom: undefined }
      set({ panel: id })
      changePageDoc({ layout: done.layout, panels })
    },

    mergePanel: (id) => {
      const { page } = get()
      const done = mergePanel(page.layout, id)
      if ('error' in done) {
        set({ error: done.error })
        return
      }
      const panels = { ...page.panels }
      // The joined panel keeps its own image; an empty one takes its neighbour's.
      const fill = panels[id] ?? done.removed.map((gone) => panels[gone]).find(Boolean)
      for (const gone of done.removed) delete panels[gone]
      if (fill) panels[id] = { ...fill, cx: undefined, cy: undefined, zoom: undefined }
      set({ panel: id })
      changePageDoc({ layout: done.layout, panels })
      if (done.removed.length > 1) set({ status: t('Joined with {0} {0|panel|panels} next to it. Ctrl+Z brings them back.', done.removed.length), warning: false })
    },

    addBox: (kind, box) => {
      const state = get()
      const slot = state.slots[state.source]
      if (!slot) return
      const id = newId()
      const region: Region = { id, kind, shapes: [boxShape(box)], text: '', fill: 'none' }
      set({ region: id, selected: null, editing: areaKey(id), tool: 'off', slots: { ...state.slots, [state.source]: { ...slot, regions: [...slot.regions, region] } } })
      void get().render()
    },

    addAuto: (kind, panel) => {
      const state = get()
      const slot = state.slots.page
      const rect = layoutRects(state.page).rects[panel]
      if (!slot || !rect) return
      const id = newId()
      // A box in the middle of the panel until the engine places it: it tells which panel the area is in.
      const [x0, y0, x1, y1] = rect
      const w = (x1 - x0) * (kind === 'card' ? 0.42 : 0.36)
      const h = (y1 - y0) * (kind === 'card' ? 0.4 : 0.2)
      const box: Box = [(x0 + x1 - w) / 2, (y0 + y1 - h) / 2, (x0 + x1 + w) / 2, (y0 + y1 + h) / 2]
      let region: Region
      if (kind === 'bubble') {
        const template: BubbleTemplate = { shape: state.stamp.shape, tail: state.stamp.tail === 'none' ? 'down' : state.stamp.tail, box }
        region = { id, kind: 'text', shapes: bubbleShapes(template), text: '', fill: state.stamp.fill, template, auto: true }
      } else {
        region = { id, kind, shapes: [boxShape(box)], text: kind === 'card' ? CARD_EXAMPLE : '', fill: 'none', auto: true }
      }
      set({ region: id, selected: null, editing: areaKey(id), tool: 'off', slots: { ...state.slots, page: { ...slot, regions: [...slot.regions, region] } } })
      void get().render()
    },

    setTip: (id, tip) => {
      const slot = get().slots[get().source]
      const region = slot?.regions.find((candidate) => candidate.id === id)
      if (!region || !region.template) return
      const template = tailTo(region.template, tip)
      get().changeRegion(id, { template, shapes: [...bubbleShapes(template), ...extraShapes(region)] })
    },

    panelOf: (region) => {
      // A bubble by its body, not its tail: a tail may reach into the next panel.
      const box = region.template ? region.template.box : boxOf(region.shapes)
      const { page } = get()
      if (!box) return null
      const x = (box[0] + box[2]) / 2
      const y = (box[1] + box[3]) / 2
      const rects = layoutRects(page).rects
      return Object.keys(rects).find((id) => rects[id][0] <= x && x < rects[id][2] && rects[id][1] <= y && y < rects[id][3]) ?? null
    },

    autoPlace: async (panels) => {
      const slot = get().slots.page
      if (!slot) return
      set({ busy: true, error: null })
      try {
        // The engine sizes the texts with the font they are drawn in: the page's own (a spec's), else the editor's.
        const { page } = get()
        const settings = lookOf('page')
        const own = page.font && get().options?.fonts.includes(page.font) ? page.font : undefined
        const look = { font: own ?? (typeof settings.font === 'string' ? settings.font : undefined), uppercase: Boolean(settings.uppercase) }
        const shown = slot.regions.filter((region) => !slot.flags[areaKey(region.id)]?.hidden)
        const result = await api.placePage(slot.session, shown, panels, look)
        const moved = Object.keys(result.placed).length
        set((state) => {
          const held = state.slots.page
          if (!held) return { busy: false }
          const regions = held.regions.map((region) => {
            const box = result.placed[region.id]
            if (!box || !region.auto) return region
            if (region.template) {
              const template = { ...region.template, box }
              return { ...region, template, shapes: [...bubbleShapes(template), ...extraShapes(region)] }
            }
            return { ...region, shapes: [boxShape(box)] }
          })
          return { busy: false, slots: { ...state.slots, page: { ...held, regions } } }
        })
        await get().render()
        const notes = result.warnings.length ? ` · ${result.warnings.join(' · ')}` : ''
        set({
          status: moved ? t('Placed {0} {0|text|texts} automatically{1}', moved, notes) : t('Nothing to place. Add a bubble, voice box or card with text. Items moved by hand stay where they are.'),
          warning: result.warnings.length > 0,
        })
      } catch (error) {
        fail(error)
      }
    },

    openSaved: async (project, number, undoable = true) => {
      if (get().source !== 'page') get().setSource('page')
      await inTurn(() => goTo(project, number, undoable))
    },

    requestPage: (pending) => set({ pending }),

    startPage: async (pictures, layoutId) => {
      const template = TEMPLATES.find((entry) => entry.id === layoutId) ?? TEMPLATES[0]
      if (get().source !== 'page') get().setSource('page')
      // The page that is open goes into its comic first: the new one is another page.
      if (!(await get().keepOpen())) return
      set({ busy: true, error: null })
      const opened: (PageImage | null)[] = []
      const problems: string[] = []
      for (const picture of pictures) {
        const known = get().page.tray.find((image) => image.path === picture.path)
        if (known) {
          opened.push(known)
          continue
        }
        try {
          const done = await api.openOutput(picture.path)
          opened.push({ session: done.session, width: done.width, height: done.height, name: picture.name, path: picture.path, picture: picture.id })
        } catch (error) {
          // The others go in; its panel stays empty and the line says why.
          opened.push(null)
          problems.push(error instanceof Error ? error.message : String(error))
        }
      }
      const { page } = get()
      const order = readingOrder(layoutRects({ ...page, layout: template.layout }).rects, page.gutter)
      const panels: Record<string, PanelFill> = {}
      opened.forEach((image, index) => {
        if (image && order[index]) panels[order[index]] = { ...image }
      })
      const added = opened.filter((image): image is PageImage => image !== null)
      // A new page starts with no text: undo brings back the page, its place in the comic and what was written on it.
      const place = await nextPlace(page.project)
      sent = null
      leaveFor('page') // the picture was asked for meanwhile: its words are not the page's
      const before = liveEntry()
      set({ busy: false, panel: null, region: null, selected: null, savedAs: null })
      savedLettering = null
      set((state) => ({ slots: state.slots.page ? { ...state.slots, page: { ...state.slots.page, pins: {}, regions: [], flags: {} } } : state.slots }))
      changePageDoc({ layout: template.layout, panels, tray: withTray(page.tray, added), font: undefined, lost: undefined, ...place }, before)
      // Nor with the words of the picture Letter held: the step above keeps them for Undo.
      set({ text: '', caption: '', sfx: '' })
      persist()
      // The line is said once the page is built: building it sets the line of its own.
      while (composing) await new Promise((done) => setTimeout(done, 50))
      const count = pictures.length
      const line = t('A page of {0} {0|picture|pictures}. Write on it, then save it.', count)
      set((state) => ({ status: [line, ...problems, state.status].filter(Boolean).join(' · '), warning: state.warning || problems.length > 0 }))
    },

    loadComics: async () => {
      try {
        const { pages } = await api.savedPages()
        set({ comicsFailed: false, comics: [...pages].sort((a, b) => (a.project === b.project ? a.number - b.number : a.project < b.project ? -1 : 1)) })
      } catch (error) {
        set({ comicsFailed: true })
        fail(error)
      }
    },

    savePage: () => savedInTurn(saveOpen),
    keepOpen: () => savedInTurn(keepIt),

    newPage: () =>
      inTurn(async () => {
        if (!(await keepIt())) return
        const { page } = get()
        const { project, number } = await nextPlace(page.project)
        await blankPage(project, number)
        if (await saveOpen()) set({ status: t('Page {0} is new and empty.', get().page.number), warning: false })
      }),

    openComicPage: (number) => {
      if (get().source !== 'page') get().setSource('page')
      return inTurn(() => goTo(get().page.project, number))
    },

    duplicatePage: (number) =>
      inTurn(async () => {
        const made = await changeComic('duplicate', { number })
        if (made?.number) await goTo(get().page.project, made.number)
      }),

    movePage: (number, to) =>
      inTurn(async () => {
        // First, as a page not saved yet comes into the comic by it.
        if (!(await keepIt())) return
        const order = comicPages(get()).map((entry) => entry.number)
        const from = order.indexOf(number)
        if (from < 0 || to === from || to < 0 || to >= order.length) return
        order.splice(to, 0, ...order.splice(from, 1))
        await changeComic('arrange', { order })
      }),

    deletePage: (number, shown) =>
      inTurn(async () => {
        const { savedAs, page } = get()
        const open = savedAs?.project === page.project && savedAs.number === number
        const at = comicPages(get()).findIndex((entry) => entry.number === number)
        if (!(await keepIt())) return
        // Saved a moment ago, the open page is another copy; every other one has to be the one seen.
        const mine = open && get().savedAs?.number === number
        const seen = mine ? comicPages(get()).find((entry) => entry.number === number)?.stands : shown
        if (!(await changeComic('delete', { number, seen }))) return
        set({ deletedFrom: page.project })
        if (open) {
          const left = comicPages(get())
          const next = left[Math.min(at, left.length - 1)]
          if (next) await loadSaved(next.project, next.number)
          else await blankPage(page.project, 1)
        }
        set({ status: t('The page was deleted from the comic.'), warning: false })
      }),

    restorePage: () =>
      inTurn(async () => {
        const project = get().deletedFrom
        if (!project) return
        const back = await changeComic('restore', {}, project)
        if (!back) return // the page is still there to be brought back
        set({ deletedFrom: null })
        if (back.number) await goTo(project, back.number)
      }),

    chooseComic: (name) =>
      inTurn(async () => {
        const state = get()
        const left = folderName(state.page.project)
        const project = comicNamed(state.comics ?? [], name)
        const first = (state.comics ?? []).find((entry) => entry.project === project)
        // A page not saved yet goes into the comic chosen, an empty one into a new comic, at once:
        // a picture put on it meanwhile stays on it. Else the comic opens at its first page.
        if (!state.savedAs && (!first || pageChanged(state))) {
          const place = await nextPlace(name)
          const open = pageKey(state.page)
          set((now) => ({ page: { ...now.page, ...place } }))
          sameView(open)
          await tidied(left)
          return
        }
        if (first) await goTo(project, first.number)
        else if (await keepIt()) await blankPage(project, 1)
        await tidied(left)
      }),

    renameComic: async (project, name) => {
      let why = ''
      await inTurn(async () => {
        await saving
        await settled()
        try {
          await asking({ project, name }, async () => {
            const { project: next } = await api.wholeComic('rename', { project, name })
            if (next !== project) renamed(project, next)
          })
          window.dispatchEvent(new Event('nyx:comic-pages'))
        } catch (error) {
          why = error instanceof Error ? error.message : String(error)
        }
        await get().loadComics()
      })
      return why
    },

    copyComic: (project) =>
      inTurn(async () => {
        // What is not saved on the open page belongs into its copy too.
        if (folderName(get().page.project) === project && !(await keepIt())) return
        const { project: copy } = await api.wholeComic('copy', { project })
        await get().loadComics()
        const first = (get().comics ?? []).find((entry) => entry.project === copy)
        if (first) await goTo(copy, first.number)
      }),

    askedForever: null,
    deleteComic: (project, forever = false) =>
      inTurn(async () => {
        set({ askedForever: null })
        const open = folderName(get().page.project) === project
        // Saved first: Undo brings the comic back with what was on the page.
        if (open && !(await keepIt())) return
        const place = [...new Set((get().comics ?? []).map((entry) => entry.project))].indexOf(project)
        const { ask, undo, binned } = await asking(get().savedAs?.project === project ? { project } : null, async () => {
          const done = await api.wholeComic('bin', { project, forever })
          if (!done.ask) forgetComic(project)
          return done
        })
        if (ask) return set({ askedForever: project })
        await get().loadComics()
        window.dispatchEvent(new Event('nyx:comic-pages'))
        if (open) {
          const left = [...new Set((get().comics ?? []).map((entry) => entry.project))]
          const next = (get().comics ?? []).find((entry) => entry.project === (left[place] ?? left[left.length - 1]))
          if (next) await loadSaved(next.project, next.number)
          else await blankPage(NEW_PAGE.project, 1)
        }
        const notice = binned ? t('Deleted: {0}. It is in the Recycle Bin.', project) : t('Deleted: {0}.', project)
        const run = () =>
          void inTurn(async () => {
            const back = await api.wholeComic('unbin', { undo })
            await get().loadComics()
            window.dispatchEvent(new Event('nyx:comic-pages'))
            const first = (get().comics ?? []).find((entry) => entry.project === back.project)
            if (open && first && get().source === 'page') await goTo(back.project, first.number)
          })
        useWorks.setState({ error: '', notice, noticeUndo: undo ? { notice, run } : null })
      }),

    openSpec: async (path, page) => {
      if (!(await get().keepOpen())) return
      set({ busy: true, error: null })
      try {
        // The spec's font comes with the page (see openPage): the editor's own settings stay as they are.
        await openPage(await api.importSpec(path, page), true, true)
      } catch (error) {
        fail(error)
      }
    },

    exportPage: async (again = false) => {
      const slot = get().slots.page
      if (!slot) return false
      // The page's own words and look: another source may be shown by now, or before this ends.
      const texts = wordsOf('page')
      const drawnState = { ...get(), source: 'page' as Source, ...texts, settings: lookOf('page') }
      const { page, savedAs: was } = drawnState
      // Not the page saved there before: a new one, which takes no other's place.
      const fresh = was?.project !== page.project || was.number !== page.number
      const debug = window.localStorage.getItem(DEBUG_KEY) === '1'
      try {
        // It was left for another source before its drawing: its picture has not these letters yet.
        if (slot.applied !== contentOf(slot, texts, drawnState.settings)) await drawOnto('page', slot, texts, drawnState.settings, drawnState)
        // The page itself, and what the editor needs to open it again.
        const before = sentHere(page) ? sent?.mark : undefined
        const mark = crypto.randomUUID()
        // Kept before it is asked for; the one before stays good until this one has written its own.
        const saved = await marked({ mark: before ?? mark, project: page.project, number: page.number }, () => api.exportPage(slot.session, page.project, page.number, fresh, fresh ? undefined : was.stamp, { mark: before ?? mark, sent: before }, debug, page, {
          pins: slot.pins,
          regions: slot.regions,
          flags: slot.flags,
          texts,
          settings: drawnState.settings,
        }))
        const told = saved.warnings.filter(untold)
        const extra = saved.files.length > 1 ? t(', debug files in _debug') : ''
        const notes = told.length ? ` · ${told.join(' · ')}` : ''
        const at: SavedAs = { project: saved.project, number: saved.number, stamp: saved.stamp }
        // The steps of Undo of this page belong to the copy that is there now.
        if (was && !fresh) for (const entry of [...past, ...future]) if (entry.savedAs && stable(entry.savedAs) === stable(was)) entry.savedAs = at
        // Where the comic keeps the pictures of the panels, of those that are still the ones saved.
        const withKept = (panels: PageDoc['panels']) =>
          Object.fromEntries(
            Object.entries(panels).map(([id, fill]) => {
              const kept = page.panels[id]?.session === fill.session ? saved.kept?.[id] : undefined
              return [id, kept ? { ...fill, kept } : fill]
            }),
          )
        const sign = signOf({ ...drawnState, page: { ...page, panels: withKept(page.panels) } })
        set((state) => ({
          status: `${saved.replaced ? t('Replaced') : t('Saved')} ${saved.path}${extra}${notes}`,
          warning: told.length > 0,
          error: null,
          savedAs: at,
          signs: { ...state.signs, [pageKey(at)]: sign },
          page: {
            ...state.page,
            ...(state.page.project === page.project && state.page.number === page.number ? { project: at.project, number: at.number } : {}),
            lost: undefined,
            panels: withKept(state.page.panels),
          },
        }))
        if (saved.stayed) {
          useWorks.setState({ notice: t('Page {0} was changed in another window: it stays as it is there, and this one became page {1}.', page.number, at.number), noticeUndo: null })
        }
        return true
      } catch (error) {
        // The server has let go of the page: it is built there again, and saved then.
        if (isGone(error) && !again) {
          await compose()
          await settled()
          if (get().slots.page && get().slots.page?.session !== slot.session) return get().exportPage(true)
        }
        fail(error)
        return false
      }
    },
  }
})

// The page is kept in the browser a moment after each change, and at once when it is left: a reload of
// the browser or of the host's UI opens it again. Images of the outputs folder come back; uploaded ones
// only while the server keeps them.
function writePage() {
  try {
    const now = useStore.getState()
    const lettering = now.slots.page ? { pins: now.slots.page.pins, regions: now.slots.page.regions, flags: now.slots.page.flags, texts: now.source === 'page' ? { text: now.text, caption: now.caption, sfx: now.sfx } : words.page, settings: lookOf('page') } : savedLettering
    window.localStorage.setItem(PAGE_KEY, JSON.stringify({ ...now.page, lettering, savedAs: now.savedAs, sign: now.savedAs ? now.signs[pageKey(now.savedAs)] : undefined, asked: asked ?? leftAsked ?? undefined, sent: sent ?? undefined }))
  } catch {
    // storage full or switched off: the page lives as long as the window
  }
}
const pageKept = keptSoon(writePage, 300)
useStore.subscribe((state, before) => {
  const lettered = state.slots.page
  const was = before.slots.page
  if (state.page === before.page && lettered?.regions === was?.regions && lettered?.pins === was?.pins && lettered?.flags === was?.flags && state.savedAs === before.savedAs && state.signs === before.signs && (state.source !== 'page' || (state.settings === before.settings && state.text === before.text && state.caption === before.caption && state.sfx === before.sfx))) return
  pageKept.soon()
})
