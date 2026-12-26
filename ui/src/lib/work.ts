import { useMemo, useState } from 'react'
import { create } from 'zustand'

/* What is being made in a tool of Fix: kept while another picture, tool or station is open. A tool is
 * on the page only while it is the one in use, so its work lives here; not over a reload. */

const useKept = create<Record<string, { value: unknown }>>(() => ({}))
/** The oldest go: the work on some dozens of pictures stays. */
const MOST = 400

/** `useState` for the work of a tool: `name` says what it is, `of` what it belongs to (a version of a
 * picture; '' for the tool itself). Another picture has work of its own, and an answer that comes
 * late goes to the picture it was asked for, on the page or not. */
export function useWork<T>(name: string, of: string | null, start: T | (() => T)): [T, (next: T | ((was: T) => T)) => void] {
  const key = `${name}|${of ?? ''}`
  const begin = () => ({ key, value: typeof start === 'function' ? (start as () => T)() : start })
  const [held, setHeld] = useState(begin)
  let first = held
  if (held.key !== key) {
    first = begin()
    setHeld(first)
  }
  const kept = useKept((state) => state[key]) as { value: T } | undefined
  const usual = first.value
  const set = useMemo(() => (next: T | ((was: T) => T)) => {
    const now = useKept.getState()
    const was = now[key] ? (now[key].value as T) : usual
    const value = typeof next === 'function' ? (next as (was: T) => T)(was) : next
    if (now[key] ? Object.is(was, value) : Object.is(usual, value)) return
    const { [key]: _, ...rest } = now
    const others = Object.entries(rest)
    useKept.setState({ ...(others.length >= MOST ? Object.fromEntries(others.slice(1 - MOST)) : rest), [key]: { value } }, true)
  }, [key, usual])
  return [kept ? kept.value : usual, set]
}
