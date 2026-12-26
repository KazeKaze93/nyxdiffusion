import { useEffect, useRef, useState } from 'react'
import { Copy, CopyPlus } from 'lucide-react'

import { active } from '@/components/Shell'
import { ICON_GHOST } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { copyText, parametersOf } from '@/lib/parameters'
import { cn } from '@/lib/utils'
import { useShownSheets } from '@/components/Sheet'
import { useStore } from '@/store'
import type { Composed, Picture } from '@/types'

import { Fold } from './PanelBlock'
import { Badge } from './Regions'

/** The words as they will be, with each random style said as one: what it draws is not known yet. */
function Marked({ text, named }: { text: string; named: (category: string) => string }) {
  return (
    <>
      {text.split(/(\{sgd?:[^}]+\})/gi).map((part, index) => {
        const token = index % 2 ? /^\{sgd?:([^}:]+)/i.exec(part) : null
        return token ? (
          <mark key={index} title={part} className="rounded-[4px] border border-dashed border-input bg-transparent px-[5px] py-px text-foreground">
            {t('random style: {0}', named(token[1].trim()))}
          </mark>
        ) : (
          part
        )
      })}
    </>
  )
}

/** An icon alone; what it copies is its tooltip. `all`: both prompts and the settings. */
function CopyButton({ label, title = label, all, onClick }: { label: string; title?: string; all?: boolean; onClick: () => void }) {
  const Icon = all ? CopyPlus : Copy
  return (
    <button type="button" aria-label={label} title={title} onClick={onClick} className={ICON_GHOST}>
      <Icon aria-hidden />
    </button>
  )
}

const WORDS = 'scroll-thin max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-secondary px-2 py-1.5 text-xs leading-snug'

/** What the model is given in the end, the prompt and the negative one: of the picture last made
 * or last pointed at with the keyboard or a click, with the styles its random ones drew; or, once
 * the request is changed, of the next generation. */
export function FinalPrompt({ composed, requestKey, named }: { composed: Composed | null; requestKey: string; named: (category: string) => string }) {
  const sheets = useShownSheets()
  const at = useStore((state) => state.pointedPicture)
  const request = useStore((state) => state.request)
  const model = useStore((state) => state.options?.model ?? '')
  const making = useStore((state) => active(state.jobs).length > 0)
  const newest = sheets[0]?.pictures[sheets[0].pictures.length - 1]
  const pointed = at ? sheets.flatMap((sheet) => sheet.pictures).find((picture) => picture.id === at) : undefined
  const picture: Picture | undefined = pointed ?? newest
  const [of, setOf] = useState<'next' | 'picture'>(() => (request?.prompt.trim() || request?.cards.length ? 'next' : 'picture'))
  // A picture made, or another one pointed at: it is what one looks at. The request changed: the next one.
  const seen = useRef({ picture: picture?.id, requestKey })
  useEffect(() => {
    const was = seen.current
    seen.current = { picture: picture?.id, requestKey }
    if (picture && was.picture !== picture.id) setOf('picture')
    else if (was.requestKey !== requestKey) setOf('next')
  }, [picture, requestKey])
  const shown = of === 'picture' && picture ? picture : null
  const prompt = shown ? String(shown.params.prompt ?? '') : (composed?.prompt ?? '')
  const negative = shown ? String(shown.params.negative ?? '') : (composed?.negative ?? '')
  const regions = (shown ? shown.params.regions : request?.regions)?.prompts.filter((words) => words.trim()) ?? []
  const everything = () => {
    if (shown) return parametersOf(shown)
    if (!request) return ''
    const { seed, ...rest } = request
    return parametersOf({ params: { ...rest, prompt, negative, model: request.model || model, ...(seed >= 0 ? { seed } : {}) }, width: request.width, height: request.height })
  }
  const copyAll = prompt && (
    <CopyButton
      all
      label={t('Copy all')}
      title={t('Copy both prompts and the settings, as A1111, Forge and reForge read them')}
      onClick={() => void copyText(everything(), t('All parameters copied. They can be pasted into A1111, Forge or reForge.'))}
    />
  )
  return (
    <Fold keep="nyxdiffusion.panel.prompt" label={t('Full prompt')} summary={prompt ? (shown && !pointed ? t('Last picture: {0}', prompt) : prompt) : undefined}>
      {picture && (
        <div role="radiogroup" aria-label={t('Whose prompt is shown')} className="flex min-w-0 items-center gap-1">
          {(['picture', 'next'] as const).map((one) => (
            <button
              key={one}
              type="button"
              role="radio"
              aria-checked={(shown ? 'picture' : 'next') === one}
              onClick={() => setOf(one)}
              className={cn(
                'h-6 min-w-0 truncate rounded-md px-2 text-xs tabular-nums outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                (shown ? 'picture' : 'next') === one ? 'bg-secondary font-medium text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              {one === 'next' ? t('Next generation') : pointed ? t('Picture · seed {0}', String(picture.params.seed ?? '')) : t('Last picture')}
            </button>
          ))}
          <span className="ml-auto">{copyAll}</span>
        </div>
      )}
      <div className="flex items-center justify-between">
        <h4 className="text-xs font-medium">{t('Positive')}</h4>
        <span className="flex">
          {prompt && <CopyButton label={t('Copy prompt')} onClick={() => void copyText(prompt, t('Prompt copied.'))} />}
          {!picture && copyAll}
        </span>
      </div>
      <p data-final="prompt" className={WORDS}>
        {prompt ? <Marked text={prompt} named={named} /> : <span className="text-muted-foreground">{t('Nothing yet.')}</span>}
      </p>
      {regions.length > 0 && (
        <ul aria-label={t('Region prompts')} className="flex flex-col gap-1">
          {regions.map((words, index) => (
            <li key={index} className="flex items-start gap-1.5 text-xs leading-snug">
              <Badge index={index} size={16} />
              <span className="min-w-0 break-words">
                <Marked text={words} named={named} />
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-1 flex items-center justify-between">
        <h4 className="text-xs font-medium">{t('Negative')}</h4>
        {negative && <CopyButton label={t('Copy negative prompt')} onClick={() => void copyText(negative, t('Negative prompt copied.'))} />}
      </div>
      <p data-final="negative" className={WORDS}>
        {negative || <span className="text-muted-foreground">{t('Nothing yet.')}</span>}
      </p>
      {!shown && !!composed?.dropped.length && (
        <p className="text-xs leading-snug text-muted-foreground">
          {t('Left out of the negative prompt because the prompt asks for them:')} {composed.dropped.join(', ')}
        </p>
      )}
      {!(making && !shown) && <p className="text-xs text-muted-foreground">{t('Repeated tags are used only once.')}</p>}
    </Fold>
  )
}
