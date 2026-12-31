/** The editor's side of its talk with its host. In sd-anatomy-fix the host is the page of
 * A1111 or ComfyUI around an iframe; here the host is NyxDiffusion itself, in the same page, so
 * a message is a plain call. The messages are the same, so the editor's store is unchanged. */

/** What a ComfyUI node keeps in its layout widget. Not used inside NyxDiffusion. */
export interface NodeState {
  marks?: unknown
  look?: unknown
  levels?: unknown
  gaze?: unknown
  guide?: unknown
  job?: unknown
}

/** What NyxDiffusion tells the editor: the picture to open. */
export type HostMessage = {
  type: 'AF_INIT'
  theme: 'dark' | 'light'
  image?: { url: string; name: string }
  tab?: string
  node?: { id: string; state: NodeState }
}

/** What the editor tells NyxDiffusion. */
export type FrameMessage =
  | { type: 'AF_READY' }
  | { type: 'AF_CLOSE' }
  | { type: 'AF_TO_GALLERY'; session: string; checkpoint?: string }
  | { type: 'AF_STATE'; state: NodeState }

/** The editor is always inside NyxDiffusion: it offers no file chooser of its own. */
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
