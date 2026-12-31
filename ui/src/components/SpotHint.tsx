import { SMALL_OUTLINE } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { PLACE_WORDS, type Under } from '@/lib/places'
import { cn } from '@/lib/utils'

/** What is said of a painted spot before it is mended: that only a part of a hand is in it, and the words the
 * model is given when none were written. */
export function SpotHint({ under, words, onWhole, disabled }: { under: Under | null; words: string; onWhole: () => void; disabled?: boolean }) {
  if (!under) return null
  const part = under.what === 'hand' && under.part
  const empty = !words.trim()
  if (!part && !empty) return null
  return (
    <div className="flex flex-col gap-1.5" data-spot-hint>
      {part && (
        <>
          <p className="text-xs leading-snug text-muted-foreground">{t('Only a part of the hand is painted. Repainted whole, a hand comes out right much more often.')}</p>
          <button type="button" className={cn(SMALL_OUTLINE, 'self-start')} onClick={onWhole} disabled={disabled}>
            {t('Paint the whole hand')}
          </button>
        </>
      )}
      {empty && (
        <StandIn words={PLACE_WORDS[under.what]} />
      )}
    </div>
  )
}

/** The words that stand in for an empty prompt. */
export const StandIn = ({ words }: { words: string }) => (
  <p className="line-clamp-4 break-words text-xs leading-snug text-muted-foreground" title={words}>
    {t('The prompt is empty. It will be:')} <span className="text-foreground">{words}</span>
  </p>
)
