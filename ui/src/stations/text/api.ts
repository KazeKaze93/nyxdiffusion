import { translateAnswer } from '@/lib/i18n'
import { inTurn } from '@/lib/inTurn'
import { keptPost } from '@/lib/keptSoon'
import { Refused } from '@/lib/refused'
import type { FontMatch, Look, Model, Models, Options, Recipe, SessionInfo, Settings, Shape } from './types'

const BASE = '/nyxdiffusion/text'

async function unwrap<T>(response: Response): Promise<T> {
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    // not JSON: the status text has to do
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

/** How far a whole folder has got. */
export interface BatchState {
  running: boolean
  done: number
  total: number
  changed: number
  failed: number
  output: string
  current: string
  warnings: string[]
}

export interface ItemBody {
  recipe: Recipe
  text: string
  erase?: boolean
}

export const api = {
  options: () => fetch(`${BASE}/options`).then((response) => unwrap<Options>(response)),

  upload: (file: Blob, name: string) =>
    fetch(`${BASE}/session?name=${encodeURIComponent(name)}`, { method: 'POST', body: file }).then((response) =>
      unwrap<SessionInfo>(response),
    ),

  /** ComfyUI: the image the node last received. */
  node: (node: string) => post<SessionInfo>('/session/node', { node }),

  pick: (session: string, x: number, y: number, reach: number, extend?: Recipe) =>
    post<{ recipe: Recipe | null; selection: Shape | null; reading?: string }>('/pick', { session, x, y, reach, extend }),

  /** The detector's models: what is here. */
  models: (action: 'status') => post<Models>('/models', { action }),

  resolve: (session: string, items: ItemBody[]) => post<{ selections: (Shape | null)[] }>('/resolve', { session, items }),

  /** `keep`: the numbers of found areas that lines are made of; the lines stay where they are. `held`:
   * the numbers that stand for such a line alone, and for nothing of the new search. */
  find: (session: string, keep: number[]) => post<{ found: Shape[]; held?: number[] }>('/find', { session, keep }),

  /** The fonts most like the old letters of a line, closest first. */
  match: (session: string, recipe: Recipe) => post<{ fonts: FontMatch[] }>('/match', { session, recipe }),

  preview: (session: string, items: ItemBody[], look: Look) =>
    post<{ version: number; empty: boolean; count: number }>('/preview', { session, items, look }),

  blend: (session: string, items: ItemBody[], look: Look, model: Model & { prompt: string; negative: string }) =>
    post<{
      version: number
      blended: boolean
      count?: number
      warning?: string
      variants?: number
      seeds?: number[]
      removed?: string[]
    }>('/blend', {
      session,
      items,
      look,
      model,
    }),

  /** One of the variants of the last model pass becomes the result. */
  choose: (session: string, index: number) => post<{ version: number; index: number }>('/choose', { session, index }),

  apply: (session: string) => post<SessionInfo>('/apply', { session }),

  undo: (session: string) => post<SessionInfo>('/undo', { session }),

  save: (session: string, tab: string) => post<{ path: string }>('/save', { session, tab }),

  /** Save the look under a name, or delete a saved one; answers with all of them. */
  presets: (action: 'save' | 'delete', name: string, look?: Look) =>
    post<{ presets: Record<string, Look> }>('/presets', { action, name, look }),

  /** A whole folder: start it, stop it, or ask how far it got. */
  batch: (
    body:
      | { action: 'status' | 'stop' }
      | { action: 'start'; input: string; lines: string; blend: boolean; look: Look; model: Model },
  ) => post<BatchState>('/batch', body),

  saveSettings: (settings: Settings) => inTurn('text', () => post<{ settings: Settings }>('/settings', settings, keptPost(JSON.stringify(settings)))),

  imageUrl: (session: string, which: 'image' | 'result' | `variant-${number}`, version: number) =>
    `${BASE}/image/${session}/${which}?v=${version}`,

  fontUrl: (name: string) => `${BASE}/font?name=${encodeURIComponent(name)}`,
}
