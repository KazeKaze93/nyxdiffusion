import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowLeft, X } from 'lucide-react'

import { Button, FOCUS } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { STARTERS } from '@/lib/kits'
import { shortName } from '@/lib/loras'
import { showSaved } from '@/lib/saving'
import { backOf, beginTour, endTour, exampleFor, offerSeen, pictureThere, placeOf, PROMPT, toGenerate, toPrompt, toSave, useStep, useTour, type Step } from '@/lib/tour'
import { cn } from '@/lib/utils'
import { modelOf, useStore } from '@/store'

const WIDTH = 320
const GAP = 12
const EDGE = 8

/** The part of a box that is seen: cut by whatever scrolls around it. */
function seen(element: HTMLElement): DOMRect | null {
  const own = element.getBoundingClientRect()
  let [left, top, right, bottom] = [Math.max(0, own.left), Math.max(0, own.top), Math.min(window.innerWidth, own.right), Math.min(window.innerHeight, own.bottom)]
  for (let box = element.parentElement; box; box = box.parentElement) {
    if (getComputedStyle(box).overflowY === 'visible') continue
    const rect = box.getBoundingClientRect()
    ;[left, top, right, bottom] = [Math.max(left, rect.left), Math.max(top, rect.top), Math.min(right, rect.right), Math.min(bottom, rect.bottom)]
  }
  return right - left > 4 && bottom - top > 4 ? new DOMRect(left, top, right - left, bottom - top) : null
}

const overlap = (a: DOMRect, b: DOMRect) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))

/** Beside the control, never over it; of the free places the one that lies over the fewest fields. */
function placed(target: DOMRect, height: number, around?: DOMRect | null): { left: number; top: number } | null {
  const clampX = (x: number) => Math.max(EDGE, Math.min(window.innerWidth - WIDTH - EDGE, x))
  const clampY = (y: number) => Math.max(EDGE, Math.min(window.innerHeight - height - EDGE, y))
  const beside = (rect: DOMRect) => [
    [rect.left - WIDTH - GAP, clampY(rect.top)],
    [rect.right + GAP, clampY(rect.top)],
    [clampX(rect.left), rect.bottom + GAP],
    [clampX(rect.left), rect.top - height - GAP],
    [clampX(rect.right - WIDTH), rect.bottom + GAP],
    [clampX(rect.right - WIDTH), rect.top - height - GAP],
  ]
  const fields = [...document.querySelectorAll<HTMLElement>('textarea, [data-tour="generate"]')].map((field) => field.getBoundingClientRect())
  let best: { left: number; top: number; cost: number } | null = null
  for (const [left, top] of [...(around ? beside(around) : []), ...beside(target)]) {
    const box = new DOMRect(left, top, WIDTH, height)
    if (left < EDGE || top < EDGE || box.right > window.innerWidth - EDGE + 1 || box.bottom > window.innerHeight - EDGE + 1 || overlap(box, target)) continue
    const cost = fields.reduce((sum, field) => sum + overlap(box, field), 0)
    if (!best || cost < best.cost) best = { left, top, cost }
  }
  return best
}

/** Marks the control the hint is about (index.css draws the line) and says where the hint stands;
 * null while the control is not to be seen. */
function useBeside(selector: string, around: string, box: React.RefObject<HTMLElement | null>, inline: boolean, words: string) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    let marked: HTMLElement | null = null
    let brought = false
    const look = () => {
      const target = document.querySelector<HTMLElement>(selector)
      if (target !== marked) {
        marked?.removeAttribute('data-toured')
        target?.setAttribute('data-toured', '')
        marked = target
      }
      if (inline) return
      if (target && !brought) {
        brought = true
        target.scrollIntoView({ block: 'nearest' })
      }
      const rect = target && seen(target)
      const wide = around ? document.querySelector<HTMLElement>(around) : null
      const next = rect ? placed(rect, box.current?.offsetHeight ?? 180, wide && seen(wide)) : null
      setAt((was) => (was?.left === next?.left && was?.top === next?.top ? was : next))
    }
    look()
    // The page is laid out anew by many hands: a look now and then, and at once where it is scrolled.
    const timer = window.setInterval(look, 200)
    window.addEventListener('scroll', look, true)
    window.addEventListener('resize', look)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('scroll', look, true)
      window.removeEventListener('resize', look)
      marked?.removeAttribute('data-toured')
    }
  }, [selector, around, box, inline, words])
  return at
}

const SHELL = 'text-left rounded-lg border border-chosen bg-popover p-3 text-popover-foreground'

/** The hint of one of `steps`, put in the page right after the control it is about, so that the
 * keyboard gets to it from there. `inline`: a line of the page itself, where the control fills the screen. */
export function TourHint({ steps, inline }: { steps: Step[]; inline?: boolean }) {
  const step = useStep()
  return step && steps.includes(step) ? <Hint key={step} step={step} inline={!!inline} /> : null
}

function Hint({ step, inline }: { step: Step; inline: boolean }) {
  const tour = useTour()
  const model = useStore(modelOf)
  const example = useStore((state) => (state.request?.prompt.trim() ? '' : exampleFor(state)))
  const words = useStore((state) => !!state.request && (!!state.request.prompt.trim() || state.request.cards.length > 0))
  const loading = useStore((state) => state.downloads.some((job) => job.state === 'waiting' || job.state === 'running'))
  const there = useStore(pictureThere(tour.picture))
  const id = useId()
  const box = useRef<HTMLElement>(null)
  const { place, of } = placeOf(step, tour.long)
  const back = backOf(step, tour)
  const tile = `[data-tour-tile="${tour.picture}"]`

  let target = `[data-tour="${step}"]`
  let around = ''
  if (step === 'prompt') target = PROMPT
  let title: string
  let text: ReactNode
  let next: { label: string; run: () => void; off?: boolean } | null = null
  if (step === 'model') {
    if (inline) target = '[data-tour="models"]'
    if (loading) {
      title = t('The model is downloading')
      text = t('Meanwhile you can look around. The next hint comes here once the model is ready.')
    } else if (inline) {
      title = t('Choose one model')
      text = t('Compare the pictures and the sizes and download the one you like. Any of them will do, and more can be added later.')
    } else {
      title = t('Open the models')
      text = t('Press “{0}”. There are {1} to start with.', t('Choose a model'), STARTERS.length)
    }
  } else if (step === 'ready') {
    title = t('The model is ready')
    text = model ? t('{0} makes the pictures now. It can be changed here at any time.', shortName(model)) : t('Choose it here: it makes the pictures.')
    next = { label: t('To the prompt'), run: toPrompt, off: !model }
  } else if (step === 'prompt') {
    title = t('Describe the picture')
    text = !example ? t('Change the words as you like, then go on.') : t('Type your own words in the prompt, or press the example to put it in.')
    next = { label: t('Next step'), run: toGenerate, off: !words }
  } else if (step === 'generate') {
    title = t('Generate the picture')
    text = t('The settings suit the model already. Press “{0}”.', t('Generate {0}', '').trim())
    if (there) next = { label: t('Next step'), run: toSave }
  } else if (step === 'making') {
    target = `[data-sheet="${tour.sheet}"] [data-tour-live]`
    title = t('The picture is being made')
    text = t('It appears here. The first one takes longer: the model is loaded.')
  } else if (step === 'save') {
    target = `${tile} [data-tour-save]`
    around = tile
    title = t('Save the picture')
    text = tour.failed ? t('The file was not saved. Is there room on the disk? Press “{0}” on the picture again.', t('Download')) : t('Press “{0}” on the picture.', t('Download'))
  } else {
    target = tile
    title = tour.file ? t('The file is saved') : t('Look in your browser’s downloads')
    text = tour.file
      ? t('{0} is in {1}. The picture is in Library too.', tour.file.name, tour.file.usual ? t('Downloads folder') : tour.file.folder)
      : t('The browser was given the file and says itself whether it was saved. The picture is in Library too.')
  }
  const at = useBeside(target, around, box, inline, `${title}${text}${!!example}`)
  const file = tour.file
  // At the end over the picture, where there is no room beside it: there is nothing to press there.
  const loose = step === 'end' || step === 'making'
  const style: CSSProperties | undefined = inline ? undefined : at ? { left: at.left, top: at.top, width: WIDTH } : { width: WIDTH, right: EDGE, top: 56, visibility: loose ? undefined : 'hidden' }
  return (
    <section
      ref={box}
      data-tour-hint={step}
      aria-labelledby={id}
      style={style}
      className={cn(SHELL, inline ? 'w-full' : 'fixed z-30 shadow-elevation-3')}
    >
      <div className="flex h-6 items-center gap-2 text-xs">
        <span className="font-semibold text-chosen-text">{t('First picture')}</span>
        {step !== 'end' && <span className="tabular-nums text-muted-foreground">{t('{0} of {1}', place, of)}</span>}
        {step !== 'end' && (
          <Button variant="ghost" size="sm" className="-mr-1 ml-auto h-6 px-1.5" onClick={endTour}>
            <X className="!size-3.5" aria-hidden /> {t('Exit')}
          </Button>
        )}
      </div>
      <div aria-live="polite">
        <h3 id={id} className="mt-1 text-sm font-semibold">{title}</h3>
        <p className={cn('mt-0.5 break-words text-sm leading-snug', tour.failed && step === 'save' ? 'text-destructive' : 'text-muted-foreground')}>{text}</p>
      </div>
      {step === 'prompt' && example && (
        <button
          type="button"
          title={t('Put the example into the prompt')}
          onClick={() => {
            // The person's own words are never written over.
            const state = useStore.getState()
            if (!state.request?.prompt.trim()) state.setRequest({ prompt: example })
          }}
          className={cn('mt-2 block w-full rounded-md border border-input bg-background px-2 py-1.5 text-left text-sm leading-snug hover:bg-accent', FOCUS)}
        >
          {example}
        </button>
      )}
      {(back || next || step === 'end') && (
        <div className="mt-2 flex items-center gap-2">
          {back && (
            <Button variant="ghost" size="sm" className="-ml-1.5" onClick={back}>
              <ArrowLeft className="!size-3.5" aria-hidden /> {t('Back')}
            </Button>
          )}
          {step === 'end' && file && (
            <Button variant="ghost" size="sm" className="-ml-1.5" onClick={() => showSaved(file)}>{t('Show in folder')}</Button>
          )}
          {next && (
            <Button variant="outline" size="sm" className="ml-auto" disabled={next.off} onClick={next.run}>{next.label}</Button>
          )}
          {step === 'end' && <Button variant="outline" size="sm" className="ml-auto" onClick={endTour}>{t('Done')}</Button>}
        </div>
      )}
    </section>
  )
}

/** The offer, made once. Without a model (`quiet`) a button under the way to one; with one a small
 * block that the first thing done by oneself takes away. */
export function TourOffer({ quiet, className }: { quiet?: boolean; className?: string }) {
  const shown = useTour((state) => state.phase === 'offer' && state.long === !!quiet)
  useEffect(() => {
    if (shown) offerSeen()
  }, [shown])
  if (!shown) return null
  if (quiet)
    return (
      <Button variant="ghost" className={cn('text-muted-foreground', className)} title={t('From choosing a model to a saved file, with a hint at each step')} onClick={() => beginTour(true)}>
        {t('Show me step by step')}
      </Button>
    )
  return (
    <section aria-label={t('First picture')} className={cn('w-full max-w-[420px] rounded-lg border bg-card p-4 text-left', className)}>
      <h3 className="text-sm font-semibold">{t('Make the first picture together?')}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{t('The model is here already. Hints show how to make a picture and save it; they can be left at any time.')}</p>
      <div className="mt-3 flex justify-between gap-2">
        <Button variant="ghost" className="-ml-3" onClick={endTour}>{t('Skip')}</Button>
        <Button variant="outline" onClick={() => beginTour(true)}>{t('Begin')}</Button>
      </div>
    </section>
  )
}
