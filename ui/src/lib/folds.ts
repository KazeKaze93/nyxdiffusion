import { useCallback, useEffect, useState } from 'react'

const KEY = 'nyxdiffusion.folded'
type Kept = Record<string, string[]>

function kept(): Kept {
  try {
    const value = JSON.parse(window.localStorage.getItem(KEY) ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

/** The groups of a list that are folded, kept by the place they are in. While something is looked
 * for (`looking` says what), every group is open, so that nothing found is hidden: what is folded
 * meanwhile is folded for that search only, and the list is as it was when the search is cleared. */
export function useFolds(place: string, looking: string) {
  const [all, setAll] = useState(kept)
  const [meanwhile, setMeanwhile] = useState<string[]>([])
  useEffect(() => setMeanwhile([]), [looking, place])
  const list = looking ? meanwhile : Array.isArray(all[place]) ? all[place] : NONE
  const put = useCallback(
    (next: string[]) => {
      if (looking) return setMeanwhile(next)
      const whole = { ...kept(), [place]: next }
      setAll(whole)
      try {
        window.localStorage.setItem(KEY, JSON.stringify(whole))
      } catch {
        // Without storage it lasts until the page closes.
      }
    },
    [looking, place],
  )
  return {
    folded: list,
    toggle: (group: string) => put(list.includes(group) ? list.filter((one) => one !== group) : [...list, group]),
    /** Fold these, or open them when all of them are folded. */
    toggleAll: (groups: string[]) => put(groups.every((one) => list.includes(one)) ? list.filter((one) => !groups.includes(one)) : [...new Set([...list, ...groups])]),
  }
}
const NONE: string[] = []
