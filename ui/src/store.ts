import { create } from 'zustand'

import { api } from './api'
import type { Job, Options, Picture, Sheet, SheetRequest } from './types'

interface State {
  options: Options | null
  request: SheetRequest | null
  sheets: Sheet[]
  tray: Picture[]
  jobs: Job[]
  error: string
  start: () => Promise<void>
  setRequest: (changes: Partial<SheetRequest>) => void
  makeSheet: () => Promise<void>
  cancel: (job: string) => Promise<void>
  mark: (id: string, changes: Partial<Pick<Picture, 'picked' | 'rejected'>>) => Promise<void>
}

const POLL_MS = 700
let timer: number | null = null

const busy = (jobs: Job[]) => jobs.some((job) => job.state === 'waiting' || job.state === 'running')
const made = (jobs: Job[]) => jobs.reduce((sum, job) => sum + job.done, 0)

export const useStore = create<State>((set, get) => {
  const fail = (error: unknown) => set({ error: error instanceof Error ? error.message : String(error) })

  const loadLibrary = async () => {
    const { sheets, tray } = await api.library()
    set({ sheets, tray })
  }

  /** Ask how the jobs are getting on while any is waiting or running; the sheets are read
   * again each time a picture is finished, and once more when the last job ends. */
  const watch = () => {
    if (timer !== null) return
    const tick = async () => {
      timer = null
      try {
        const before = get().jobs
        const { jobs } = await api.jobs()
        set({ jobs })
        if (made(jobs) !== made(before) || busy(jobs) !== busy(before)) await loadLibrary()
        if (busy(jobs)) timer = window.setTimeout(() => void tick(), POLL_MS)
      } catch (error) {
        fail(error)
      }
    }
    timer = window.setTimeout(() => void tick(), POLL_MS)
  }

  return {
    options: null,
    request: null,
    sheets: [],
    tray: [],
    jobs: [],
    error: '',

    start: async () => {
      try {
        const options = await api.options()
        set({ options, request: options.settings })
        await loadLibrary()
        const { jobs } = await api.jobs()
        set({ jobs })
        if (busy(jobs)) watch() // a job started before the page was reloaded
      } catch (error) {
        fail(error)
      }
    },

    setRequest: (changes) => {
      const request = get().request
      if (request) set({ request: { ...request, ...changes } })
    },

    makeSheet: async () => {
      const request = get().request
      if (!request) return
      try {
        set({ error: '' })
        const { job } = await api.sheet(request)
        set({ jobs: [...get().jobs.filter((entry) => entry.id !== job.id), job] })
        watch()
      } catch (error) {
        fail(error)
      }
    },

    cancel: async (job) => {
      try {
        await api.cancel(job)
        watch()
      } catch (error) {
        fail(error)
      }
    },

    mark: async (id, changes) => {
      // Shown at once; the answer brings what the library really holds.
      const apply = (picture: Picture): Picture => {
        if (picture.id !== id) return picture
        const next = { ...picture, ...changes }
        if (changes.picked) next.rejected = false
        if (changes.rejected) next.picked = false
        return next
      }
      set({ sheets: get().sheets.map((sheet) => ({ ...sheet, pictures: sheet.pictures.map(apply) })) })
      try {
        const { picture, tray } = await api.mark(id, changes)
        set({
          tray,
          sheets: get().sheets.map((sheet) => ({
            ...sheet,
            pictures: sheet.pictures.map((entry) => (entry.id === picture.id ? picture : entry)),
          })),
        })
      } catch (error) {
        fail(error)
        void loadLibrary().catch(() => undefined)
      }
    },
  }
})
