import { translateAnswer } from '@/lib/i18n'
import { inTurn } from '@/lib/inTurn'
import { keptPost } from '@/lib/keptSoon'
import { Refused } from '@/lib/refused'
import type { Flags, Kept, OpenedPage, Options, PageDoc, PageImage, PageResult, Pin, Region, RecentImage, Texts, ComicPageEntry, RenderResult, Settings, SpecEntry } from './types'

const BASE = '/nyxdiffusion/letter'

async function unwrap<T>(response: Response): Promise<T> {
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    // not JSON: fall through to the status text
  }
  if (!response.ok) {
    const message = body && typeof body === 'object' && 'error' in body ? String((body as { error: unknown }).error) : ''
    throw new Refused(translateAnswer(message) || `${response.status} ${response.statusText}`, response.status)
  }
  return body as T
}

function post<T>(path: string, body: unknown, more: RequestInit = {}): Promise<T> {
  return fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...more,
  }).then((response) => unwrap<T>(response))
}

export interface NewSession {
  session: string
  width: number
  height: number
  origin?: string
}

/** How a comic is cut for reading by scrolling (slices.rs). */
export interface SliceSettings {
  width: number
  height: number
  space: number
  colour: string
  format: 'jpeg' | 'png'
}

export const api = {
  /** What is lettered on a picture of the library, kept beside it. After the saves that are on their way. */
  kept: (id: string) => inTurn(`letter:${id}`, () => fetch(`${BASE}/kept?id=${encodeURIComponent(id)}`).then((response) => unwrap<{ kept: Kept | null; damaged: boolean }>(response))),
  /** Keep it, null for nothing. What the server has and is newer stays. `mine`: the copies this window
   * read or sent (`at` of each); another one there is another window's, and the answer is 409. */
  keep: (id: string, at: number, kept: Kept | null, mine?: number[]) => inTurn(`letter:${id}`, () => post<Record<string, never>>('/kept', { id, at, kept, mine })),

  options: () => fetch(`${BASE}/options`).then((response) => unwrap<Options>(response)),

  /** Hand an image file to the server to letter. */
  upload: (file: Blob, name: string, tray = false) =>
    fetch(`${BASE}/session?name=${encodeURIComponent(name)}${tray ? '&tray=1' : ''}`, { method: 'POST', body: file }).then((response) =>
      unwrap<NewSession>(response),
    ),

  /** The clean copy of an image of the last generation, by its place in the host gallery. */
  lastGeneration: (tab: string, index: number, count: number, known?: string, session?: string, tray = false) =>
    post<NewSession | { same: true }>('/session/last', { tab, index, count, known, session, tray }),

  render: (
    session: string,
    text: string,
    caption: string,
    sfx: string,
    settings: Settings,
    pins: Record<string, Pin>,
    regions: Region[],
    hidden: string[],
  ) => post<RenderResult>('/render', { session, text, caption, sfx, settings, pins, regions, hidden }),

  saveSettings: (settings: Settings, auto: Options['auto']) => inTurn('letter', () => post<{ ok: boolean }>('/settings', { settings, auto }, keptPost(JSON.stringify({ settings, auto })))),

  save: (session: string, tab: string) => post<{ path: string }>('/save', { session, tab }),

  /** Build a comic page from its layout and the images of its panels; the same session again replaces its page. */
  composePage: (session: string | null, page: PageDoc) =>
    post<PageResult>('/page/compose', {
      session,
      page: { size: page.size, margin: page.margin, gutter: page.gutter, border: page.border, background: page.background, layout: page.layout, panels: page.panels },
      keep: page.tray.map((image) => image.session),
    }),

  /** Run the placement engine on panels of the page (all of them without `panels`): new boxes of the areas marked auto. */
  placePage: (session: string, regions: Region[], panels: string[] | undefined, look: { font?: string; uppercase?: boolean }) =>
    post<{ placed: Record<string, [number, number, number, number]>; warnings: string[] }>('/page/place', { session, regions, panels, ...look }),

  /** The newest images of the host's outputs folder. */
  recentOutputs: () => fetch(`${BASE}/page/recent`).then((response) => unwrap<{ images: RecentImage[] }>(response)),
  /** The file and the name of a picture of the library, to open it for a page. */
  pagePicture: (id: string) => fetch(`${BASE}/page/picture?id=${encodeURIComponent(id)}`).then((response) => unwrap<{ id: string; path: string; name: string }>(response)),
  /** Open an image of the outputs folder for a comic page. */
  openOutput: (path: string) => post<NewSession & { path: string }>('/page/open', { path }),
  thumbUrl: (image: PageImage) => `${BASE}/thumb/${image.session}`,

  /** Write the page into the host's outputs: comic-pages/<project>/page_NN.png. */
  /** `fresh`: a page not in the comic yet. It never takes the place of another: the answer says its comic and number.
   * `over`: the copy it was opened from. With another one there the page is a new one too, and `stayed` is true. */
  /** `mark` names this save; `sent` is that of the save before, when its answer never came: the copy it wrote is this page's own. */
  exportPage: (session: string, project: string, number: number, fresh: boolean, over: string | undefined, marks: { mark: string; sent?: string }, debug: boolean, doc?: PageDoc, lettering?: { pins: Record<string, Pin>; regions: Region[]; flags: Record<string, Flags>; texts: Texts; settings: Settings }) =>
    post<{ path: string; replaced: boolean; files: string[]; warnings: string[]; edit?: string; kept?: Record<string, string>; project: string; number: number; stamp?: string; stayed?: boolean }>('/page/export', {
      session,
      project,
      number,
      fresh,
      over,
      ...marks,
      debug,
      doc: doc && { ...doc, tray: undefined },
      lettering,
    }),

  /** The pages saved to open again, newest first. */
  savedPages: () => fetch(`${BASE}/page/saved`).then((response) => unwrap<{ pages: ComicPageEntry[] }>(response)),
  comicThumbUrl: (page: ComicPageEntry) => `${BASE}/comic/thumb?project=${encodeURIComponent(page.project)}&number=${page.number}&v=${page.drawn ?? ''}`,
  /** Change the pages of a comic: what moved, old numbers to new, and the number of the page that came. */
  changeComic: (what: 'arrange' | 'duplicate' | 'delete' | 'restore', body: { project: string; order?: number[]; number?: number; seen?: string }) =>
    post<{ number: number | null; moved: [number, number][] }>(`/comic/${what}`, body),
  /** Change a comic as a whole; `project` in the answer is what it is called now. `ask`: the Recycle Bin does
   * not take it, nothing was deleted yet; `forever` answers it. */
  wholeComic: (what: 'rename' | 'copy' | 'bin' | 'unbin' | 'tidy', body: { project?: string; name?: string; undo?: string; forever?: boolean }) =>
    post<{ ask?: { forever: true }; project: string; undo?: string; binned?: boolean; gone?: boolean }>(`/comic/${what}`, body),
  /** The whole comic as one file, and the pages without letters that no font has. */
  exportComic: async (project: string, as: 'pdf' | 'cbz' | 'zip') => {
    const response = await fetch(`${BASE}/comic/export?project=${encodeURIComponent(project)}&as=${as}`)
    if (!response.ok) await unwrap(response)
    return { blob: await response.blob(), leftOut: response.headers.get('x-nyxd-left-out') ?? '' }
  },
  /** The comic as a PDF for a printer, and the pages with a picture too small for it, each with its dots an inch. */
  exportPrint: async (project: string) => {
    const response = await fetch(`${BASE}/comic/export?project=${encodeURIComponent(project)}&as=print`)
    if (!response.ok) await unwrap(response)
    const small = (response.headers.get('x-nyxd-small') ?? '').split(',').filter(Boolean).map((one) => one.split(':').map(Number) as [number, number])
    return { blob: await response.blob(), small, leftOut: response.headers.get('x-nyxd-left-out') ?? '' }
  },
  /** The comic as slices in a ZIP, how many there are, and how many cuts went through a drawing. */
  exportSlices: async (project: string, settings: SliceSettings) => {
    const asked = new URLSearchParams({ project, as: 'slices', ...Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, String(value)])) })
    const response = await fetch(`${BASE}/comic/export?${asked}`)
    if (!response.ok) await unwrap(response)
    return { blob: await response.blob(), count: Number(response.headers.get('x-nyxd-slices')), through: Number(response.headers.get('x-nyxd-through')), leftOut: response.headers.get('x-nyxd-left-out') ?? '' }
  },
  loadPage: (project: string, number: number) => post<OpenedPage>('/page/load', { project, number }),
  /** The spec files of a folder on this machine, and their pages. */
  specs: (folder: string) =>
    fetch(`${BASE}/page/specs?folder=${encodeURIComponent(folder)}`).then((response) => unwrap<{ folder: string; specs: SpecEntry[] }>(response)),
  importSpec: (path: string, page: string | null) =>
    post<OpenedPage & { page: { project: string; number: number; font?: string } }>('/page/import', { path, page }),

  imageUrl: (session: string, which: 'original' | 'result', version: number) =>
    `${BASE}/image/${session}/${which}?v=${version}`,

  fontUrl: (name: string) => `${BASE}/font?name=${encodeURIComponent(name)}`,
}
