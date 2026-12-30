import { useEffect, useRef, useState } from 'react'

const MOST = 60

/** The steps of a tool that is off the page, by its name and what they belong to. */
const HELD = new Map<string, { key: string; past: string[]; future: string[] }>()
const MOST_HELD = 40
const hold = (id: string, steps: { key: string; past: string[]; future: string[] }) => {
  HELD.delete(id)
  HELD.set(id, steps)
  if (HELD.size > MOST_HELD) HELD.delete(HELD.keys().next().value!)
}

export interface History {
  undo: () => void
  redo: () => void
  canUndo: boolean
  canRedo: boolean
  /** Nothing to go back to any more: another picture, or the changes were kept. */
  forget: () => void
}

/** Steps back and forward over a value a tool holds (its strokes, its settings), for the buttons
 * of the top bar. Watches the value: changes that follow each other within `rest` ms, or while
 * the pointer is down (a slider dragged, a stroke drawn), are one step.
 *
 * `of` says what the value belongs to (the picture's id): with another one the steps start anew.
 * `value` must be plain data; `set` puts one back. Ctrl+Z and Ctrl+Y (or Ctrl+Shift+Z) work while
 * the tool is on the page, unless the user is typing. `tool`: a name under which the steps wait while
 * the tool is off the page; they go on where the value is still as it was left. */
export function useHistory<T>(value: T, set: (value: T) => void, { of = '', rest = 350, keys = true, tool = '' }: { of?: string | null; rest?: number; keys?: boolean; tool?: string } = {}): History {
  const key = JSON.stringify(value)
  const [past, setPast] = useState<string[]>([])
  const [future, setFuture] = useState<string[]>([])
  const settled = useRef(key) // the value the next step goes back to
  const latest = useRef({ key, set })
  latest.current = { key, set }
  const down = useRef(false)
  const timer = useRef(0)
  const later = useRef(0) // the wait before a new picture's start is taken down
  const forgetRef = useRef<() => void>(() => {})

  /** The changes made since the last step become one. */
  const settle = () => {
    window.clearTimeout(timer.current)
    const now = latest.current.key
    if (now === settled.current) return false
    const before = settled.current
    settled.current = now
    setPast((list) => [...list, before].slice(-MOST))
    setFuture([])
    return true
  }
  const settleRef = useRef(settle)
  settleRef.current = settle

  useEffect(() => {
    if (key === settled.current) return
    window.clearTimeout(timer.current)
    if (!down.current) timer.current = window.setTimeout(() => settleRef.current(), rest)
  }, [key, rest])
  useEffect(() => {
    // A press begins a new step: two quick strokes are two, however short the time between them.
    const press = () => {
      // The user is at it before the new picture's start was taken down (a busy page): it is taken now.
      if (later.current) {
        window.clearTimeout(later.current)
        later.current = 0
        forgetRef.current()
      } else settleRef.current()
      down.current = true
    }
    const lift = () => {
      down.current = false
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => settleRef.current(), rest)
    }
    // The keyboard may be as quick: a value typed right after the picture opened is a step too.
    const typed = () => {
      if (!later.current) return
      window.clearTimeout(later.current)
      later.current = 0
      forgetRef.current()
    }
    window.addEventListener('keydown', typed, true)
    // Pasted from a menu: no key goes down. Before the change: a render between the change and
    // its handler would put the field's old value back.
    window.addEventListener('beforeinput', typed, true)
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('pointerup', lift, true)
    window.addEventListener('pointercancel', lift, true)
    return () => {
      window.clearTimeout(timer.current)
      window.removeEventListener('keydown', typed, true)
      window.removeEventListener('beforeinput', typed, true)
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('pointerup', lift, true)
      window.removeEventListener('pointercancel', lift, true)
    }
  }, [rest])

  const put = (next: string) => {
    settled.current = next
    latest.current.set(JSON.parse(next) as T)
  }
  const undo = () => {
    window.clearTimeout(timer.current)
    const now = latest.current.key
    // A change not settled yet is the step to take back.
    if (now !== settled.current) {
      setFuture((list) => [...list, now])
      put(settled.current)
      return
    }
    if (!past.length) return
    setPast(past.slice(0, -1))
    setFuture((list) => [...list, now])
    put(past[past.length - 1])
  }
  const redo = () => {
    if (!future.length || latest.current.key !== settled.current) return
    setPast((list) => [...list, latest.current.key])
    setFuture(future.slice(0, -1))
    put(future[future.length - 1])
  }
  const forget = () => {
    window.clearTimeout(timer.current)
    settled.current = latest.current.key
    setPast([])
    setFuture([])
  }

  // The tool clears itself for another picture in its own effects: that is no step.
  const id = tool && of ? `${tool}|${of}` : ''
  forgetRef.current = () => {
    const was = HELD.get(id)
    if (!was || was.key !== latest.current.key) return forget()
    settled.current = was.key
    setPast(was.past)
    setFuture(was.future)
  }
  useEffect(() => {
    later.current = window.setTimeout(() => {
      later.current = 0
      forgetRef.current()
    }, 60)
    return () => window.clearTimeout(later.current)
  }, [of])
  const now = useRef({ id, past, future })
  useEffect(() => {
    if (later.current) return // these are still the steps of the picture before
    now.current = { id, past, future }
    if (id) hold(id, { key: settled.current, past, future })
  })
  useEffect(() => () => {
    // Left before the last change became a step.
    const { id, past } = now.current
    if (id && !later.current && latest.current.key !== settled.current) hold(id, { key: latest.current.key, past: [...past, settled.current].slice(-MOST), future: [] })
  }, [])

  const steps = useRef({ undo, redo })
  steps.current = { undo, redo }
  useEffect(() => {
    if (!keys) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (!(event.ctrlKey || event.metaKey) || (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)))) return
      if (event.code !== 'KeyZ' && event.code !== 'KeyY') return
      event.preventDefault()
      if (event.code === 'KeyY' || event.shiftKey) steps.current.redo()
      else steps.current.undo()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [keys])

  return { undo, redo, canUndo: past.length > 0 || key !== settled.current, canRedo: future.length > 0 && key === settled.current, forget }
}
