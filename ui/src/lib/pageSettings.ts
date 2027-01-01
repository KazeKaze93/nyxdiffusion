/** The page's own settings (theme, scale, the start's look, the session, results taken off the
 * screen) are kept in the browser's base. In the desktop app that base lies in a profile of
 * Windows' that can be lost or come back older, and with it everything a person had set. So the
 * app keeps a second copy beside its library (app/server/src/page_settings.rs), with a number
 * that grows at each write: a page whose own number is lower takes that copy.
 *
 * Imported before anything that reads a setting (main.tsx). In a browser tab it does nothing:
 * each browser has settings of its own. */

const URL = '/nyxdiffusion/page-settings'
const PREFIX = 'nyxdiffusion.'
/** The number of the copy this browser last had. Not a setting itself. */
const REV = 'nyxdiffusion.rev'
/** A slider being pulled writes many times a second; the copy is sent after it. */
const WAIT_MS = 300

const own = () => {
  const values: Record<string, string> = {}
  for (let at = 0; at < localStorage.length; at += 1) {
    const key = localStorage.key(at)
    if (key?.startsWith(PREFIX) && key !== REV) values[key] = localStorage.getItem(key) ?? ''
  }
  return values
}

function begin() {
  // Before the first setting is read, so asked for and waited for: a file of the same computer.
  const asked = new XMLHttpRequest()
  asked.open('GET', URL, false)
  asked.send()
  if (asked.status !== 200) return
  const kept = JSON.parse(asked.responseText) as { rev: number; values: Record<string, string> }
  let rev = Number(localStorage.getItem(REV)) || 0
  const { setItem, removeItem } = Storage.prototype
  const put = (key: string, value: string) => setItem.call(localStorage, key, value)
  if (kept.rev > rev) {
    for (const key of Object.keys(own())) if (!(key in kept.values)) removeItem.call(localStorage, key)
    for (const [key, value] of Object.entries(kept.values)) put(key, value)
    rev = kept.rev
    put(REV, String(rev))
  }

  /** What the copy has now, as far as this page knows. */
  let there = kept.values
  /** What is on the way, or whose answer never came: the copy may have it or not, so it is sent with the next. */
  const unsure = new Map<string, number>()
  let turn = 0
  let timer = 0
  let sending = false
  const send = (last = false) => {
    window.clearTimeout(timer)
    timer = 0
    if (sending && !last) return later()
    const now = own()
    const changes: Record<string, string | null> = {}
    for (const [key, value] of Object.entries(now)) if (there[key] !== value) changes[key] = value
    for (const key of Object.keys(there)) if (!(key in now)) changes[key] = null
    for (const key of unsure.keys()) changes[key] = now[key] ?? null
    if (!Object.keys(changes).length) return
    sending = true
    const mine = ++turn
    for (const key of Object.keys(changes)) unsure.set(key, mine)
    const body = JSON.stringify({ rev, changes })
    // `keepalive` outlives the page, for up to 64 KB.
    fetch(URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: last && body.length < 60_000 })
      .then(async (answer) => {
        if (!answer.ok) return
        rev = ((await answer.json()) as { rev: number }).rev
        put(REV, String(rev))
        there = now
        for (const [key, asked] of unsure) if (asked <= mine) unsure.delete(key)
      })
      // The server is away: the next change, or the next start, sends it all.
      .catch(() => undefined)
      .finally(() => {
        sending = false
      })
  }
  function later() {
    if (!timer) timer = window.setTimeout(send, WAIT_MS)
  }
  const watched = (store: Storage, key: string) => store === localStorage && key.startsWith(PREFIX) && key !== REV
  Storage.prototype.setItem = function (key: string, value: string) {
    setItem.call(this, key, value)
    if (watched(this, String(key))) later()
  }
  Storage.prototype.removeItem = function (key: string) {
    removeItem.call(this, key)
    if (watched(this, String(key))) later()
  }
  window.addEventListener('pagehide', () => send(true))
  // What this browser has and the copy does not: the first start with it, or a stop half-way.
  send()
}

if ((window as unknown as { __TAURI__?: unknown }).__TAURI__) {
  try {
    begin()
  } catch {
    // No storage or no server: the page works with what the browser has.
  }
}
