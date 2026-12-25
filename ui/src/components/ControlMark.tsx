import { Shapes } from 'lucide-react'

import { api } from '@/api'
import { kindName } from '@/lib/controls'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import type { Picture } from '@/types'

/** The ControlNets a picture was made with, by their kinds: `Pose, Depth`; '' for none. */
export const controlWords = (picture: Picture) => (picture.params.controls ?? []).map((guide) => kindName(guide.type)).join(', ')

/** On a tile: the picture was made with ControlNet, and with which. */
export function ControlChip({ picture, className }: { picture: Picture; className?: string }) {
  const words = controlWords(picture)
  if (!words) return null
  return (
    <span data-control className={cn('flex h-[22px] min-w-0 items-center gap-[5px] rounded-[11px] bg-[hsl(var(--canvas)/0.82)] px-2 text-xs text-foreground', className)}>
      <Shapes className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{t('ControlNet: {0}', words)}</span>
    </span>
  )
}

/** In `How it was made`: each ControlNet with its picture, model and weight. */
export function ControlsMade({ picture }: { picture: Picture }) {
  const guides = picture.params.controls ?? []
  if (!guides.length) return null
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{t('ControlNet')}</span>
      {guides.map((guide, index) => (
        <div key={index} className="flex items-center gap-2">
          {/* The picture may have been deleted since: then the words alone. */}
          <img src={api.referenceUrl(guide.ref, 'thumb')} alt="" onError={(event) => (event.currentTarget.hidden = true)} className="h-12 w-10 shrink-0 rounded object-cover" />
          <span className="flex min-w-0 flex-col">
            <span>{kindName(guide.type)}</span>
            <span className="break-words text-xs tabular-nums text-muted-foreground">
              {guide.model} · {t('weight {0}', guide.weight.toFixed(2))}
            </span>
          </span>
        </div>
      ))}
    </div>
  )
}
