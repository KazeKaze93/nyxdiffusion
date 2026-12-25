import { useEffect, useMemo, useRef, useState } from 'react'
import { Dialog } from 'radix-ui'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { DISABLED } from '@/components/Shell'
import { pageable } from '@/lib/pages'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import { api as letterApi } from '@/stations/letter/api'
import { TemplateIcon } from '@/stations/letter/components/PageSection'
import { layoutRects, MOST_PANELS, panelIds, readingOrder, TEMPLATES } from '@/stations/letter/pageLayout'
import { pageChanged, useStore as useLetter } from '@/stations/letter/store'
import type { Picture } from '@/types'
import { t } from '@/lib/i18n'

/* Make a comic page (handoff 16, CP2): pictures in work chosen in order, the order being the
 * order of the panels; Letter's layouts for that many; a preview; then Letter opens on the page. */

const QUIET =
  'text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const PREVIEW_HEIGHT = 324

/** The version of a picture that goes on a page: its newest one with no lettering. */
const cleanOf = (picture: Picture) => picture.clean || picture.id

export function ComicPage() {
  const open = useStore((state) => state.comicOpen)
  const tray = useStore((state) => state.tray)
  const filled = useLetter(pageChanged)
  const pictures = useMemo(() => tray.filter(pageable), [tray])
  const [ids, setIds] = useState<string[]>([])
  const [layoutId, setLayoutId] = useState('')
  const [full, setFull] = useState(false)
  const [problem, setProblem] = useState('')
  const [opening, setOpening] = useState(false)
  const fullTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  // Each opening starts afresh: nothing ticked.
  useEffect(() => {
    if (!open) return
    setIds([])
    setLayoutId('')
    setFull(false)
    setProblem('')
    setOpening(false)
  }, [open])
  useEffect(() => () => clearTimeout(fullTimer.current), [])

  const count = ids.length
  // Those of that many panels; with none such, the next bigger ones, a panel left empty.
  const panels = Math.min(...TEMPLATES.map((template) => panelIds(template.layout).length).filter((size) => size >= count))
  const layouts = TEMPLATES.filter((template) => panelIds(template.layout).length === panels)
  // The first layout for that many is chosen when the count changes; a click chooses another.
  const layout = layouts.find((template) => template.id === layoutId) ?? layouts[0]
  const close = () => useStore.getState().setComicOpen(false)

  const tick = (id: string) => {
    if (ids.includes(id)) {
      setIds(ids.filter((one) => one !== id))
      return
    }
    if (ids.length >= MOST_PANELS || !TEMPLATES.some((template) => panelIds(template.layout).length > ids.length)) {
      setFull(true)
      clearTimeout(fullTimer.current)
      fullTimer.current = setTimeout(() => setFull(false), 3000)
      return
    }
    setIds([...ids, id])
  }

  const openInLetter = async () => {
    if (!layout || !count) return
    setOpening(true)
    setProblem('')
    try {
      // The paths the server opens for a page, matched by the pictures' ids in the tray.
      const { images } = await letterApi.recentOutputs()
      const chosen = ids.map((id) => {
        const found = images.find((image) => image.id === id)
        const picture = tray.find((entry) => entry.id === id)
        // By the version that goes on the page: the list beside the page knows it by that one.
        return { id: picture ? cleanOf(picture) : id, path: found?.path ?? '', name: found?.name ?? t('seed {0}', String(picture?.params.seed ?? '')) }
      })
      useLetter.getState().requestPage({ kind: 'start', pictures: chosen, layoutId: layout.id })
      close()
      // Letter opens on a picked picture: the first one chosen.
      useStore.getState().openLetter(ids[0])
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
      setOpening(false)
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
        <Dialog.Content
          data-keeps-panels
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[760px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-lg border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-md font-bold">{t('Make a comic page')}</Dialog.Title>
          <div className="flex min-h-0 gap-4">
            <div className="flex w-[344px] shrink-0 flex-col gap-2">
              <div className="flex items-center gap-3 text-xs">
                <span className="flex-1 text-muted-foreground">{t('Tray pictures ·')}{' '}{count} {' '}{t('chosen')}</span>
                <button type="button" className={QUIET} onClick={() => setIds([])}>
                  {t('None')}</button>
              </div>
              <div role="group" aria-label={t('Tray pictures')} className="scroll-thin grid max-h-[52vh] grid-cols-3 gap-2 overflow-y-auto p-1">
                {pictures.map((picture) => {
                  const place = ids.indexOf(picture.id)
                  return (
                    <button
                      key={picture.id}
                      type="button"
                      role="checkbox"
                      aria-checked={place >= 0}
                      aria-label={t('Seed {0}{1}', String(picture.params.seed ?? ''), place >= 0 ? `, panel ${place + 1}` : '')}
                      onClick={() => tick(picture.id)}
                      className={cn(
                        'relative h-[132px] w-[104px] overflow-hidden rounded-md outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                        place >= 0 && 'ring-[3px] ring-chosen',
                      )}
                    >
                      <img src={api.imageUrl(cleanOf(picture), 'thumb')} alt="" className="h-full w-full object-cover" />
                      {place >= 0 && (
                        <span className="absolute left-1.5 top-1.5 flex size-5 items-center justify-center rounded-full bg-chosen text-2xs font-bold tabular-nums text-canvas">
                          {place + 1}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
              <p className={cn('text-2xs leading-snug', full ? 'text-destructive' : 'text-muted-foreground')} aria-live="polite">
                {full ? t('A page holds up to {0} pictures.', MOST_PANELS) : t('The order you choose them in is the order of the panels. Up to {0}.', MOST_PANELS)}
              </p>
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <span className="text-xs text-muted-foreground">{t('Panels · for')}{' '}{count === 1 ? '1 picture' : t('{0} {0|picture|pictures}', count)}</span>
              {!count || !layout ? (
                <p className="text-2xs text-muted-foreground">{t('Choose pictures first.')}</p>
              ) : (
                <>
                  <div role="radiogroup" aria-label={t('Layouts')} className="flex flex-wrap gap-1.5">
                    {layouts.map((template) => (
                      <button
                        key={template.id}
                        type="button"
                        role="radio"
                        aria-checked={template.id === layout.id}
                        title={template.name}
                        onClick={() => setLayoutId(template.id)}
                        className={cn(
                          'flex items-center justify-center rounded-md border border-input p-1 text-muted-foreground outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                          template.id === layout.id && 'text-foreground ring-[3px] ring-chosen',
                        )}
                      >
                        <TemplateIcon layout={template.layout} />
                      </button>
                    ))}
                  </div>
                  <Preview layout={layout.layout} pictures={ids.map((id) => tray.find((entry) => entry.id === id)).filter((entry): entry is Picture => !!entry)} />
                </>
              )}
            </div>
          </div>
          {problem && (
            <p role="alert" className="text-xs text-destructive">
              {problem}
            </p>
          )}
          <div className="flex items-center justify-end gap-2">
            {filled && <span className="mr-auto text-2xs text-muted-foreground">{t('The page open in Letter is saved into its comic first.')}</span>}
            <Button variant="ghost" onClick={close}>
              {t('Cancel')}</Button>
            <Button className={DISABLED} disabled={!count || !layout || opening} onClick={() => void openInLetter()}>
              {t('Open in Letter')}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** The page as Letter will make it: its size, margin, gutter and background, each panel with its
 * picture (covered, centred) and its number; picture 1 goes into the panel numbered 1. */
function Preview({ layout, pictures }: { layout: Parameters<typeof layoutRects>[0]['layout']; pictures: Picture[] }) {
  const page = useLetter((state) => state.page)
  const { rects } = layoutRects({ layout, size: page.size, margin: page.margin, gutter: page.gutter })
  const order = readingOrder(rects, page.gutter)
  const scale = PREVIEW_HEIGHT / page.size[1]
  return (
    <div className="flex justify-center rounded-md bg-canvas p-2">
      <div
        aria-label={t('The page')}
        className="relative shrink-0"
        style={{ width: page.size[0] * scale, height: PREVIEW_HEIGHT, background: page.background }}
      >
        {order.map((id, index) => {
          const [x0, y0, x1, y1] = rects[id]
          const picture = pictures[index]
          return (
            <div
              key={id}
              className="absolute overflow-hidden outline outline-1 outline-border"
              style={{ left: x0 * scale, top: y0 * scale, width: (x1 - x0) * scale, height: (y1 - y0) * scale }}
            >
              {picture && <img src={api.imageUrl(cleanOf(picture), 'thumb')} alt="" className="h-full w-full object-cover object-center" />}
              <span className="absolute left-1 top-1 rounded bg-[hsl(var(--canvas)/0.85)] px-1 text-2xs font-bold tabular-nums">{index + 1}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
