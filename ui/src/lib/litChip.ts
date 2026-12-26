import { create } from 'zustand'

/** The chip pointed at or focused: its words are marked in both fields. */
export const useLit = create<{ key: string | null }>(() => ({ key: null }))
export const light = (key: string | null) => {
  if (useLit.getState().key !== key) useLit.setState({ key })
}
