import { create } from 'zustand'

/* A download that wants a key, or the terms of a model accepted: asked for where the download was asked
 * for, and gone on with by itself. Every way of asking for one goes through `keyed` (api.ts). */

/** What a site wants before it gives a file (downloads.rs, `needs`). */
export interface Needs {
  site: 'civitai' | 'huggingface'
  /** No key is set, the one that is set is not accepted, or the account has no access to this model. */
  why: 'key' | 'refused' | 'access'
  /** The page of the model, '' where it is not needed. */
  page: string
  /** What is being downloaded. */
  name: string
}

interface KeyAsk {
  needs: Needs | null
  said: string
  /** The download is asked for again with what was given. */
  busy: boolean
  answer: (given: boolean) => void
  /** How many times a key was kept or taken away: each place that shows one reads it anew. */
  changes: number
}

export const useKeyAsk = create<KeyAsk>(() => ({ needs: null, said: '', busy: false, answer: () => undefined, changes: 0 }))

export const keyChanged = () => useKeyAsk.setState(({ changes }) => ({ changes: changes + 1 }))

const needsOf = (error: unknown) => (error as { body?: { needs?: Needs } } | null)?.body?.needs

/** One window at a time: a second download that wants a key waits for the first to be answered. */
let turn: Promise<unknown> = Promise.resolve()

async function asked<T>(run: () => Promise<T>, first: unknown): Promise<T> {
  let error = first
  try {
    for (;;) {
      const needs = needsOf(error)
      if (!needs) throw error
      const given = await new Promise<boolean>((answer) => useKeyAsk.setState({ needs, said: (error as Error).message, busy: false, answer }))
      if (!given) throw error
      useKeyAsk.setState({ busy: true })
      try {
        return await run()
      } catch (again) {
        error = again
      }
    }
  } finally {
    useKeyAsk.setState({ needs: null, said: '', busy: false, answer: () => undefined })
  }
}

/** Asks for a download; where the site wants a key for it, the user is asked for that and the download
 * asked for again. Closing the window leaves the refusal to the caller, as any other. */
export async function keyed<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (!needsOf(error)) throw error
    const mine = turn.then(() => asked(run, error))
    turn = mine.catch(() => undefined)
    return mine
  }
}
