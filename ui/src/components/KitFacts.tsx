import { useState, type ReactNode } from 'react'
import { ChevronRight, ExternalLink } from 'lucide-react'

import { FOCUS } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { KIT_PICTURES } from '@/lib/kitPictures'
import { KIT_PROMPTS } from '@/lib/kits'
import { cn } from '@/lib/utils'
import type { Kit } from '@/types'

/* What is known of a generative model before it is fetched (`facts` in kits.json). What is not
 * known is not shown. */

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex flex-col">
      <dt className="text-2xs text-muted-foreground">{name}</dt>
      <dd className="text-foreground">{children}</dd>
    </div>
  )
}

export function KitFacts({ kit }: { kit: Kit }) {
  const [open, setOpen] = useState(false)
  const facts = kit.facts
  if (!facts) return null
  const picture = KIT_PICTURES[kit.id]
  const prompt = KIT_PROMPTS[kit.id]
  return (
    <div className="flex flex-col gap-2 text-xs leading-snug">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn('-ml-1 flex min-h-6 items-center gap-1 self-start rounded px-1 text-muted-foreground hover:text-foreground', FOCUS)}
      >
        <ChevronRight className={cn('size-3.5 transition-transform duration-instant', open && 'rotate-90')} aria-hidden />
        {t('About the model')}
      </button>
      {open && (
        <>
          {picture && <img src={picture} alt={t('Made by {0}', kit.name)} className="max-h-44 self-start rounded object-cover" />}
          <dl className="flex flex-col gap-1.5">
            <Fact name={t('Architecture')}>{facts.architecture}</Fact>
            {!!facts.sizes?.length && <Fact name={t('Working size')}>{facts.sizes.join(', ')}</Fact>}
            {!!kit.memory && <Fact name={t('Video memory')}>{t('about {0} GB', kit.memory)}</Fact>}
            {facts.loras && <Fact name={t('LoRAs that fit')}>{t('those made for {0}', facts.loras)}</Fact>}
            {prompt && <Fact name={t('How to write a prompt')}>{prompt}</Fact>}
            {facts.example && <Fact name={t('For example')}><span className="select-text break-words">{facts.example}</span></Fact>}
          </dl>
          <a href={facts.card} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 self-start text-muted-foreground underline underline-offset-2 hover:text-foreground">
            {t('Page of the model')} <ExternalLink className="size-3" aria-hidden />
          </a>
        </>
      )}
    </div>
  )
}
