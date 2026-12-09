/** The editor's side of its talk with its host. In sd-comic-lettering the host is the page of
 * A1111 or ComfyUI around an iframe; here the host is NyxDiffusion itself, in the same page, so a
 * message is a plain call. The messages are the same, so the editor's store is unchanged. */
import type { Pin, Region, Settings } from './types'

/** What a ComfyUI node keeps. Not used inside NyxDiffusion. */
export interface NodeState {
  texts: { text: string; caption: string; sfx: string }
  settings: Settings
  layout: { pins: Record<string, Pin>; regions: Region[] }
}

/** What the editor tells NyxDiffusion. */
export type FrameMessage =
  | { type: 'SDCL_READY' }
  | { type: 'SDCL_CLOSE' }
  | { type: 'SDCL_TO_GALLERY'; session: string }
  | { type: 'SDCL_STATE'; state: NodeState }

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
