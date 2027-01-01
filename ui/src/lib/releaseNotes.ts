/** What is new in a version: the text of its release, in the language of the page where the release
 * has it, else in English. Of this very version
 * the app has a copy built in, so that it can be read without a net.
 *
 * `###` headings, `- ` and `1. ` lists, bold, code and links are read here into plain parts; nothing of it is
 * ever taken as HTML. */
import { desktopInvoke } from '@/lib/desktop'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'

/** The notes in the language of the page, and which language that is. `others`: by the code of each. */
export function notesFor(notes = '', others: Record<string, string> = {}, language = document.documentElement.lang): { text: string; lang: string } {
  return others[language] ? { text: others[language], lang: language } : { text: notes, lang: 'en' }
}

export type Piece = { kind: 'text' | 'bold' | 'code'; text: string } | { kind: 'link'; text: string; url: string }
export type Block = { kind: 'heading' | 'text'; pieces: Piece[] } | { kind: 'list'; items: Piece[][]; from?: number }

function piecesOf(line: string): Piece[] {
  const found: Piece[] = []
  let from = 0
  for (const match of line.matchAll(/\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g)) {
    if (match.index > from) found.push({ kind: 'text', text: line.slice(from, match.index) })
    if (match[1]) found.push({ kind: 'bold', text: match[1] })
    else if (match[2]) found.push({ kind: 'code', text: match[2] })
    else found.push({ kind: 'link', text: match[3], url: match[4] })
    from = match.index + match[0].length
  }
  if (from < line.length) found.push({ kind: 'text', text: line.slice(from) })
  return found
}

export function blocksOf(text: string): Block[] {
  // Lines that go together first: a paragraph or a list item may be broken over several.
  const lines: { kind: 'heading' | 'item' | 'text'; text: string; number?: number }[] = []
  let open = false
  // Its first line names the version, which stands above it on the page.
  for (const line of text.trim().replace(/^#\s.*/, '').split(/\r?\n/)) {
    const said = line.trim()
    const heading = /^#{1,6}\s+(.+)$/.exec(said)
    const item = /^[-*]\s+(.+)$/.exec(said)
    // A paragraph broken before a number (`in\n2026. It…`) goes on: only a list's first number begins one.
    const counted = /^(\d{1,3})[.)]\s+(.+)$/.exec(said)
    const last = lines[lines.length - 1]
    const numbered = counted && (!open || last?.number !== undefined || counted[1] === '1') ? counted : null
    if (heading) lines.push({ kind: 'heading', text: heading[1] })
    else if (item) lines.push({ kind: 'item', text: item[1] })
    else if (numbered) lines.push({ kind: 'item', text: numbered[2], number: Number(numbered[1]) })
    else if (said && open) lines[lines.length - 1].text += ` ${said}`
    else if (said) lines.push({ kind: 'text', text: said })
    open = !!said && !heading
  }
  const blocks: Block[] = []
  for (const line of lines) {
    const last = blocks[blocks.length - 1]
    if (line.kind !== 'item') blocks.push({ kind: line.kind, pieces: piecesOf(line.text) })
    else if (last?.kind === 'list' && (last.from === undefined) === (line.number === undefined)) last.items.push(piecesOf(line.text))
    else blocks.push({ kind: 'list', items: [piecesOf(line.text)], from: line.number })
  }
  return blocks
}

const KEY = 'nyxdiffusion.version'

/** Whether `now` is a later version than `was`. */
export function isLater(now: string, was: string) {
  const numbers = (version: string) => version.split(/[-+]/, 1)[0].split('.').map(Number)
  const [a, b] = [numbers(now), numbers(was)]
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0)
  return now !== was
}

/** Once after an update a notice leads to what is new. Not at the first start of all; said, and
 * counted as said, only while the window is looked at. */
export function sayWhatIsNew() {
  const invoke = desktopInvoke()
  if (!invoke) return () => undefined
  let over = false
  let stop = () => {}
  void invoke('update_state').then((answer) => {
    const now = (answer as { current?: unknown } | undefined)?.current
    if (over || typeof now !== 'string' || !now) return
    let was: string | null
    try {
      was = window.localStorage.getItem(KEY)
    } catch {
      return
    }
    const seen = () => {
      try {
        window.localStorage.setItem(KEY, now)
      } catch {
        // A browser that keeps nothing.
      }
    }
    if (!was || !isLater(now, was)) return seen()
    const say = () => {
      if (!document.hasFocus() || useStore.getState().options === null) return
      stop()
      seen()
      const notice = t('NyxDiffusion is updated to {0}.', now)
      useStore.setState({ notice, noticeUndo: { notice, label: t('What is new'), aside: true, run: () => useStore.getState().showSettings('updates', '[data-setting="news"]') } })
    }
    const leave = useStore.subscribe((state, before) => state.options !== before.options && say())
    window.addEventListener('focus', say)
    stop = () => {
      leave()
      window.removeEventListener('focus', say)
    }
    say()
  }, () => undefined)
  return () => {
    over = true
    stop()
  }
}
