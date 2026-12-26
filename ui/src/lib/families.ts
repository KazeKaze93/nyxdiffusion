import { useEffect, useMemo } from 'react'

import { basesByFile, familiesOf } from '@/lib/loras'
import { useStore } from '@/store'

/** The families of the checkpoints some pictures were made with, as a filter's options. A
 * checkpoint that is not on the disk any more has none to tell. */
export function useFamilies(models: { name: string; count: number }[] | undefined) {
  const options = useStore((state) => state.options)
  const checkpoints = useStore((state) => state.models.checkpoints)
  useEffect(() => {
    void useStore.getState().readModels('checkpoints').catch(() => undefined)
  }, [])
  return useMemo(() => familiesOf(models ?? [], basesByFile(options, checkpoints ?? [])), [models, options, checkpoints])
}
