import { useEffect, useState } from 'react'

import type { CaptionField } from '@/lib/captions'

/* How the library is shown: kept for the next time in this browser. */

export type TileSize = 'S' | 'M' | 'L' | 'XL'
export const TILES: TileSize[] = ['S', 'M', 'L', 'XL']
export const TILE_WIDTH: Record<TileSize, number> = { S: 120, M: 180, L: 280, XL: 440 }

export interface LibraryLook {
  tiles: TileSize
  group: 'none' | 'day' | 'batch'
  /** null: chosen for each picture by what tells it apart. */
  caption: CaptionField[] | null
  sort: string
  /** The column of filters is open (in a wide window; a small one starts with it folded). */
  filters: boolean
}
const KEY = 'nyxdiffusion.libraryLook'
const FIRST: LibraryLook = { tiles: 'M', group: 'none', caption: null, sort: 'newest', filters: true }

function stored(): LibraryLook {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (kept && typeof kept === 'object') {
      const look = { ...FIRST, ...kept }
      return { ...look, tiles: TILES.includes(look.tiles) ? look.tiles : FIRST.tiles, caption: Array.isArray(look.caption) ? look.caption : null }
    }
  } catch {
    // A broken setting is forgotten.
  }
  return FIRST
}

export function useLibraryLook() {
  const [look, setLook] = useState(stored)
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(look))
    } catch {
      // Kept for this visit only.
    }
  }, [look])
  return [look, (next: Partial<LibraryLook>) => setLook((was) => ({ ...was, ...next }))] as const
}
