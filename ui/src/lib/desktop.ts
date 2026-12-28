export type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>

/** The shell's commands, when the page is in the desktop app's window. */
export function desktopInvoke(): Invoke | undefined {
  return (window as unknown as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__?.core?.invoke
}
