import { readVariants } from '@/components/Variants'
import { create } from 'zustand'

import { api, type ItemBody } from './api'
import { tellHost, type NodeState } from './bridge'
import type {
  FontMatch,
  Item,
  Look,
  Mode,
  Model,
  Options,
  Point,
  Recipe,
  SessionInfo,
  Shape,
  Status,
  Stroke,
  Variants,
  View,
  Models,
  Search,
} from './types'
import { leftWork } from '@/lib/leftWork'
import { isGone } from '@/lib/refused'
import { thinned } from './thin'
import { t } from '@/lib/i18n'

const FALLBACK_LOOK: Look = {
  font: 'Arial Bold',
  color: '#ffffff',
  ownColor: true,
  size: 1,
  fill: 0.6,
  matchWeight: true,
  weight: 0,
  uneven: 0,
  seed: 0,
  shading: 0.6,
  opacity: 1,
  soften: 0.7,
  shiftX: 0,
  shiftY: 0,
  twoColors: false,
  color2: '#ff5a3c',
  split: 1,
  outline: 0,
  outlineColor: '#000000',
  shadow: 0,
  shadowColor: '#000000',
  shadowX: 0.06,
  shadowY: 0.08,
  shadowBlur: 0.04,
  effect: 'none',
  effectStrength: 1,
  relief: 0,
}

const FALLBACK_MODEL: Model = {
  strength: 0.3,
  steps: 24,
  cfg: 5,
  sampler: t('Euler a'),
  resolution: 1024,
  padding: 64,
  variants: 1,
  cleanPrompt: true,
  guide: '',
  guideWeight: 0.6,
}

const HINT = t('Click the text to replace. Yellow outlines are what the search found.')

let nextKey = 1
let previewTicket = 0
let opening = 0
const lefts = leftWork<{ shown: string; state: Partial<State> }>()

/** What the server takes of a line and of a block; more was cut there without a word. */
export const MOST_STROKES = 60
export const MOST_JOINED = 12
const MOST_STROKE_POINTS = 400
const MOST_PATH_POINTS = 600
/** What a preview is made of. */
const madeOf = (items: Item[], look: Look) => JSON.stringify([bodyOf(items), look])

function bodyOf(items: Item[]): ItemBody[] {
  return items.map((item) => ({ recipe: item.recipe, text: item.text, erase: item.erase || undefined }))
}

/** A recipe without the parts that belong to it as one whole line: what goes into a block. */
function bare(recipe: Recipe): Recipe {
  const { shape: _shape, paint: _paint, path: _path, warp: _warp, ...rest } = recipe
  return rest
}

/** The numbers of found areas a recipe is made of. */
const numbersOf = (recipe: Recipe): number[] => [...(recipe.found === undefined ? [] : [recipe.found]), ...(recipe.join ?? []).flatMap(numbersOf)]

/** The lines of a block, each with a text of its own: as they were joined, or as the block was written since. */
function linesOf(block: Item): Item[] {
  if (!block.recipe.join) return [block]
  const lines = block.lines ?? block.recipe.join.map((recipe) => ({ key: '', recipe, shape: block.shape, text: '' }))
  const filled = lines.filter((line) => line.text.trim())
  if (block.text === textOf(lines)) return lines
  const texts = block.text.split('\n')
  // Written anew with as many lines as were filled: each goes where it was. Otherwise from the first one on.
  const places = filled.length === texts.length ? filled : lines
  return lines.map((line) => ({ ...line, text: texts[places.indexOf(line)] ?? '' }))
}
/** The text of a block: the lines that say something. */
const textOf = (lines: Item[]) => lines.map((line) => line.text).filter((text) => text.trim()).join('\n')

function sameShape(a: Shape, b: Shape) {
  return a.quad.length === b.quad.length && a.quad.every((point, i) => point[0] === b.quad[i][0] && point[1] === b.quad[i][1])
}

interface State {
  options: Options | null
  theme: 'dark' | 'light'
  tab: string
  node: string | null
  session: SessionInfo | null
  /** Where the open picture came from: opened there again when the server has let go of it. */
  from: { url: string; name: string } | null
  items: Item[]
  /** The lines of the pictures used up by "Use as the image", the last one last: they come back with theirs. */
  behind: { items: Item[]; active: string | null; dismissed: number[]; found: SessionInfo['found'] }[]
  mode: Mode
  reach: number
  showFound: boolean
  look: Look
  model: Model
  prompt: string
  negative: string
  view: View
  resultVersion: number | null
  /** The lines and the look `resultVersion` was made of. */
  previewed: string
  /** The variants of the last model pass, to choose from. */
  variants: Variants | null
  loading: boolean
  picking: boolean
  blending: boolean
  blended: boolean
  status: Status
  /** The line the handles and the brush work on. */
  active: string | null
  /** The brush's radius, in screen pixels. */
  brush: number
  /** The fonts most like the old letters of a line, once asked for. */
  matches: { key: string; fonts: FontMatch[] } | null
  matching: boolean
  /** Looks saved under a name, and the one last chosen or saved. */
  presets: Record<string, Look>
  preset: string
  search: Search
  readOld: boolean
  models: Models | null

  init: (options: Options) => void
  setTheme: (theme: 'dark' | 'light') => void
  setTab: (tab: string) => void
  openFile: (file: Blob, name: string) => Promise<void>
  openUrl: (url: string, name: string) => Promise<void>
  /** The editor is left on a version of a picture of the tray; and is back on it, as it was left. */
  leaveOn: (picture: string, shown: string) => void
  comeBack: (picture: string, shown: string, url: string, name: string) => Promise<void>
  openNode: (node: string, state: NodeState) => Promise<void>
  pick: (x: number, y: number) => Promise<void>
  setText: (key: string, text: string) => void
  removeItem: (key: string) => void
  clearItems: () => void
  findAgain: () => Promise<void>
  setMode: (mode: Mode) => void
  setReach: (reach: number) => void
  setShowFound: (show: boolean) => void
  /** Found areas that are no text, by their place among the found: put aside, not outlined, not picked. */
  dismissed: number[]
  /** Puts a found area aside; null brings all of them back. */
  dismiss: (index: number | null) => void
  setLook: (patch: Partial<Look>) => void
  setModel: (patch: Partial<Model>) => void
  setPrompt: (prompt: string) => void
  setNegative: (negative: string) => void
  setView: (view: View) => void
  choose: (index: number) => Promise<void>
  preview: () => Promise<void>
  blend: () => Promise<void>
  apply: () => Promise<void>
  undo: () => Promise<void>
  save: () => Promise<void>
  toGallery: () => Promise<void>
  setStatus: (text: string, tone?: Status['tone']) => void
  setActive: (key: string | null) => void
  setBrush: (radius: number) => void
  setErase: (key: string, erase: boolean) => void
  setShape: (key: string, corners: Point[], bend: number) => Promise<void>
  resetShape: (key: string) => Promise<void>
  addStroke: (key: string, stroke: Stroke) => Promise<void>
  clearStrokes: (key: string) => Promise<void>
  joinItems: () => Promise<void>
  splitItem: (key: string) => Promise<void>
  setPath: (key: string, points: Point[]) => Promise<void>
  clearPath: (key: string) => Promise<void>
  setWarp: (key: string, warp: Point[][]) => Promise<void>
  clearWarp: (key: string) => Promise<void>
  matchFonts: (key: string) => Promise<void>
  setSearch: (search: Search) => Promise<void>
  setReadOld: (readOld: boolean) => void
  /** A detector was installed (KitInstall): it is used from now on. */
  detectorCame: () => Promise<void>
  applyPreset: (name: string) => void
  savePreset: (name: string) => Promise<void>
  deletePreset: (name: string) => Promise<void>
}

export const useStore = create<State>((set, get) => {
  const fail = (error: unknown) => set({ status: { text: error instanceof Error ? error.message : String(error), tone: 'error' } })

  /** What was written while the picture was on its way: its own words do not go over that. */
  let written = { prompt: false, negative: false }

  /** A new image (or the same one after "Use as the image" or "Undo"): nothing is selected on it. */
  const opened = (session: SessionInfo) => set((state) => fresh(state, session, false))
  /** The image of a session after "Use as the image" or "Undo": on the page, or in the work left on it. */
  const openedOn = (of: string, session: SessionInfo, more: (state: State) => Partial<State>) => {
    give(of, (state) => ({ ...fresh(state, session, true), ...more(state) }))
    tellNode()
  }
  const fresh = (state: State, session: SessionInfo, keepPrompt: boolean): Partial<State> => ({
      session,
      behind: [],
      dismissed: [],
      items: [],
      active: null,
      matches: null,
      view: 'result',
      resultVersion: null,
      previewed: '',
      variants: null,
      blended: false,
      blending: false,
      picking: false,
      prompt: keepPrompt || written.prompt ? state.prompt : session.prompt,
      negative: keepPrompt || written.negative ? state.negative : session.negative,
      status: {
        text: session.found.length
          ? t('Possible text areas: {0}. {1}', session.found.length, HINT)
          : t('No text found by itself. Click right on a letter of the text to replace.'),
        tone: 'info',
      },
    })

  /** Sessions opened anew because the server had let go of them: the former name to the present one. */
  const renamed = new Map<string, string>()
  const nameOf = (session: string): string => (renamed.has(session) ? nameOf(renamed.get(session)!) : session)
  const isOpen = (session: string) => get().session?.session === nameOf(session)
  const leftOn = (session: string) => (work: { state: Partial<State> }) => work.state.session?.session === nameOf(session)
  /** What is there of a picture: on the page, or left. */
  const stateOf = (session: string): Partial<State> | undefined => (isOpen(session) ? get() : lefts.find(leftOn(session))?.state)

  /** An answer goes to the picture it was asked for: the open one, or the work left on another. */
  const give = (session: string, change: Partial<State> | ((state: State) => Partial<State>)) => {
    const next = (state: State) => (typeof change === 'function' ? change(state) : change)
    if (isOpen(session)) set((state) => next(state))
    else lefts.change(leftOn(session), (work) => ({ ...work, state: { ...work.state, ...next({ ...get(), ...work.state }) } }))
  }
  const failOn = (session: string, error: unknown) => give(session, { status: { text: error instanceof Error ? error.message : String(error), tone: 'error' } })

  /** Lines of a picture whose text was looked for anew: the found areas may have other numbers now.
   * One that is not found again is picked by its middle. */
  const onto = (before: SessionInfo['found'], now: SessionInfo['found']) => {
    const there = (number: number): Recipe => {
      const was = before[number]
      const found = was ? now.findIndex((shape) => sameShape(shape, was)) : -1
      if (found >= 0 || !was) return { found: Math.max(found, 0) }
      const middle = (axis: 0 | 1) => Math.round(was.quad.reduce((sum, point) => sum + point[axis], 0) / was.quad.length)
      return { at: [middle(0), middle(1)], reach: get().reach }
    }
    const moved = (recipe: Recipe): Recipe => {
      const { found, join, ...rest } = recipe
      return { ...(found === undefined ? {} : there(found)), ...(join ? { join: join.map(moved) } : {}), ...rest }
    }
    const put = (item: Item): Item => ({ ...item, recipe: moved(item.recipe), ...(item.lines ? { lines: item.lines.map(put) } : {}) })
    return { there, put }
  }

  /** The server has let go of the open picture (it was started again, or others took the room): the
   * picture is opened there anew, and the lines are put on it. What the server drew is made again. */
  let coming: { session: string; done: Promise<boolean> } | null = null
  const openAnew = (session: string) => {
    const lost = nameOf(session)
    if (coming?.session !== lost) coming = { session: lost, done: putAgain(lost).finally(() => { coming = null }) }
    return coming.done
  }
  const putAgain = async (lost: string) => {
    const { session: before, from } = get()
    if (!before || before.session !== lost || !from) return false
    const response = await fetch(from.url)
    if (!response.ok) throw new Error(t('Could not load the image ({0}).', response.status))
    const session = await api.upload(await response.blob(), from.name)
    if (get().session?.session !== lost) return false
    const { there, put } = onto(before.found, session.found)
    const items = get().items.map(put)
    const { selections } = items.length ? await api.resolve(session.session, bodyOf(items)) : { selections: [] }
    if (get().session?.session !== lost) return false
    renamed.set(lost, session.session)
    const history = before.history > 0
    set((state) => ({
      session,
      behind: [],
      items: state.items.map((item) => {
        const index = items.findIndex((one) => one.key === item.key)
        return index < 0 ? put(item) : { ...items[index], text: item.text, erase: item.erase, shape: selections[index] ?? item.shape }
      }),
      dismissed: state.dismissed.flatMap((number) => there(number).found ?? []),
      matches: null,
      resultVersion: null,
      previewed: '',
      variants: null,
      blended: false,
      blending: false,
      picking: false,
      loading: false,
      status: {
        text: history
          ? t('The engine no longer had this picture, so it was reopened from the tray with your text lines. The result you were using as the image is lost.')
          : t('The engine no longer had this picture, so it was reopened with your text lines.'),
        tone: 'warning',
      },
    }))
    void get().preview()
    return true
  }

  /** Ask for a picture. One the server has let go of is opened anew and asked for again. */
  const ask = async <T>(session: string, call: (session: string) => Promise<T>): Promise<T> => {
    try {
      return await call(nameOf(session))
    } catch (error) {
      if (!isGone(error) || !isOpen(session) || !(await openAnew(session))) throw error
      return call(nameOf(session))
    }
  }
  /** The same for what stands on a result: that is gone with the session, so it is not asked again. */
  const askOnce = async <T>(session: string, call: (session: string) => Promise<T>): Promise<T | null> => {
    try {
      return await call(nameOf(session))
    } catch (error) {
      if (!isGone(error) || !isOpen(session) || !(await openAnew(session))) throw error
      return null
    }
  }

  /** What changes the lines of one picture goes one after another: each starts from what the one before left. */
  const turns = new Map<string, Promise<unknown>>()
  const inTurn = <T>(session: string, work: () => Promise<T>): Promise<T> => {
    const mine = (turns.get(session) ?? Promise.resolve()).then(work)
    const over = mine.catch(() => undefined).then(() => { if (turns.get(session) === over) turns.delete(session) })
    turns.set(session, over)
    return mine
  }

  /** Work out a changed recipe of one line on the server, and keep it when it means something. */
  const remake = async (key: string, change: (recipe: Recipe) => Recipe | null, note?: string) => {
    const session = get().session?.session
    if (!session) return false
    return inTurn(session, async () => {
      const wanted = () => {
        const item = stateOf(session)?.items?.find((entry) => entry.key === key)
        return item ? change(item.recipe) : null
      }
      if (!wanted()) return false
      try {
        let recipe: Recipe | null = null
        const { selections } = await ask(session, (id) => {
          recipe = wanted()
          return recipe ? api.resolve(id, [{ recipe, text: '' }]) : Promise.resolve({ selections: [] })
        })
        const shape = selections[0]
        if (!shape || !recipe) {
          give(session, { status: { text: t('That leaves nothing of the line: the change is not kept.'), tone: 'warning' } })
          return false
        }
        const made: Recipe = recipe
        give(session, (state) => ({
          items: state.items.map((item) => (item.key === key ? { ...item, recipe: made, shape } : item)),
          ...(note ? { status: { text: note, tone: 'info' as const } } : {}),
        }))
        tellNode()
        return true
      } catch (error) {
        failOn(session, error)
        return false
      }
    })
  }

  /** ComfyUI keeps the selections and the look in the node: tell it after every change. */
  const tellNode = () => {
    const { node, items, look } = get()
    if (node) tellHost({ type: 'TF_STATE', state: { items: bodyOf(items), look } })
  }

  return {
    options: null,
    theme: 'dark',
    tab: 'txt2img',
    node: null,
    session: null,
    from: null,
    items: [],
    behind: [],
    mode: 'new',
    reach: 0.3,
    showFound: true,
    dismissed: [],
    dismiss: (index) => set((state) => ({ dismissed: index === null ? [] : [...state.dismissed.filter((one) => one !== index), index] })),
    look: FALLBACK_LOOK,
    model: FALLBACK_MODEL,
    prompt: '',
    negative: '',
    view: 'result',
    resultVersion: null,
    previewed: '',
    variants: null,
    loading: false,
    picking: false,
    blending: false,
    blended: false,
    status: { text: t('Drop an image here, paste one, or open a file.'), tone: 'info' },
    active: null,
    brush: 12,
    matches: null,
    matching: false,
    presets: {},
    preset: '',
    search: 'auto',
    readOld: true,
    models: null,

    init: (options) =>
      set({
        options,
        look: { ...FALLBACK_LOOK, ...options.settings.look },
        model: {
          ...FALLBACK_MODEL,
          ...options.settings.model,
          // A ControlNet model kept from before that the host no longer has is dropped.
          guide: (options.controlnets ?? []).includes(options.settings.model.guide ?? '') ? options.settings.model.guide : '',
          // How many variants: 1 the first time, then the last choice.
          variants: readVariants('text'),
        },
        reach: options.settings.reach,
        showFound: options.settings.showFound,
        presets: options.presets ?? {},
        search: options.settings.search ?? 'auto',
        readOld: options.settings.readOld ?? true,
        models: options.models ?? null,
      }),

    setTheme: (theme) => set({ theme }),
    setTab: (tab) => set({ tab }),

    openFile: async (file, name) => {
      written = { prompt: false, negative: false }
      set({ loading: true, status: { text: t('Opening the image and looking for text…'), tone: 'info' } })
      try {
        opened(await api.upload(file, name))
      } catch (error) {
        fail(error)
      } finally {
        set({ loading: false })
      }
    },

    openUrl: async (url, name) => {
      const mine = ++opening
      previewTicket++
      written = { prompt: false, negative: false }
      // The picture before is no longer here: nothing of it can be kept as the one being opened.
      set({ prompt: '', negative: '', session: null, from: { url, name }, items: [], active: null, dismissed: [], matches: null, resultVersion: null, previewed: '', variants: null, blended: false, blending: false, picking: false, matching: false, loading: true, status: { text: t('Opening the image and looking for text…'), tone: 'info' } })
      try {
        const response = await fetch(url)
        if (!response.ok) throw new Error(t('Could not load the image ({0}).', response.status))
        const session = await api.upload(await response.blob(), name)
        if (mine === opening) opened(session)
      } catch (error) {
        if (mine === opening) fail(error)
      } finally {
        if (mine === opening) set({ loading: false })
      }
    },

    leaveOn: (picture, shown) => {
      const { session, behind, from, items, active, dismissed, matches, view, resultVersion, previewed, variants, blended, blending, prompt, negative, status } = get()
      opening += 1 // a picture still on its way is not opened over the next one
      previewTicket++ // and a preview of this one is not shown on it
      if (session) lefts.leave(picture, { shown, state: { session, behind, from, items, active, dismissed, matches, view, resultVersion, previewed, variants, blended, blending, prompt, negative, status } })
      set({ session: null }) // an answer that comes from now on goes to the work left
    },

    comeBack: async (picture, shown, url, name) => {
      const work = lefts.back(picture, shown)
      if (!work) return get().openUrl(url, name)
      const session = work.state.session!.session
      set({ ...work.state, loading: false, picking: false, matching: false })
      try {
        // The lines are held by the page: when the server has let go of the picture they are put on it anew.
        await ask(session, (id) => api.resolve(id, []))
      } catch (error) {
        failOn(session, error)
      }
    },

    openNode: async (node, state) => {
      written = { prompt: false, negative: false }
      set({ node, loading: true, status: { text: t('Opening the image the node received…'), tone: 'info' } })
      if (state.look) set((current) => ({ look: { ...current.look, ...state.look } }))
      try {
        const session = await api.node(node)
        opened(session)
        const saved = (state.items || []).filter((item) => item && item.recipe)
        if (saved.length) {
          const { selections } = await api.resolve(session.session, saved)
          const items: Item[] = []
          saved.forEach((item, index) => {
            const shape = selections[index]
            if (shape)
              items.push({ key: `i${nextKey++}`, recipe: item.recipe, shape, text: item.text || '', erase: !!item.erase })
          })
          set({ items, active: items.length ? items[items.length - 1].key : null })
        }
      } catch (error) {
        fail(error)
      } finally {
        set({ loading: false })
      }
    },

    pick: async (x, y) => {
      const { session: opened, picking } = get()
      if (!opened || picking) return
      const session = opened.session
      set({ picking: true })
      await inTurn(session, async () => {
        try {
          const { mode, reach } = { ...get(), ...stateOf(session) }
          let last: Item | undefined
          const answer = await ask(session, (id) => {
            const { items = [], active } = stateOf(session) ?? {}
            last = mode === 'extend' ? (items.find((item) => item.key === active) ?? items[items.length - 1]) : undefined
            return api.pick(id, x, y, reach, last?.recipe)
          })
          if (!answer.recipe || !answer.selection) {
            give(session, { status: { text: t('No text found there. Click directly on a letter or widen the search area.'), tone: 'warning' } })
            return
          }
          const shape = answer.selection
          const recipe = answer.recipe
          give(session, (state) => {
            let next: Item[]
            let active: string
            if (last) {
              const { key } = last
              next = state.items.map((item) => (item.key === key ? { ...item, recipe, shape } : item))
              active = key
            } else {
              const existing = state.items.find((item) => sameShape(item.shape, shape))
              // A new line starts with what its old letters say, when they can be read.
              const fresh = existing ?? { key: `i${nextKey++}`, recipe, shape, text: answer.reading ?? '' }
              next = mode === 'add' ? (existing ? state.items : [...state.items, fresh]) : [fresh]
              active = fresh.key
            }
            return {
              items: next,
              active,
              status: {
                text:
                  next.length > 1
                    ? t('{0} lines selected. Type the new text for each.', next.length)
                    : t('Selected: {0} × {1} px. Type the new text.', shape.width, shape.height),
                tone: 'info',
              },
            }
          })
          tellNode()
        } catch (error) {
          failOn(session, error)
        }
      })
      give(session, { picking: false })
    },

    setText: (key, text) => {
      set((state) => ({ items: state.items.map((item) => (item.key === key ? { ...item, text } : item)) }))
      tellNode()
    },

    removeItem: (key) => {
      set((state) => ({
        items: state.items.filter((item) => item.key !== key),
        active: state.active === key ? null : state.active,
      }))
      tellNode()
    },

    clearItems: () => {
      set({ items: [], active: null, status: { text: HINT, tone: 'info' } })
      tellNode()
    },

    findAgain: async () => {
      const session = get().session?.session
      if (!session) return
      set({ loading: true })
      await inTurn(session, async () => {
        try {
          // The lines written or erased stay: they are the work, not what was found.
          const kept = (item: Item) => !!item.text.trim() || !!item.erase
          const { found, held = [] } = await ask(session, (id) =>
            api.find(id, [...new Set((stateOf(session)?.items ?? []).flatMap((item) => [item, ...(item.lines ?? [])]).flatMap((item) => numbersOf(item.recipe)))]),
          )
          const count = found.length - held.length
          give(session, (state) => ({
            session: state.session ? { ...state.session, found, held } : state.session,
            dismissed: [],
            items: state.items.filter(kept),
            active: state.items.some((item) => item.key === state.active && kept(item)) ? state.active : null,
            status: { text: count ? t('Possible text areas: {0}. {1}', count, HINT) : t('No text found by itself.'), tone: 'info' },
          }))
          tellNode()
        } catch (error) {
          failOn(session, error)
        }
      })
      give(session, { loading: false })
    },

    setMode: (mode) => set({ mode }),
    setReach: (reach) => set({ reach }),
    setShowFound: (showFound) => set({ showFound }),

    setLook: (patch) => {
      set((state) => ({ look: { ...state.look, ...patch } }))
      tellNode()
    },

    setModel: (patch) => set((state) => ({ model: { ...state.model, ...patch } })),
    setPrompt: (prompt) => {
      written.prompt = true
      set({ prompt })
    },
    setNegative: (negative) => {
      written.negative = true
      set({ negative })
    },
    setView: (view) => set({ view }),

    preview: async () => {
      const { session: opened, items, look, blending, previewed } = get()
      // The result is of these lines already (blended, perhaps), or the model is at it.
      if (!opened || blending || madeOf(items, look) === previewed) return
      const session = opened.session
      const ticket = ++previewTicket
      try {
        let asked = ''
        const answer = await askOnce(session, (id) => {
          asked = madeOf(items, look)
          return api.preview(id, bodyOf(items), look)
        })
        // A newer preview is on its way, or the picture was opened anew and is previewed there.
        if (!answer || ticket !== previewTicket || !isOpen(session)) return
        set({
          resultVersion: answer.empty ? null : answer.version,
          previewed: asked,
          blended: false,
          variants: null,
          view: 'result',
        })
      } catch (error) {
        if (ticket === previewTicket) failOn(session, error)
      }
    },

    choose: async (index) => {
      const { session: opened, variants } = get()
      if (!opened || !variants || index === variants.chosen) return
      const session = opened.session
      try {
        const answer = await askOnce(session, (id) => api.choose(id, index))
        if (!answer) return
        give(session, (state) =>
          // Another pass was made meanwhile: the answer is of the variants before it.
          state.variants?.version !== variants.version
            ? {}
            : {
                resultVersion: answer.version,
                variants: { ...state.variants, chosen: index },
                view: 'result',
                status: { text: t('Variant {0} (seed {1}) is the result.', index + 1, variants.seeds[index]), tone: 'info' },
              },
        )
      } catch (error) {
        failOn(session, error)
      }
    },

    blend: async () => {
      const { session: opened, items, look, model, prompt, negative, blending } = get()
      if (!opened || blending) return
      if (!items.some((item) => item.text.trim() || item.erase)) {
        set({ status: { text: t('Type the new text first, or mark a line as erase only.'), tone: 'warning' } })
        return
      }
      const session = opened.session
      previewTicket++ // a preview still on its way must not cover the blended result
      const begun = { blending: true, status: { text: t('The model is blending the letters in…'), tone: 'info' as const } }
      set(begun)
      try {
        let asked = items
        const answer = await ask(session, (id) => {
          previewTicket++
          asked = stateOf(session)?.items ?? items
          give(session, begun)
          return api.blend(id, bodyOf(asked), look, { ...model, prompt, negative })
        })
        const count = answer.variants ?? 0
        const left = answer.removed?.length ? t(' Left out of the prompt: {0}.', answer.removed.join(', ')) : ''
        const done =
          count > 1
            ? t('{0} variants. Pick the one whose letters came out right, under the image.', count)
            : t('Blended in. Save it, send it on or use it as the starting picture.')
        give(session, {
          resultVersion: answer.version,
          previewed: madeOf(asked, look),
          view: 'result',
          blended: answer.blended,
          variants: count > 1 ? { count, chosen: 0, seeds: answer.seeds ?? [], version: answer.version } : null,
          status: answer.blended
            ? answer.warning
              ? { text: answer.warning + left, tone: 'warning' }
              : { text: done + left, tone: 'success' }
            : { text: (answer.warning || t('The model pass failed.')) + left, tone: 'warning' },
        })
      } catch (error) {
        failOn(session, error)
      } finally {
        give(session, { blending: false })
        // Changed while the model was at it: the result shown is of what is written now.
        if (isOpen(session)) void get().preview()
      }
    },

    apply: async () => {
      const { session: before, resultVersion } = get()
      if (!before || resultVersion === null) return
      const session = before.session
      try {
        const answer = await askOnce(session, (id) => api.apply(id))
        if (answer) openedOn(session, answer, ({ behind, items, active, dismissed }) => ({ behind: [...behind, { items, active, dismissed, found: before.found }] }))
      } catch (error) {
        failOn(session, error)
      }
    },

    undo: async () => {
      const { session: before } = get()
      if (!before || !before.history) return
      const session = before.session
      try {
        const answer = await askOnce(session, (id) => api.undo(id))
        if (!answer) return
        const { behind = [] } = stateOf(session) ?? {}
        const was = behind[behind.length - 1]
        openedOn(session, answer, () => ({ behind: behind.slice(0, -1) }))
        if (!was?.items.length) return
        // The lines written on it come back too, on the areas as they were found now.
        const { there, put } = onto(was.found, answer.found)
        const items = was.items.map(put)
        const { selections } = await api.resolve(nameOf(session), bodyOf(items))
        give(session, (state) =>
          state.session?.version !== answer.version
            ? {}
            : {
                items: [...items.map((item, index) => ({ ...item, shape: selections[index] ?? item.shape })), ...state.items],
                active: state.active ?? was.active,
                dismissed: was.dismissed.flatMap((number) => there(number).found ?? []),
              },
        )
        tellNode()
      } catch (error) {
        failOn(session, error)
      }
    },

    save: async () => {
      const { session, tab } = get()
      if (!session) return
      try {
        const { path } = await api.save(session.session, tab)
        set({ status: { text: t('Saved: {0}', path), tone: 'success' } })
      } catch (error) {
        fail(error)
      }
    },

    toGallery: async () => {
      // Kept a moment after the last letter: with it.
      const session = get().session?.session
      if (!session) return
      await get().preview()
      try {
        // Opened anew instead: what was to be kept is gone, and the page has said so.
        if (!(await askOnce(session, (id) => api.resolve(id, [])))) return
      } catch {
        // Keeping says itself what is wrong.
      }
      if (isOpen(session) && nameOf(session) === session) tellHost({ type: 'TF_TO_GALLERY', session })
    },

    setStatus: (text, tone = 'info') => set({ status: { text, tone } }),

    setActive: (active) => set({ active }),
    setBrush: (brush) => set({ brush }),

    setErase: (key, erase) => {
      set((state) => ({ items: state.items.map((item) => (item.key === key ? { ...item, erase } : item)) }))
      tellNode()
    },

    setShape: async (key, corners, bend) => {
      await remake(key, (recipe) => ({ ...recipe, shape: { corners, bend: Math.round(bend * 10) / 10 } }))
    },

    resetShape: async (key) => {
      await remake(key, ({ shape, ...recipe }) => (shape ? recipe : null), t('The new text uses the area detected from the old letters.'))
    },

    addStroke: async (key, stroke) => {
      if (!stroke.points.length) return
      const thin = { ...stroke, points: thinned(stroke.points, MOST_STROKE_POINTS) }
      let full = false
      await remake(key, (recipe) => {
        full = (recipe.paint?.length ?? 0) >= MOST_STROKES
        return full ? null : { ...recipe, paint: [...(recipe.paint ?? []), thin] }
      })
      if (full) set({ status: { text: t('A line takes no more than {0} brush strokes: this one is not added.', MOST_STROKES), tone: 'warning' } })
    },

    clearStrokes: async (key) => {
      await remake(key, ({ paint, ...recipe }) => (paint ? recipe : null), t('The brush strokes of the line are gone.'))
    },

    joinItems: async () => {
      const session = get().session?.session
      if (!session || get().items.length < 2) return
      await inTurn(session, async () => {
        const parts = () => (stateOf(session)?.items ?? []).flatMap(linesOf)
        const before = parts()
        if (before.length < 2) return
        if (before.length > MOST_JOINED) {
          give(session, { status: { text: t('A block takes no more than {0} lines: these stay as they are.', MOST_JOINED), tone: 'warning' } })
          return
        }
        try {
          let recipe: Recipe = {}
          const { selections } = await ask(session, (id) => {
            const lines = parts()
            const paint = lines.flatMap((line) => line.recipe.paint ?? []).slice(0, MOST_STROKES)
            recipe = { join: lines.map((line) => bare(line.recipe)), ...(paint.length ? { paint } : {}) }
            return api.resolve(id, [{ recipe, text: '' }])
          })
          const shape = selections[0]
          if (!shape) throw new Error(t('The lines could not be joined.'))
          const key = `i${nextKey++}`
          give(session, (state) => {
            // What was typed meanwhile goes with it; a line removed meanwhile leaves the block as it is.
            const lines = state.items.flatMap(linesOf)
            if (lines.length !== recipe.join?.length) return {}
            return {
              items: [{ key, recipe, shape, text: textOf(lines), lines }],
              active: key,
              status: { text: t('{0} lines joined into one block. Type its text: a line break starts a new line.', lines.length), tone: 'info' },
            }
          })
          tellNode()
        } catch (error) {
          failOn(session, error)
        }
      })
    },

    splitItem: async (key) => {
      const session = get().session?.session
      if (!session) return
      await inTurn(session, async () => {
        const block = () => stateOf(session)?.items?.find((item) => item.key === key)
        if (!block()?.recipe.join) return
        /** The lines, and on the first of them the strokes made on the block. */
        const parts = (from: Item) => {
          const lines = linesOf(from)
          const carried = lines.reduce((sum, line) => sum + (line.recipe.paint?.length ?? 0), 0)
          const added = from.recipe.paint?.slice(carried) ?? []
          return lines.map((line, index) => (index || !added.length ? line : { ...line, recipe: { ...line.recipe, paint: [...(line.recipe.paint ?? []), ...added] } }))
        }
        try {
          let asked: Item[] = []
          const { selections } = await ask(session, (id) => {
            const from = block()
            asked = from ? parts(from) : []
            return api.resolve(id, asked.map((line) => ({ recipe: line.recipe, text: '' })))
          })
          give(session, (state) => {
            const from = state.items.find((item) => item.key === key)
            if (!from) return {}
            const made = parts(from).map((line, index) => ({ ...line, key: `i${nextKey++}`, shape: selections[index] ?? line.shape }))
            return {
              items: state.items.flatMap((item) => (item.key === key ? made : [item])),
              active: made.length ? made[0].key : null,
              status: { text: t('The block is {0} lines again.', made.length), tone: 'info' },
            }
          })
          tellNode()
        } catch (error) {
          failOn(session, error)
        }
      })
    },

    setPath: async (key, points) => {
      if (points.length < 2) return
      const rounded = thinned(points, MOST_PATH_POINTS).map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10] as Point)
      // A new place for the text: the hand shape and the warp were made for the old one.
      await remake(key, ({ shape: _shape, warp: _warp, ...recipe }) => ({ ...recipe, path: rounded }), t('The new text follows the line you drew.'))
    },

    clearPath: async (key) => {
      await remake(key, ({ path, warp: _warp, ...recipe }) => (path ? recipe : null), t('The new text is back where the old one was.'))
    },

    setWarp: async (key, warp) => {
      const rounded = warp.map((row) => row.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10] as Point))
      const moved = rounded.some((row) => row.some(([x, y]) => x !== 0 || y !== 0))
      await remake(key, ({ warp: _warp, ...recipe }) => (moved ? { ...recipe, warp: rounded } : recipe))
    },

    clearWarp: async (key) => {
      await remake(key, ({ warp, ...recipe }) => (warp ? recipe : null), t('The letters are no longer bent by hand.'))
    },

    setSearch: async (search) => {
      set({ search })
      const { look, model, reach, showFound, readOld, session } = get()
      try {
        // The server looks by what is kept: keep it now, then look again.
        await api.saveSettings({ look, model, reach, showFound, search, readOld })
        set({ models: await api.models('status') })
        if (session) await get().findAgain()
      } catch (error) {
        fail(error)
      }
    },

    setReadOld: (readOld) => {
      set({ readOld })
      const { look, model, reach, showFound, search } = get()
      // The server reads the old letters by what is kept: keep it now, not a moment later.
      void api.saveSettings({ look, model, reach, showFound, search, readOld }).catch(() => undefined)
    },

    detectorCame: async () => {
      try {
        set({ models: await api.models('status'), status: { text: t('The detector is installed. Find text with it now.'), tone: 'success' } })
        if (get().session) await get().findAgain()
      } catch (error) {
        fail(error)
      }
    },

    applyPreset: (name) => {
      const saved = get().presets[name]
      if (!saved) return
      const fonts = get().options?.fonts ?? []
      // A font the preset names but this host lacks leaves the current one in place.
      const look = { ...FALLBACK_LOOK, ...saved, font: fonts.includes(saved.font) ? saved.font : get().look.font }
      set({ look, preset: name, status: { text: t('Preset “{0}”.', name), tone: 'info' } })
      tellNode()
    },

    savePreset: async (name) => {
      const clean = name.trim()
      if (!clean) return
      try {
        const { presets } = await api.presets('save', clean, get().look)
        set({ presets, preset: clean, status: { text: t('The preset is saved as “{0}”.', clean), tone: 'success' } })
      } catch (error) {
        fail(error)
      }
    },

    deletePreset: async (name) => {
      try {
        const { presets } = await api.presets('delete', name)
        set((state) => ({
          presets,
          preset: state.preset === name ? '' : state.preset,
          status: { text: t('“{0}” is deleted.', name), tone: 'info' },
        }))
      } catch (error) {
        fail(error)
      }
    },

    matchFonts: async (key) => {
      const { session: opened, matching } = get()
      if (!opened || matching) return
      const session = opened.session
      const recipe = () => stateOf(session)?.items?.find((entry) => entry.key === key)?.recipe
      if (!recipe()) return
      set({ matching: true })
      try {
        const { fonts } = await ask(session, (id) => api.match(id, recipe() ?? {}))
        give(session, {
          matches: { key, fonts },
          status: fonts.length
            ? { text: t('Closest to the old letters: {0}. Pick one of the five below the font list.', fonts[0].name), tone: 'info' }
            : { text: t('Too few or too blurry letters to identify the original font.'), tone: 'warning' },
        })
      } catch (error) {
        failOn(session, error)
      } finally {
        give(session, { matching: false })
      }
    },
  }
})
