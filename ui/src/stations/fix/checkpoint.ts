import { create } from 'zustand'

import { repairModel } from '@/components/RepairCheckpoint'
import { useStore as usePage } from '@/store'
import type { Options, Picture } from '@/types'

/** The checkpoint Anatomy draws with: the picture's own, or the one chosen for repairs, kept across reloads. */
const KEY = 'nyxdiffusion.anatomy.checkpoint'

function stored() {
  try {
    return window.localStorage.getItem(KEY) ?? ''
  } catch {
    return ''
  }
}
/** The LoRAs of the picture go on in what is drawn anew, as in Inpaint, until switched off. */
const LORAS = 'nyxdiffusion.anatomy.loras'

function storedLoras() {
  try {
    return window.localStorage.getItem(LORAS) !== 'off'
  } catch {
    return true
  }
}
const useChoice = create<{ model: string; loras: boolean }>(() => ({ model: stored(), loras: storedLoras() }))

export const useAnatomyLoras = () => useChoice((state) => state.loras)
export const anatomyLoras = () => useChoice.getState().loras

export function setAnatomyLoras(loras: boolean) {
  useChoice.setState({ loras })
  try {
    window.localStorage.setItem(LORAS, loras ? 'on' : 'off')
  } catch {
    // As below.
  }
}

export function setAnatomyCheckpoint(model: string) {
  useChoice.setState({ model })
  try {
    window.localStorage.setItem(KEY, model)
  } catch {
    // Without storage the choice lasts until the page is loaded anew.
  }
}

/** The one chosen, where it is here; '' for the picture's own. */
export function useAnatomyCheckpoint(picture: Picture | undefined) {
  const model = useChoice((state) => state.model)
  return usePage((state) => repairModel(state.options, model, String(picture?.params.model ?? '')))
}

/** The steps, CFG and sampler of a pass: the picture's, or what the checkpoint taken instead is made for. */
export function sampledAs(options: Options | null, chosen: string, picture: Picture) {
  const from = chosen ? { ...options?.defaults, ...options?.modelDefaults?.[chosen], ...options?.checkpointDefaults?.[chosen] } : picture.params
  return {
    ...(typeof from.steps === 'number' && from.steps > 0 ? { steps: from.steps } : {}),
    ...(typeof from.cfg === 'number' && from.cfg > 0 ? { cfg: from.cfg } : {}),
    ...(from.sampler ? { sampler: from.sampler } : {}),
  }
}
