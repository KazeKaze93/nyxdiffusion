/** The editor's side of its talk with its host. In sd-text-fix the host is the page of A1111
 * or ComfyUI around an iframe; here the host is NyxDiffusion itself, in the same page, so a
 * message is a plain call. The messages are the same, so the editor's store is unchanged. */
import type { Look, Recipe } from './types'

/** What a ComfyUI node keeps. Not used inside NyxDiffusion. */
export interface NodeState {
  items: { recipe: Recipe; text: string; erase?: boolean }[]
  look: Partial<Look>
}

/** What the editor tells NyxDiffusion. */
export type FrameMessage =
  | { type: 'TF_READY' }
  | { type: 'TF_CLOSE' }
  | { type: 'TF_TO_GALLERY'; session: string }
  | { type: 'TF_SEND'; session: string; target: 'img2img' | 'inpaint' }
  | { type: 'TF_STATE'; state: NodeState }

/** The editor is always inside NyxDiffusion. */
export const inFrame = true

let listener: ((message: FrameMessage) => void) | null = null

export function tellHost(message: FrameMessage) {
  listener?.(message)
}

/** NyxDiffusion listens to the editor; returns how to stop. */
export function onEditorMessage(handler: (message: FrameMessage) => void) {
  listener = handler
  return () => {
    if (listener === handler) listener = null
  }
}
