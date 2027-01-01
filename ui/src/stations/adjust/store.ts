import { create } from 'zustand'

import type { Look, Lut, UnusableLook } from '@/types'

import { empty, same, type Channel, type HslField, type HslRange, type Stack } from './stack'

/* Adjust's own state: the stack, its history of 100 steps, and what the panel
 * has chosen. One gesture is one step: `begin` before it, `live` while it moves, `end` after. */

const HISTORY = 100
const OPEN_KEY = 'nyxdiffusion.adjust.open'

/** Which sections are open, kept across reloads; Tone, Colour and Parts start open. */
function storedOpen(): Record<string, boolean> {
  const start = { tone: true, colour: true, detail: false, light: false, texture: false, parts: true }
  try {
    const kept = JSON.parse(window.localStorage.getItem(OPEN_KEY) ?? 'null')
    if (kept && typeof kept === 'object') return { ...start, ...(kept as Record<string, boolean>) }
  } catch {
    // nothing kept, or no storage
  }
  return start
}

export type Picking = null | 'grey' | 'colour' | 'focus' | 'dof_gradient'

/** The picture's depth as the page holds it: being worked out, read (0..100 on a small grid,
 * near high), or why not. */
export type Depth =
  | { source: string; state: 'working' }
  | { source: string; state: 'ready'; values: Float32Array; width: number; height: number }
  | { source: string; state: 'failed'; why: string }
export type BrushTool = 'brush' | 'erase'

interface AdjustState {
  /** The tray picture Adjust is open for, the version it grades, and the stack it opened with. */
  picture: string | null
  source: string
  opened: Stack
  stack: Stack
  past: Stack[]
  future: Stack[]
  /** The stack before the gesture under way, or null. */
  base: Stack | null

  open: (picture: string, source: string, stack: Stack) => void
  /** Set the stack as one step of the history. */
  apply: (stack: Stack) => void
  begin: () => void
  live: (stack: Stack) => void
  end: () => void
  undo: () => void
  redo: () => void

  sections: Record<string, boolean>
  toggleSection: (id: string) => void
  channel: Channel
  setChannel: (channel: Channel) => void
  /** The curve drawn as a square over the panel's width. */
  largeCurve: boolean
  hslField: HslField
  setHslField: (field: HslField) => void
  /** A colour range found by the colour picker, shown for a moment. */
  flash: HslRange | null
  setFlash: (range: HslRange | null) => void
  picking: Picking
  setPicking: (picking: Picking) => void

  chosen: string | null
  choose: (id: string | null) => void
  tool: BrushTool
  setTool: (tool: BrushTool) => void
  size: number
  setSize: (size: number) => void
  soft: number
  setSoft: (soft: number) => void
  showMask: boolean
  setShowMask: (show: boolean) => void
  /** A gesture on the mask is under way: the overlay shows it whatever `showMask` says. */
  masking: boolean
  setMasking: (masking: boolean) => void

  /** The preview as shown, small: its histogram (every 4th pixel) and its pixels, for the
   * colour picker and the brightness mask's overlay. */
  histogram: { r: Uint32Array; g: Uint32Array; b: Uint32Array } | null
  shown: ImageData | null
  setShown: (shown: ImageData | null, histogram: AdjustState['histogram']) => void
  /** The source's pixels, small: what a brightness mask is read on. */
  sourcePixels: ImageData | null
  setSourcePixels: (pixels: ImageData | null) => void
  /** The source's depth, for depth of field and depth masks; null until asked for. */
  depth: Depth | null
  setDepth: (depth: Depth | null) => void

  looks: Look[]
  /** Kept, but not to be used now. */
  unusable: UnusableLook[]
  /** The name of the copy of a file of presets that cannot be read, until the next one is saved. */
  damagedLooks: string
  setLooks: (answer: { looks: Look[]; unusable: UnusableLook[]; damaged: string }) => void
  /** The LUTs taken in (.cube files). */
  luts: Lut[]
  setLuts: (luts: Lut[]) => void
  /** The look in use and the stack it set, to say `· changed` once a slider moves. */
  look: { name: string; stack: Stack } | null
  setLook: (look: { name: string; stack: Stack } | null) => void
}

const pushed = (past: Stack[], stack: Stack) => [...past, stack].slice(-HISTORY)

export const useAdjust = create<AdjustState>((set, get) => ({
  picture: null,
  source: '',
  opened: empty(),
  stack: empty(),
  past: [],
  future: [],
  base: null,

  open: (picture, source, stack) =>
    set({ picture, source, opened: stack, stack, past: [], future: [], base: null, chosen: null, picking: null, masking: false, look: null }),

  apply: (stack) => {
    const { stack: now } = get()
    if (same(now, stack) && JSON.stringify(now.parts.map((part) => part.id)) === JSON.stringify(stack.parts.map((part) => part.id))) return
    set({ stack, past: pushed(get().past, now), future: [], base: null })
  },
  begin: () => set({ base: get().stack }),
  live: (stack) => set({ stack }),
  end: () => {
    const { base, stack, past } = get()
    if (!base) return
    set(same(base, stack) ? { base: null } : { base: null, past: pushed(past, base), future: [] })
  },
  undo: () => {
    const { past, stack, future } = get()
    if (!past.length) return
    set({ stack: past[past.length - 1], past: past.slice(0, -1), future: [stack, ...future], base: null })
  },
  redo: () => {
    const { past, stack, future } = get()
    if (!future.length) return
    set({ stack: future[0], future: future.slice(1), past: pushed(past, stack), base: null })
  },

  sections: storedOpen(),
  toggleSection: (id) => {
    const sections = { ...get().sections, [id]: !get().sections[id] }
    try {
      window.localStorage.setItem(OPEN_KEY, JSON.stringify(sections))
    } catch {
      // without storage it lasts until the page is loaded anew
    }
    set({ sections })
  },
  channel: 'all',
  largeCurve: false,
  setChannel: (channel) => set({ channel }),
  hslField: 'hue',
  setHslField: (hslField) => set({ hslField }),
  flash: null,
  setFlash: (flash) => set({ flash }),
  picking: null,
  setPicking: (picking) => set({ picking }),

  chosen: null,
  choose: (chosen) => set({ chosen }),
  tool: 'brush',
  setTool: (tool) => set({ tool }),
  size: 56,
  setSize: (size) => set({ size: Math.max(4, Math.min(300, Math.round(size))) }),
  soft: 60,
  setSoft: (soft) => set({ soft }),
  showMask: false,
  setShowMask: (showMask) => set({ showMask }),
  masking: false,
  setMasking: (masking) => set({ masking }),

  histogram: null,
  shown: null,
  setShown: (shown, histogram) => set({ shown, histogram }),
  sourcePixels: null,
  setSourcePixels: (sourcePixels) => set({ sourcePixels }),
  depth: null,
  setDepth: (depth) => set({ depth }),

  looks: [],
  unusable: [],
  damagedLooks: '',
  setLooks: ({ looks, unusable, damaged }) => set({ looks, unusable, damagedLooks: damaged }),
  luts: [],
  setLuts: (luts) => set({ luts }),
  look: null,
  setLook: (look) => set({ look }),
}))
