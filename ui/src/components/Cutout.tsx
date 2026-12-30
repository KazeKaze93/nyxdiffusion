import { useState } from 'react'

import { api } from '@/api'
import { useStore } from '@/store'
import { t } from '@/lib/i18n'
import { keepSaved } from '@/lib/savedFrom'

/** Save the picture with its background taken away, as a PNG with alpha: by the host's
 *  background removal model (options.repaint.mask.cutout), only where there is one. */
export function Cutout({ id, row, onDone }: { id: string; row: string; onDone?: () => void }) {
  const model = useStore((state) => state.options?.repaint?.mask?.cutout ?? '')
  const [busy, setBusy] = useState(false)
  if (!model) return null
  const save = async () => {
    setBusy(true)
    try {
      const made = await api.cutout(id)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(made)
      link.download = `${id}-no-background.png`
      void keepSaved(made, id, link.download, 'cutout')
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 10000)
      onDone?.()
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <button type="button" disabled={busy} onClick={() => void save()} title={t('A PNG with the background transparent, by {0}', model)} className={row}>
      {busy ? t('Removing the background…') : t('Save without background')}
    </button>
  )
}
