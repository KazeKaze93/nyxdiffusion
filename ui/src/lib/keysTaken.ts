/** Whether a key is somebody else's already: an open list, menu or dialog has the keys to itself. */
export function keysTaken(event: KeyboardEvent) {
  return event.defaultPrevented || (event.target instanceof Element && !!event.target.closest('[role="listbox"], [role="dialog"], [role="menu"]'))
}
