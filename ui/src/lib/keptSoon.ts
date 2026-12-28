/** `keep` a moment after the last change, and at once when the page is left or loaded anew: a
 * choice made just before that is kept too. What goes to the server from here has to outlive the
 * page (`keptPost`). */
export function keptSoon(keep: () => void, wait: number) {
  let timer = 0
  const now = () => {
    if (!timer) return
    window.clearTimeout(timer)
    timer = 0
    keep()
  }
  window.addEventListener('pagehide', now)
  return {
    soon: () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(now, wait)
    },
    now,
  }
}

/** For a choice kept by the server: it arrives though the page is loaded anew or closed right
 * after. The browser takes only small ones so (64 KB in all). */
export const keptPost = (body: string): RequestInit => ({ keepalive: body.length < 16_000 })
