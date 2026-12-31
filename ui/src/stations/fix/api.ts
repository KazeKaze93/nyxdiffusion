import { translateAnswer } from '@/lib/i18n'
import { inTurn } from '@/lib/inTurn'
import { keptPost } from '@/lib/keptSoon'
import { readJson, writeJson, type Seed } from '@/lib/seeds'
import { Refused } from '@/lib/refused'
import type { BoneItem, DraftInfo, Job, Line, Model, Options, Prompts, RunState, SessionInfo, Settings } from './types'

const BASE = '/nyxdiffusion/anatomy'

async function unwrap<T>(response: Response): Promise<T> {
  let body: unknown = null
  try {
    body = readJson(await response.text()) as typeof body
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
    body: writeJson(body),
    ...more,
  }).then((response) => unwrap<T>(response))
}

export type ImageWhich = 'image' | 'draft' | 'levels' | 'guide' | 'result' | `variant-${Seed}`

export const api = {
  options: () => fetch(`${BASE}/options`).then((response) => unwrap<Options>(response)),

  upload: (file: Blob, name: string) =>
    fetch(`${BASE}/session?name=${encodeURIComponent(name)}`, { method: 'POST', body: file }).then((response) =>
      unwrap<SessionInfo>(response),
    ),

  /** ComfyUI: the image the node last received. */
  node: (node: string) => post<SessionInfo>('/session/node', { node }),

  draft: (session: string, job: Job) => post<DraftInfo>('/draft', { session, job }),

  fan: (line: Line, kind: string, thumb: string, spread: number, width: number) =>
    post<{ bones: Omit<BoneItem, 'id'>[] }>('/fan', { line, kind, thumb, spread, width }),

  /** `picture`: whose checkpoint and settings the pass takes; `checkpoint`: another one for this repair alone; `loras`: the LoRAs of the picture go on. */
  run: (session: string, job: Job, model: Model & Prompts & { picture?: string; checkpoint?: string; loras?: boolean; hand?: boolean }) => post<RunState>('/run', { session, job, model }),

  runState: (session: string) => post<RunState>('/run/state', { session }),

  stop: (session: string) => post<RunState>('/run/stop', { session }),

  pick: (session: string, seed: Seed) => post<{ version: number }>('/pick', { session, seed }),

  apply: (session: string) => post<SessionInfo>('/apply', { session }),

  undo: (session: string) => post<SessionInfo>('/undo', { session }),

  save: (session: string, tab: string) => post<{ path: string }>('/save', { session, tab }),

  saveSettings: (settings: Settings) => inTurn('fix', () => post<{ settings: Settings }>('/settings', settings, keptPost(writeJson(settings)))),

  imageUrl: (session: string, which: ImageWhich, version: Seed) => `${BASE}/image/${session}/${which}?v=${version}`,
}
