import { useEffect, useRef, useState } from 'react'

import { useStore } from '@/store'

/** The preview of a tool the server makes: asked for a moment after `asked` (plain data) stops
 * changing, the last one asked shown; an address of the picture, '' while there is none.
 * `asked` null: nothing to show. */
export function useLivePreview<T>(asked: T | null, make: (asked: T, signal: AbortSignal) => Promise<Blob>, rest = 150): { preview: string; working: boolean } {
  const key = asked === null ? '' : JSON.stringify(asked)
  const [preview, setPreview] = useState('')
  const [working, setWorking] = useState(false)
  const made = useRef('')
  const maker = useRef(make)
  maker.current = make
  const put = (url: string) => {
    if (made.current) URL.revokeObjectURL(made.current)
    made.current = url
    setPreview(url)
  }
  useEffect(() => {
    if (!key) {
      put('')
      setWorking(false)
      return
    }
    const control = new AbortController()
    const timer = window.setTimeout(async () => {
      setWorking(true)
      try {
        const blob = await maker.current(JSON.parse(key) as T, control.signal)
        if (!control.signal.aborted) put(URL.createObjectURL(blob))
      } catch (error) {
        if (!control.signal.aborted) {
          // What is shown must not pass for these settings.
          put('')
          useStore.setState({ error: error instanceof Error ? error.message : String(error) })
        }
      } finally {
        if (!control.signal.aborted) setWorking(false)
      }
    }, rest)
    return () => {
      window.clearTimeout(timer)
      control.abort()
    }
  }, [key, rest])
  useEffect(() => () => {
    if (made.current) URL.revokeObjectURL(made.current)
  }, [])
  return { preview, working }
}
