import type { Job, Options, Picture, Sheet, SheetRequest } from './types'

const BASE = '/nyxxworks'

async function unwrap<T>(response: Response): Promise<T> {
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    // not JSON: the status text has to do
  }
  if (!response.ok) {
    const message = body && typeof body === 'object' && 'error' in body ? String((body as { error: unknown }).error) : ''
    throw new Error(message || `${response.status} ${response.statusText}`)
  }
  return body as T
}

const get = <T,>(path: string) => fetch(BASE + path).then((response) => unwrap<T>(response))

const post = <T,>(path: string, body: unknown) =>
  fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(
    (response) => unwrap<T>(response),
  )

export const api = {
  options: () => get<Options>('/options'),
  library: () => get<{ sheets: Sheet[]; tray: Picture[] }>('/library'),
  jobs: () => get<{ jobs: Job[] }>('/jobs'),
  sheet: (request: SheetRequest) => post<{ job: Job; sheet: string }>('/sheet', { request }),
  cancel: (job: string) => post<{ job: Job }>('/jobs/cancel', { job }),
  mark: (id: string, changes: Partial<Pick<Picture, 'picked' | 'rejected' | 'station'>>) =>
    post<{ picture: Picture; tray: Picture[] }>('/mark', { id, ...changes }),
  imageUrl: (id: string, size: 'thumb' | 'full') => `${BASE}/image/${id}/${size}`,
}
