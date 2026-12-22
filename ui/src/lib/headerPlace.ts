import { useEffect } from 'react'
import { create } from 'zustand'

/** Where one is inside the station on the page, for the line beside its name in the header: the
 * pack and category in Generate, the section in Settings. '' where the name says enough. */
export const useHeaderPlace = create<{ place: string }>(() => ({ place: '' }))

export function useSayPlace(place: string) {
  useEffect(() => {
    useHeaderPlace.setState({ place })
    return () => useHeaderPlace.setState({ place: '' })
  }, [place])
}
