import type { Options, SheetRequest } from '@/types'

/* Batch count and batch size, as the A1111 family has them: the pictures made are the one times the
 * other. The request itself says how many there are in all (`count`) and how many of them go in
 * one pass (`batch`), which is what recipes, files and the engine know. */

type Asked = Pick<SheetRequest, 'count' | 'batch'>

/** Pictures in one pass: 1 where the engine makes them one at a time. */
export const sizeOf = (request: Asked, options: Pick<Options, 'batch'> | null) => (options?.batch?.can ? Math.max(1, request.batch ?? 1) : 1)

/** Passes. A sheet from elsewhere may have a last pass that is not full: it counts as one. */
export const countOf = (request: Asked, options: Pick<Options, 'batch'> | null) => Math.max(1, Math.ceil(request.count / sizeOf(request, options)))

/** The request for so many passes of such a size, never more pictures in all than the engine takes. */
export function batches(count: number, size: number, most: number): Asked {
  const at = Math.max(1, size)
  return { count: Math.max(1, Math.min(Math.max(1, count), Math.floor(most / at)) * at), batch: at }
}
