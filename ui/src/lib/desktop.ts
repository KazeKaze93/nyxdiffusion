export type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>

/** The shell's commands, when the page is in the desktop app's window. */
export function desktopInvoke(): Invoke | undefined {
  return (window as unknown as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__?.core?.invoke
}

/** Opens the window with a report filled in, to be sent to GitHub by the user; undefined outside the desktop app. */
export function reportProblem(): (() => Promise<unknown>) | undefined {
  const invoke = desktopInvoke()
  return invoke && (() => invoke('open_log_window', { report: true }))
}
