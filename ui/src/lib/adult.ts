import { useState } from 'react'
import { create } from 'zustand'

import { api } from '@/api'
import { storedFilters } from '@/lib/civitai'

/** Whether `Adult models` of the Catalog is on before it was ever pressed. It begins switched off;
 * who had the program while it began switched on keeps what they see. Which of the two it is, is
 * asked of the server once (begun.json, app/server/src/page_settings.rs) and kept, so that another
 * library opened later changes nothing. */
const KEY = 'nyxdiffusion.adultAtFirst'

const kept = () => {
  try {
    return window.localStorage.getItem(KEY)
  } catch {
    return null
  }
}

/** Off until it is known. */
export const useAdultAtFirst = create<boolean>(() => kept() === 'on')

/** Whether models and previews for adults are shown, for the other tabs of the Catalog. */
export function useAdult(): boolean {
  const atFirst = useAdultAtFirst()
  const [kept] = useState(() => storedFilters()?.adult)
  return kept ?? atFirst
}

export async function learnAdultAtFirst() {
  if (kept() !== null) return
  const { begun } = await api.pageSettings()
  const on = begun === ''
  useAdultAtFirst.setState(on, true)
  try {
    window.localStorage.setItem(KEY, on ? 'on' : 'off')
  } catch {
    // Without storage it is asked for again at the next start.
  }
}
