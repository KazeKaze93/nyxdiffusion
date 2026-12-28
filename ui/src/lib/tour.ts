import { create } from 'zustand'

import { api } from '@/api'
import { LINES, madeFor } from '@/lib/loras'
import { onSaved, SENT, type SavedFile } from '@/lib/saving'
import { foldPanel } from '@/lib/sidePanels'
import { useStore } from '@/store'
import type { Job } from '@/types'

/** The first picture, step by step: a hint beside the real control, from a model to a saved file.
 * Offered once, left at any step, begun again from Settings › Appearance. The steps go on by what
 * is really done on the page; the hint shown is the one that fits how things stand now. */

/** Where it got: kept from one start to the next, as a model may take longer to come than a session lasts. */
export type At = 'model' | 'prompt' | 'generate' | 'save' | 'end'
/** The hint to show: `ready` a model came, `making` the picture is on its way. */
export type Step = 'model' | 'ready' | 'prompt' | 'generate' | 'making' | 'save' | 'end'

interface Tour {
  phase: 'none' | 'offer' | 'on'
  at: At
  /** There was no model when it began: getting one is a step of it. */
  long: boolean
  /** Begun from the offer, which its first `Back` returns to. */
  offered: boolean
  /** The batch asked for on the way, and the picture of it to save. */
  job: string
  sheet: string
  picture: string
  /** The file written, null where only the browser knows of it. */
  file: SavedFile | null
  /** The last try to save failed. */
  failed: boolean
}
const NONE: Tour = { phase: 'none', at: 'model', long: false, offered: false, job: '', sheet: '', picture: '', file: null, failed: false }
export const useTour = create<Tour>(() => NONE)

/** `offered`, `done`, or where a tour not finished stands. */
const KEY = 'nyxdiffusion.tour'
/** Set while the window that made the offer is open: a page loaded anew in it still has it. */
const HERE_KEY = 'nyxdiffusion.tourOffer'
const keep = (value: string) => {
  try {
    window.localStorage.setItem(KEY, value)
  } catch {
    // A browser that keeps nothing: offered again at the next start.
  }
}
const kept = () => {
  try {
    return window.localStorage.getItem(KEY) ?? ''
  } catch {
    return 'done'
  }
}
/** The offer is on the screen: it is not made again at another start. */
export const offerSeen = () => {
  if (kept() !== '') return
  keep('offered')
  try {
    window.sessionStorage.setItem(HERE_KEY, '1')
  } catch {
    // As above.
  }
}
const offeredHere = () => {
  try {
    return window.sessionStorage.getItem(HERE_KEY) === '1'
  } catch {
    return false
  }
}

const put = (change: Partial<Tour>) => {
  useTour.setState(change)
  const { phase, at, long, picture, sheet } = useTour.getState()
  if (phase === 'on') keep(at === 'end' ? 'done' : JSON.stringify({ at, long, picture, sheet }))
}

const underway = (job: Job) => job.kind !== 'prepare' && (job.state === 'waiting' || job.state === 'running' || job.state === 'paused')

const models = () => useStore.getState().options?.models.length ?? 0
/** Something to generate from: words, or a style. */
const written = () => {
  const request = useStore.getState().request
  return !!request && (!!request.prompt.trim() || request.cards.length > 0)
}
/** Anything done in the panel by the person: the offer then goes. */
const begun = () => {
  const { request, jobs, sheets } = useStore.getState()
  return written() || !!request?.refs.length || !!request?.controls?.length || !!request?.regions || !!request?.loras?.length || jobs.some(underway) || sheets.length > 0
}

/** The jobs there were before it began: not the picture of the way. */
let before = new Set<string>()

const focusSoon = (selector: string, tries = 20) => {
  const found = document.querySelector<HTMLElement>(selector)
  // One in a panel that is only just unfolding is there and takes no focus yet.
  if (found?.getClientRects().length) found.focus()
  else if (tries) window.setTimeout(() => focusSoon(selector, tries - 1), 50)
}

/** The prompt's field on Generate. */
export const PROMPT = '#compose-prompt'

/** The panel with the prompt, unfolded when it was folded away: a hint in it is to be seen. */
const unfoldPrompt = () => foldPanel(useStore.getState().middle, 'right', false)

/** To the prompt's field, from another place of Generate. */
export function writePrompt() {
  unfoldPrompt()
  useStore.getState().setOpenPanel('form', false)
  focusSoon(PROMPT)
}

export function beginTour(offered = false) {
  const state = useStore.getState()
  before = new Set(state.jobs.map((job) => job.id))
  const none = !models()
  put({ ...NONE, phase: 'on', at: none ? 'model' : 'prompt', long: none, offered })
  if (state.station !== 'compose') state.goTo('compose')
  // Again and without a model: where the models to start with are.
  if (none && !offered) state.setMiddle('styles')
  state.setOpenPanel('form', false)
  unfoldPrompt()
  if (!none) focusSoon(PROMPT)
}

export const endTour = () => {
  useTour.setState(NONE)
  keep('done')
}
/** What one does by oneself needs no offer any more. */
export const dropOffer = () => {
  if (useTour.getState().phase === 'offer') endTour()
}

export function toPrompt() {
  put({ at: 'prompt' })
  const state = useStore.getState()
  if (state.station !== 'compose') state.goTo('compose')
  writePrompt()
}
export function toGenerate() {
  put({ at: 'generate' })
  unfoldPrompt()
  focusSoon('[data-tour="generate"]')
}
export const toSave = () => put({ at: 'save' })

/** One hint back, or null where there is none before it. Nothing done is undone by it. */
export function backOf(step: Step, tour: Tour): (() => void) | null {
  const offer = tour.offered && !begun() ? () => { useTour.setState({ ...NONE, phase: 'offer', long: !models() }); keep('offered') } : null
  if (step === 'model') return offer
  if (step === 'prompt') return tour.long ? () => put({ at: 'model' }) : offer
  if (step === 'generate') return () => toPrompt()
  if (step === 'save') return () => toGenerate()
  return null
}

/** Whether the picture made on the way is among the results: neither deleted nor cleared off them. */
export const pictureThere = (picture: string) => (state: Pick<ReturnType<typeof useStore.getState>, 'sheets' | 'clearedSheets'>) =>
  !!picture && state.sheets.some((sheet) => !state.clearedSheets.includes(sheet.id) && sheet.pictures.some((one) => one.id === picture))

/** The hint that fits how things stand. */
export function useStep(): Step | null {
  const { phase, at, job, picture } = useTour()
  const none = useStore((state) => !state.options?.models.length)
  const words = useStore((state) => !!state.request && (!!state.request.prompt.trim() || state.request.cards.length > 0))
  const there = useStore(pictureThere(picture))
  if (phase !== 'on') return null
  if (at === 'end') return 'end'
  if (job) return 'making'
  if (at === 'save' && there) return 'save'
  if (none) return 'model'
  if (at === 'model') return 'ready'
  return at === 'prompt' || !words ? 'prompt' : 'generate'
}

/** The number of a step and how many there are; the end is none. */
export const placeOf = (step: Step, long: boolean) => {
  const place = { model: 1, ready: 1, prompt: 2, generate: 3, making: 3, save: 4, end: 4 }[step]
  return { place: long ? place : place - 1, of: long ? 4 : 3 }
}

/** An example prompt for the model chosen: tags where its line was taught by them, else a sentence. */
export function exampleFor(state: Pick<ReturnType<typeof useStore.getState>, 'options' | 'request' | 'models'>): string {
  const { base, line } = madeFor(state.options, state.request?.model || state.options?.model || '', state.models.checkpoints ?? [])
  return LINES.includes(line) || base === 'Anima'
    ? 'no humans, red fox, sitting, autumn forest, falling leaves, sunlight, scenery'
    : 'A red fox sitting in an autumn forest, golden sunlight between the trees'
}

/** Goes along with what is done on the page. Returns its end. */
export function followTour() {
  let decided = false
  /** The batch whose picture is being looked for in the library, as it is not among the results. */
  let sought = ''
  const seek = async (job: Job) => {
    sought = job.id
    try {
      const { sheets } = await api.library()
      // There, and about to come to the page.
      if (sheets.find((sheet) => sheet.id === job.sheet)?.pictures.some((one) => !one.early)) return
      if (useTour.getState().job !== job.id) return
      // Deleted at once, or stopped half-way: there is none to save.
      before.add(job.id)
      put({ job: '', at: 'generate' })
    } catch {
      sought = ''
    }
  }
  const look = () => {
    const state = useStore.getState()
    if (!state.options || !state.request) return
    if (!decided) {
      decided = true
      const was = kept()
      if (was.startsWith('{')) {
        try {
          const { at, long, picture, sheet } = JSON.parse(was) as Tour
          useTour.setState({ ...NONE, phase: 'on', at, long, picture, sheet })
        } catch {
          keep('done')
        }
      } else if ((!was || (was === 'offered' && (offeredHere() || !models()))) && !begun()) useTour.setState({ phase: 'offer', long: !models() })
    }
    const tour = useTour.getState()
    if (tour.phase === 'offer') {
      // A model that came without it, or work begun: the person found the way.
      if ((tour.long && models()) || begun()) endTour()
      return
    }
    if (tour.phase !== 'on') return
    if (!models() && !tour.long) put({ long: true })
    if (tour.job) {
      const job = state.jobs.find((one) => one.id === tour.job)
      if (job && underway(job)) return
      const whole = job?.state === 'done' ? state.sheets.find((sheet) => sheet.id === job.sheet)?.pictures.find((one) => !one.early) : undefined
      // Done, and the results are being read.
      if (job?.state === 'done' && job.pictures.length && !whole) {
        if (sought !== job.id) void seek(job)
        return
      }
      before.add(tour.job)
      put(whole ? { job: '', at: 'save', picture: whole.id, failed: false } : { job: '', at: 'generate' })
      return
    }
    const started = state.jobs.find((job) => job.kind === 'sheet' && !before.has(job.id) && underway(job))
    if (!started) return
    // Another picture after the end: it was read.
    if (tour.at === 'end') return endTour()
    put({ at: 'generate', job: started.id, sheet: started.sheet })
  }
  const over = useStore.subscribe(look)
  look()
  const saving = () => {
    const tour = useTour.getState()
    return tour.phase === 'on' && tour.at === 'save' && !tour.job
  }
  const notHeard = onSaved((file) => {
    if (saving()) put(file ? { at: 'end', file, failed: false } : { failed: true })
  })
  const sent = () => saving() && put({ at: 'end', file: null })
  window.addEventListener(SENT, sent)
  return () => {
    over()
    notHeard()
    window.removeEventListener(SENT, sent)
  }
}
