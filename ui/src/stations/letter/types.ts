/** Values of the look, as the server keeps them in user_settings.json. */
export type Settings = Record<string, string | number | boolean>

export interface Options {
  fonts: string[]
  sameFont: string
  palettes: string[]
  moods: string[]
  extras: string[]
  shapes: string[]
  themes: string[]
  tails: string[]
  placements: string[]
  symbols: string[]
  /** The same marks with their group and a mask of the shape the renderer draws. An older server does not send it. */
  marks?: { symbol: string; name: string; group: string; mask: string }[]
  defaults: Settings
  settings: Settings
  auto: { enabled: boolean; text: string; caption: string; sfx: string }
}

/** One thing the server drew, with its place in image pixels. */
export interface SceneItem {
  kind: 'bubble' | 'caption' | 'balloon' | 'sfx' | 'region' | 'path' | 'mark'
  text: string
  size: number
  bubble?: number
  box?: [number, number, number, number]
  x?: number
  y?: number
  nominal?: [number, number]
  /** Present on what can be moved by hand: "caption", "sfx:0", ... */
  id?: string
  cx?: number
  cy?: number
  /** Tilt in degrees, counter-clockwise. */
  rotation?: number
  reach?: number
  tall?: boolean
  /** On a sound effect that belongs to an area: the area's id. Its place is the area's. */
  region?: string | number
}

/** One stroke of the hand: an outline that is closed and filled, or a brush stroke. Points are image pixels. */
export type Shape =
  | { type: 'polygon'; points: [number, number][] }
  | { type: 'stroke'; points: [number, number][]; width: number }
  /** Rubs out what the shapes before it painted. */
  | { type: 'erase'; points: [number, number][]; width: number }

export type RegionKind = 'text' | 'sfx' | 'keepout' | 'censor' | 'mark' | 'tone' | 'lines' | 'frame' | 'voice' | 'card' | 'narration'

/** How a censor area covers the art. */
export type CensorLook = 'bar' | 'white' | 'mosaic' | 'blur' | 'ghost'

/** How a painted area looks: a cover, a tone, lines or a frame. Each kind has its own. */
export type RegionLook = CensorLook | 'dots' | 'hatch' | 'cross' | 'fade' | 'focus' | 'speed' | 'tremor' | 'halo' | 'dashes' | 'border' | 'double' | 'dark' | 'xray'

/** What the bubble tool puts down next. */
export interface Stamp {
  shape: BubbleShape
  tail: BubbleTail
  fill: Exclude<Region['fill'], 'none'>
  line?: string
  line_width?: number
  /** Turned about its middle, in degrees, clockwise. */
  angle: number
}

/** An area drawn on the image: text or an effect is fitted into it, everything keeps out of it, it is
 * covered (censor), or one mark stands in it. */
export interface Region {
  id: string
  kind: RegionKind
  shapes: Shape[]
  text: string
  fill: 'none' | 'light' | 'dark' | 'black' | 'gray' | 'blue' | 'soft'
  /** Tilt in degrees, counter-clockwise; an effect is tilted at random while this is not set. */
  rotation?: number
  /** How large the text or effect is against what the area would give it; 1 when not set. */
  scale?: number
  /** The text runs along the brush stroke and bends with it. */
  follow?: boolean
  /** Along the stroke the other way round. */
  flip?: boolean
  /** Set on a bubble made from a template, so its shape and tail can still be changed. */
  template?: BubbleTemplate
  /** Censor, tone, lines and frame areas: how they look; the kind's first when not set. */
  look?: RegionLook
  /** Mark, tone, lines and frame areas: '#rrggbb', or none for white (a mark) or black. */
  color?: string
  /** A look of its own, over what all text has. */
  font?: string
  mood?: string
  /** The colour of its letters, of its fill and of its outline: '#rrggbb'. */
  ink?: string
  body?: string
  line?: string
  /** How thick its outline is; 1 when not set, 0 for none. */
  line_width?: number
  /** How far the edge of a cover or a tone fades, from 0 (hard) to 1. */
  soft?: number
  /** On a comic page: placed by the placement engine, which may move it again. Moved or sized by hand, it is not. */
  auto?: boolean
}

export type Tool = 'off' | 'bubble' | 'brush' | 'eraser' | 'panels' | 'voice' | 'card'

export type BubbleShape = 'oval' | 'box' | 'cloud' | 'burst' | 'thought' | 'wavy' | 'jagged' | 'drip' | 'torn' | 'message' | 'soft' | 'label'
export type BubbleTail = 'none' | 'down-left' | 'down' | 'down-right' | 'left' | 'right' | 'up-left' | 'up' | 'up-right'

/** A bubble put on the image from a template: its outline is worked out from these. */
export interface BubbleTemplate {
  shape: BubbleShape
  tail: BubbleTail
  /** Where it stands, in image pixels: x0, y0, x1, y1 (before it is turned). */
  box: [number, number, number, number]
  /** How far it is turned about its middle, in degrees, clockwise. */
  angle?: number
  /** Where the tail points, in image pixels (a mouth): the tail runs there instead of to `tail`'s side. */
  tip?: [number, number]
}

/** What was set in the object list for one object, by its key (objects.ts). */
export interface Flags {
  name?: string
  hidden?: boolean
  locked?: boolean
}

/** What was set by hand for one item; the server decides whatever is left out. */
export interface Pin {
  cx?: number
  cy?: number
  size?: number
  rotation?: number
  reach?: number
  tall?: boolean
}

export interface RenderResult {
  version: number
  status: string
  warning: boolean
  empty: boolean
  items: SceneItem[]
  bubbles: [number, number, number, number][]
  info?: RenderInfo
}

/** What the server counted while it drew, for the line that says it. */
export interface RenderInfo {
  bubbles_found?: number
  bubbles_filled?: number
  free_text?: boolean
  sfx?: number
  regions?: number
  warnings?: string[]
  characters?: boolean
}

export type Source = 'generation' | 'own' | 'page'
/** The parts of the side panel that fold. */
export type SectionId = 'pictures' | 'panel' | 'layout' | 'page' | 'objects' | 'bubbles' | 'caption' | 'sfx' | 'all'

/** How a comic page is cut: a panel, or a split of its room into rows (one above the other) or
 * columns (side by side), with a weight for each part. The parts always fill the split. */
export type LayoutNode = { panel: string } | { split: 'rows' | 'cols'; sizes: number[]; children: LayoutNode[] }

/** An image the server holds for a comic page. */
export interface PageImage {
  session: string
  width: number
  height: number
  name: string
  /** A file of the outputs folder, relative to it: it can be opened again after a restart. */
  path?: string
  /** Which image of which generation, for one taken from the host's gallery. */
  origin?: string
  /** The library's picture it is. */
  picture?: string
}

/** The image a panel shows, and which part of it: the middle in source pixels and a zoom, 1
 * being the largest crop of the panel's shape. Left out, the middle of the image at zoom 1. */
export interface PanelFill extends PageImage {
  cx?: number
  cy?: number
  zoom?: number
  /** The copy the comic keeps of it since the page was saved: it is opened again when `path` is not there. */
  kept?: string
}

/** The paper of a page made for print. */
export interface PrintSize {
  /** What the page is cut to, in millimetres, across and down. */
  trim: [number, number]
  /** How far the picture goes past the cut on every side, in millimetres. */
  bleed: number
  dpi: number
  /** A size of one's own, not of the list. */
  own?: boolean
}

/** A comic page being built: its paper, how it is cut, what each panel shows, and where it is exported. */
export interface PageDoc {
  size: [number, number]
  margin: number
  gutter: number
  border: number
  background: string
  layout: LayoutNode
  panels: Record<string, PanelFill>
  project: string
  number: number
  /** Images put aside for the page, to put into its panels. */
  tray: PageImage[]
  /** Panels whose pictures were gone and could not be opened again: such a page is not saved over its fuller copy. */
  lost?: string[]
  /** The bubbles' font on this page only (a spec's font): the editor's own font is left as it is. */
  font?: string
  /** Set on a page for print: `size` is then worked out from it. */
  print?: PrintSize
}

/** The words that are not in areas: a line per bubble found in the art, the caption, the effects. */
export interface Texts {
  text: string
  caption: string
  sfx: string
}

/** A saved page of a comic, as the strip shows it. */
export interface ComicPageEntry {
  project: string
  number: number
  mtime: number
  /** Which copy of the page it is: the same after a move, another after a save. */
  stands?: string
  /** Which copy of its picture: the small one is kept by it. */
  drawn?: string
}

/** A page opened from a file: saved by the editor, or a page of a spec. */
export interface OpenedPage {
  page: Partial<PageDoc> & { panels: Record<string, PanelFill> }
  /** `settings`: the look the page was made with; a page saved before 0.1 has none. */
  lettering: { pins: Record<string, Pin>; regions: Region[]; flags?: Record<string, Flags>; texts?: Texts; settings?: Settings }
  tray: PageImage[]
  warnings: string[]
  /** Which copy of a saved page it is. */
  stamp?: string
}

/** A page of a spec file in a folder, or why the file could not be read. */
export interface SpecEntry {
  path: string
  file: string
  page: string | null
  error: string | null
}

/** An image of the host's outputs folder, newest first. */
export interface RecentImage {
  /** In NyxDiffusion: the picture of the tray it is. */
  id?: string
  path: string
  name: string
  folder: string
  mtime: number
}

/** What the server made of one panel of the page. */
export interface PanelInfo {
  id: string
  rect: [number, number, number, number]
  crop: [number, number, number, number] | null
  upscale: number | null
  empty: boolean
  source: string | null
}

export interface PageResult {
  session: string
  width: number
  height: number
  revision: number
  panels: PanelInfo[]
  missing: string[]
  /** Images of the tray the server no longer has. */
  gone: string[]
  warnings: string[]
}

/** An image being lettered and what the server last made of it. */
export interface Slot {
  session: string
  width: number
  height: number
  version: number
  empty: boolean
  items: SceneItem[]
  bubbles: [number, number, number, number][]
  /** The inputs of the last finished render, to skip a render that would change nothing. */
  applied: string
  /** What the server said about that render. */
  status: string
  warning: boolean
  /** Places, sizes and tilts set by hand, by item id. */
  pins: Record<string, Pin>
  /** Areas drawn by hand. */
  regions: Region[]
  /** Names, locks and what is hidden, by the object's key. */
  flags: Record<string, Flags>
  /** Which image of which generation this is, when the host knows; an image opened again keeps its slot. */
  origin?: string
  /** The picture of the library it was opened for; none for a file of one's own. */
  of?: string
  /** A comic page: counts the times the page itself (not its lettering) was built, so its picture is fetched again. */
  revision?: number
}

/** What the host page tells the editor about the image in its gallery. */
export interface HostImage {
  tab: string
  url: string | null
  index: number
  count: number
}

/** What was written and placed for a picture of the library, and the look it was made with. */
export interface Kept {
  at: number
  width: number
  height: number
  text: string
  caption: string
  sfx: string
  pins: Slot['pins']
  regions: Region[]
  flags?: Slot['flags']
  /** None in what was kept before 0.1. */
  settings?: Settings
  /** In the browser alone: the copies this window knows (`at` of each), as `keep` of the server asks. */
  mine?: number[]
}
