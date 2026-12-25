import { expect, test } from '@playwright/test'

import { landing, reordered, sideTaken } from '../src/lib/order'

// The one base of every list ordered by dragging (lib/ordering.tsx). The lists themselves: 85 (styles), 73
// (settings), 69 (pages of a comic), 68 (objects of a page), 29 (clips of a film).
test('[ORDER-001] the dragged one stands where the line was', () => {
  const list = ['a', 'b', 'c', 'd']
  const drop = (from: number, over: number, side: 'before' | 'after') => reordered(list, from, landing(from, over, side)).join('')
  expect(drop(0, 2, 'before')).toBe('bacd')
  expect(drop(0, 2, 'after')).toBe('bcad')
  expect(drop(3, 1, 'before')).toBe('adbc')
  expect(drop(3, 1, 'after')).toBe('abdc')
  expect(drop(3, 0, 'before')).toBe('dabc')
  expect(drop(0, 3, 'after')).toBe('bcda')
  // A neighbour is stepped over wherever it is touched; farther ones by the side.
  expect([sideTaken(1, 2, 'before'), sideTaken(1, 0, 'after'), sideTaken(1, 3, 'before'), sideTaken(3, 0, 'after')]).toEqual(['after', 'before', 'before', 'after'])
  // On itself, and on the near side of a neighbour, it stays: the very same list.
  for (const [from, over, side] of [[1, 1, 'before'], [1, 1, 'after'], [1, 0, 'after'], [1, 2, 'before']] as const) expect(reordered(list, from, landing(from, over, side))).toBe(list)
  for (const [from, to] of [[-1, 0], [0, -1], [4, 0], [0, 4]]) expect(reordered(list, from, to)).toBe(list)
  expect(list.join('')).toBe('abcd')
})
