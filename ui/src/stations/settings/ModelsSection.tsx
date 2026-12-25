import { useEffect } from 'react'

import { KitInstall } from '@/components/KitInstall'
import { t } from '@/lib/i18n'
import { STARTERS } from '@/lib/kits'
import { useStore } from '@/store'

// The one for Fix is among the tools' own.
const forPictures = (id: string) => id !== 'edit' && STARTERS.some((one) => one === id)

/** Settings, Optional models: every set a tool can use, what is here and what is not; under them
 * the models to make pictures with that a first start offers. */
export function ModelsSection() {
  const kits = useStore((state) => state.kits)
  const failed = useStore((state) => state.kitsError)
  const pictures = kits?.filter((kit) => forPictures(kit.id)) ?? []
  useEffect(() => void useStore.getState().readKits(), [])
  return (
    <div className="flex flex-col gap-1">
      <h2 className="text-base font-semibold">{t('Optional models')}</h2>
      <p className="pb-2 text-sm text-muted-foreground">{t('Some tools need a model of their own. Install the ones you want; the tool works at once, without a restart.')}</p>
      {!kits && failed && <p role="alert" className="text-sm text-destructive">{failed}</p>}
      <div className="flex flex-col divide-y">
        {kits?.filter((kit) => !forPictures(kit.id)).map((kit) => <KitInstall key={kit.id} id={kit.id} row className="py-3" />)}
      </div>
      {pictures.length > 0 && (
        <>
          <h2 className="pt-6 text-base font-semibold">{t('Models to make pictures with')}</h2>
          <p className="pb-2 text-sm text-muted-foreground">{t('A few to start with. More are in Catalog.')}</p>
          <div className="flex flex-col divide-y">
            {pictures.map((kit) => <KitInstall key={kit.id} id={kit.id} row className="py-3" />)}
          </div>
        </>
      )}
    </div>
  )
}
