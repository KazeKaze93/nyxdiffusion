import { SwitchField } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import type { Under } from '@/lib/places'
import { useStore } from '@/store'

/** The tags of the picture left out of the place of a hand, and whether they were put back. */
export interface LeftOut {
  tags: string[]
  back: boolean
  onBack: (back: boolean) => void
}

/** What is done for a hand by itself, each with its switch. */
export interface HandWays {
  /** The rest of the hand was painted over too; null where the user painted all of it. */
  whole: boolean | null
  onWhole: (whole: boolean) => void
  /** More of the picture is shown to the model around it. */
  room: boolean
  onRoom: (room: boolean) => void
  /** The model draws the hand again with the fingers it had. */
  keeps?: boolean
}

/** What is said of a painted spot before it is mended: what is done for a hand by itself, and the words the model is
 * given when none were written (`instead`). */
export function SpotHint({ under, words, instead, left, ways, disabled }: { under: Under | null; words: string; instead: string; left?: LeftOut; ways: HandWays; disabled?: boolean }) {
  if (!under) return null
  const hand = under.what === 'hand'
  const empty = !words.trim()
  if (!hand && !empty) return null
  return (
    <div className="flex flex-col gap-1.5" data-spot-hint>
      {hand && ways.keeps && <p className="text-xs leading-snug text-muted-foreground" data-keeps-hand>{t('Anima models usually redraw a hand with the same fingers. To correct them, lay a 3D hand over it in Anatomy.')}</p>}
      {hand && ways.whole !== null && (
        <SwitchField label={t('Whole hand')} hint={t('Paints over the rest of the hand too. A hand redrawn whole comes out right much more often.')} checked={ways.whole} onChange={ways.onWhole} disabled={disabled} />
      )}
      {hand && (
        <SwitchField label={t('More context around the hand')} hint={t('The model sees more of the picture around the hand, so the hand keeps its size and color. Very small hands may lose detail.')} checked={ways.room} onChange={ways.onRoom} disabled={disabled} />
      )}
      {empty && <StandIn words={instead} left={left} disabled={disabled} />}
    </div>
  )
}

/** Said once something is `painted` where no detector of hands is installed: a hand there is mended as any other spot. */
export function NoHands({ painted }: { painted: boolean }) {
  const hands = useStore((state) => !state.options?.repaint?.mask || state.options.repaint.mask.finds.includes('hand'))
  if (hands || !painted) return null
  return <p className="text-xs leading-snug text-muted-foreground" data-no-hands>{t('No hand detector is installed, so a painted hand is not recognized: name it in the prompt. Detectors are in Catalog.')}</p>
}

/** The words that stand in for an empty prompt, and the tags left out of them. */
export const StandIn = ({ words, left, disabled }: { words: string; left?: LeftOut; disabled?: boolean }) => (
  <>
    {!!left?.tags.length && (
      <div data-left-out>
        <SwitchField label={t('Leave out: {0}', left.tags.join(', '))} hint={t('Tags about the whole picture often make the model draw a small person instead of the hand.')} checked={!left.back} onChange={(out) => left.onBack(!out)} disabled={disabled} />
      </div>
    )}
    <p className="line-clamp-4 break-words text-xs leading-snug text-muted-foreground" title={words}>
      {t('The prompt is empty. It will be:')} <span className="text-foreground">{words}</span>
    </p>
  </>
)
