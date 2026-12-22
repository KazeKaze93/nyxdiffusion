import { useState } from 'react'
import { create } from 'zustand'

import { useHoldKey } from '@/lib/holdKey'

/* A result beside the picture it was made from, the same way in every Fix tool (remark 21b). */

/** The result alone, the two beside each other, or one over the other with a line between. */
export type CompareMode = 'result' | 'side' | 'slider'
const KEY = 'nyxdiffusion.compare'
const MODES: CompareMode[] = ['result', 'side', 'slider']
export const LOW = 0.02
export const HIGH = 0.98

function read(): { mode: CompareMode; at: number } {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) || '{}') as { mode?: CompareMode; at?: number }
    return {
      mode: kept.mode && MODES.includes(kept.mode) ? kept.mode : 'result',
      at: typeof kept.at === 'number' && kept.at >= LOW && kept.at <= HIGH ? kept.at : 0.5,
    }
  } catch {
    return { mode: 'result', at: 0.5 }
  }
}
/** Chosen once for every tool, and kept in this browser. */
export const useCompareStore = create<{ mode: CompareMode; at: number }>(read)
export function setCompare(change: Partial<{ mode: CompareMode; at: number }>) {
  useCompareStore.setState(change)
  try {
    localStorage.setItem(KEY, JSON.stringify(useCompareStore.getState()))
  } catch {
    // Kept until the page is loaded anew.
  }
}

/** A view of the tool's own that stands first in the row (Text: the lines to pick), where nothing
 * is compared. */
export interface CompareBase {
  label: string
  hint: string
  on: boolean
  choose: () => void
  /** Back to the result, when one of the comparisons is chosen. */
  leave: () => void
}

export interface Compare {
  /** There is a result to compare. */
  can: boolean
  mode: CompareMode
  modes: CompareMode[]
  /** The original is shown while a key or the button is held. */
  held: boolean
  hold: (held: boolean) => void
  base?: CompareBase
  /** For useCanvasView: side by side each picture has half of the canvas. */
  columns: 1 | 2
}

export function useCompare(can: boolean, { modes = MODES, base }: { modes?: CompareMode[]; base?: CompareBase } = {}): Compare {
  const chosen = useCompareStore((state) => state.mode)
  const comparing = can && !base?.on
  const mode = comparing && modes.includes(chosen) ? chosen : 'result'
  const [holding, setHolding] = useState(false)
  // Side by side the original is there already.
  const holds = comparing && mode !== 'side'
  useHoldKey(setHolding, holds)
  return { can, mode, modes, base, held: holding && holds, hold: setHolding, columns: mode === 'side' ? 2 : 1 }
}
