import { useEffect, useState } from 'react'
import { api } from '../api'
import { layoutRects, MAX_ZOOM, MOST_BLEED, PAGE_PRESETS, panelIds, PRINT_DPI, PRINT_SIZES, printPixels, readingOrder, realDpi, sameCut, TEMPLATES, TRIM_ENDS, UPSCALE_WARN, upscaleOf } from '../pageLayout'
import { useStore } from '../store'
import type { LayoutNode, PageDoc, PrintSize, SpecEntry } from '../types'
import { Button, Icon, Label, Section, Segmented, Slider, usePickedColour } from './controls'
import { PagePictures } from './PagePictures'
import { t } from '@/lib/i18n'
import { FolderField } from '@/components/ui/folder'
import { Select as PageSelect, type SelectItem } from '@/components/ui/controls'
import { NumberStepper } from '@/components/ui/number'

const SPEC_FOLDER = 'nyxdiffusion.letter:spec-folder'

/** Open a page of a spec file: its texts are placed by the engine. */
function SpecPages() {
  const store = useStore.getState()
  const [shown, setShown] = useState(false)
  const [folder, setFolder] = useState(() => window.localStorage.getItem(SPEC_FOLDER) ?? '')
  const [specs, setSpecs] = useState<SpecEntry[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const listSpecs = async (folder: string) => {
    setProblem(null)
    try {
      const listed = await api.specs(folder)
      window.localStorage.setItem(SPEC_FOLDER, listed.folder)
      setFolder(listed.folder)
      setSpecs(listed.specs)
    } catch (error) {
      setSpecs(null)
      setProblem(error instanceof Error ? error.message : String(error))
    }
  }
  const row = 'flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-xs hover:bg-cl-border/60'
  return (
    <>
      <div>
        <Button active={shown} onClick={() => setShown(!shown)} title={t('Open a page of a spec file (.txt): its texts are placed automatically')}>
          {t('Import spec')}</Button>
      </div>
      {shown && (
        <div className="flex flex-col gap-1.5">
          <FolderField
            label={t('Folder with spec files')}
            value={folder}
            onChange={(chosen) => {
              setFolder(chosen)
              void listSpecs(chosen)
            }}
          />
          {problem && <p className="text-2xs text-cl-danger">{problem}</p>}
          {specs && (
            <div className="flex max-h-64 flex-col overflow-y-auto rounded border border-cl-border">
              {specs.length === 0 && <p className="p-2 text-2xs text-cl-muted">{t('No .txt files in this folder.')}</p>}
              {specs.map((entry) =>
                entry.error ? (
                  <p key={entry.path} className="px-2 py-1 text-2xs text-cl-danger" title={entry.error}>
                    {entry.file}: {entry.error}
                  </p>
                ) : (
                  <button key={`${entry.path}#${entry.page}`} type="button" className={row} onClick={() => void store.openSpec(entry.path, entry.page)}>
                    <span className="truncate">{entry.file}</span>
                    <span className="shrink-0 text-2xs text-cl-muted">{t('PAGE')}{' '}{entry.page}</span>
                  </button>
                ),
              )}
            </div>
          )}
        </div>
      )}
    </>
  )
}

/** A template drawn small: its panels as boxes on a page. */
export function TemplateIcon({ layout, width = 26 }: { layout: LayoutNode; width?: number }) {
  const { rects } = layoutRects({ layout, size: [32, 42], margin: 2, gutter: 2 })
  return (
    <svg viewBox="0 0 32 42" width={width} height={(width * 42) / 32} aria-hidden="true">
      {Object.values(rects).map((rect, index) => (
        <rect
          key={index}
          x={rect[0]}
          y={rect[1]}
          width={rect[2] - rect[0]}
          height={rect[3] - rect[1]}
          fill="currentColor"
          fillOpacity={0.18}
          stroke="currentColor"
          strokeWidth={1}
        />
      ))}
    </svg>
  )
}


/** How many panels a layout has, to choose among: all, or that many. */
const COUNTS = ['all', '1', '2', '3', '4', '5+'] as const

function Layouts() {
  const layout = useStore((state) => state.page.layout)
  const [count, setCount] = useState<(typeof COUNTS)[number]>('all')
  const shown = TEMPLATES.filter((template) => {
    const panels = panelIds(template.layout).length
    return count === 'all' || (count === '5+' ? panels >= 5 : panels === Number(count))
  })
  return (
    <>
      <Segmented value={count} options={COUNTS.map((value) => ({ value, label: value === 'all' ? t('All') : value }))} onChange={setCount} />
      <div role="radiogroup" aria-label={t('Layouts')} className="scroll-thin grid max-h-[268px] grid-cols-4 gap-1.5 overflow-y-auto p-0.5">
        {shown.map((template) => {
          const chosen = sameCut(template.layout, layout)
          return (
            <button
              key={template.id}
              type="button"
              role="radio"
              aria-checked={chosen}
              title={t('{0}: the images stay, in reading order', template.name)}
              aria-label={template.name}
              onClick={() => useStore.getState().useTemplate(template.layout)}
              className={`flex h-[78px] items-center justify-center rounded border outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring ${
                chosen ? 'border-cl-accent bg-cl-accent/15 text-cl-accent-text ring-1 ring-cl-accent' : 'border-cl-border bg-cl-raised text-cl-muted hover:border-cl-muted hover:text-cl-text'
              }`}
            >
              <TemplateIcon layout={template.layout} width={48} />
            </button>
          )
        })}
      </div>
    </>
  )
}

const OWN = 'own'
const sizeName = (size: [number, number]) => `${size[0]} × ${size[1]}`

/** The paper: a size in pixels for reading, or one a printer cuts to, with its bleed. */
function Paper() {
  const { size, print, panels } = useStore((state) => state.page)
  const page = useStore((state) => state.page)
  const { resizePage } = useStore.getState()
  // The numbers of a size of one's own while they are typed: the page is built when they rest.
  const [draft, setDraft] = useState<PrintSize | null>(null)
  useEffect(() => {
    if (!draft) return
    const timer = window.setTimeout(() => {
      setDraft(null)
      resizePage(printPixels(draft), draft)
    }, 700)
    return () => window.clearTimeout(timer)
  }, [draft, resizePage])
  const listed = print && !print.own ? PRINT_SIZES.find((entry) => entry.trim[0] === print.trim[0] && entry.trim[1] === print.trim[1] && entry.bleed === print.bleed) : undefined
  const screen = print ? undefined : PAGE_PRESETS.find((entry) => sizeName(entry.size) === sizeName(size))
  const value = print ? (listed?.id ?? OWN) : (screen?.label ?? sizeName(size))
  const reading = t('For reading, pixels')
  const printing = t('For print, {0} dpi', PRINT_DPI)
  const items: SelectItem[] = [
    ...(print || screen ? [] : [{ value, label: value, group: reading }]),
    ...PAGE_PRESETS.map((entry) => ({ value: entry.label, label: entry.label, group: reading })),
    ...PRINT_SIZES.map((entry) => ({ value: entry.id, label: entry.label, group: printing })),
    { value: OWN, label: t('Size of my own'), group: printing },
  ]
  const choose = (next: string) => {
    setDraft(null)
    const pixels = PAGE_PRESETS.find((entry) => entry.label === next)
    if (pixels) return resizePage(pixels.size)
    const paper = PRINT_SIZES.find((entry) => entry.id === next)
    const chosen: PrintSize = paper
      ? { trim: paper.trim, bleed: paper.bleed, dpi: PRINT_DPI }
      : print
        ? { ...print, own: true }
        : { trim: size.map((side) => Math.min(TRIM_ENDS[1], Math.max(TRIM_ENDS[0], Math.round((side / PRINT_DPI) * 25.4)))) as [number, number], bleed: 3, dpi: PRINT_DPI, own: true }
    resizePage(printPixels(chosen), chosen)
  }
  const own = draft ?? (value === OWN ? print : undefined)
  const rects = layoutRects(page).rects
  const small = print
    ? readingOrder(rects, page.gutter).flatMap((id, index) => {
        const dpi = panels[id] ? realDpi(print, upscaleOf(panels[id], rects[id])) : print.dpi
        return dpi < print.dpi ? [t('{0} ({1} dpi)', index + 1, dpi)] : []
      })
    : []
  return (
    <>
      <div className="min-w-0 space-y-1">
        <Label>{t('Size')}</Label>
        <PageSelect small label={t('Size')} value={value} items={items} onValueChange={choose} />
      </div>
      {own && (
        <div className="grid grid-cols-3 gap-1.5">
          {([0, 1, 2] as const).map((at) => {
            const label = [t('Width, mm'), t('Height, mm'), t('Bleed, mm')][at]
            return (
              <label key={at} className="flex min-w-0 flex-col gap-0.5">
                <Label>{label}</Label>
                <NumberStepper
                  small
                  label={label}
                  value={at === 2 ? own.bleed : own.trim[at]}
                  min={at === 2 ? 0 : TRIM_ENDS[0]}
                  max={at === 2 ? MOST_BLEED : TRIM_ENDS[1]}
                  onChange={(number) => setDraft(at === 2 ? { ...own, bleed: number } : { ...own, trim: at ? [own.trim[0], number] : [number, own.trim[1]] })}
                />
              </label>
            )
          })}
        </div>
      )}
      {print && (
        <div className="flex flex-col gap-1 text-2xs leading-snug text-cl-muted">
          <span className="flex items-center gap-2">
            <svg width="22" height="2" aria-hidden="true"><path d="M0 1h22" stroke="currentColor" strokeWidth="1.5" /></svg>
            {t('Here the page is cut. {0} mm past it is bleed.', print.bleed)}
          </span>
          <span className="flex items-center gap-2">
            <svg width="22" height="2" aria-hidden="true"><path d="M0 1h22" stroke="currentColor" strokeWidth="1.5" strokeDasharray="4 3" /></svg>
            {t('Keep words inside this line.')}
          </span>
          {small.length > 0 && <span className="text-cl-warning">{t('Too small for {0} dpi, panels: {1}. Make these pictures larger with Hires fix.', print.dpi, small.join(', '))}</span>}
        </div>
      )}
    </>
  )
}

/** The settings of a comic page: the pictures for its panels, the picked panel, how the page is
 * cut, and its paper. Its place in the comic is the strip's (ComicStrip). */
export function PageSection() {
  const page = useStore((state) => state.page)
  const picked = useStore((state) => state.panel)
  const open = useStore((state) => state.open)
  const store = useStore.getState()
  // The paper's numbers while a slider moves: the page is built when it is let go.
  const [draft, setDraft] = useState<Partial<PageDoc>>({})
  const [zoom, setZoom] = useState<number | null>(null)

  const ids = readingOrder(layoutRects(page).rects, page.gutter)
  const number = picked ? ids.indexOf(picked) + 1 : 0
  const fill = picked ? page.panels[picked] : undefined
  const rect = picked ? layoutRects(page).rects[picked] : undefined
  let upscale: number | null = null
  if (fill && rect) upscale = upscaleOf(fill, rect)
  const paperName = page.print ? `${page.print.trim[0]} × ${page.print.trim[1]} ${t('mm')}` : sizeName(page.size)
  const paint = usePickedColour((background) => {
    if (background !== page.background) store.changePage({ background })
    setDraft({})
  })
  const paper = (key: 'margin' | 'gutter' | 'border', label: string, max: number) => (
    <Slider
      label={label}
      value={draft[key] ?? page[key]}
      min={0}
      // A page for print has more pixels: its gaps may be as wide as on a small one.
      max={Math.max(max, Math.round((max * Math.min(...page.size)) / 1600))}
      step={1}
      onChange={(value) => setDraft({ ...draft, [key]: value })}
      onCommit={(value) => {
        if (value !== page[key]) store.changePage({ [key]: value })
        setDraft({})
      }}
    />
  )

  return (
    <>
      <Section id="cl-pictures" title={t('Pictures')} open={open.pictures} onToggle={(value) => store.setOpen('pictures', value)}>
        <PagePictures />
      </Section>
      <Section
        id="cl-panel"
        title={picked ? t('Panel {0}', number) : t('Panel')}
        open={open.panel} onToggle={(value) => store.setOpen('panel', value)}
        actions={
          <Button
            variant="quiet"
            onClick={() => void store.autoPlace()}
            title={t('Place every bubble, voice box and card marked auto on the whole page. What you moved by hand stays.')}
          >
            {t('Auto-place page')}</Button>
        }
      >
      {!picked && <p className="text-2xs leading-snug text-cl-muted">{t('Click a panel on the page to pick it. Drag its image to move it, use the wheel to zoom, drag a gutter to resize.')}</p>}
      {picked && (
        <>
          <div className="grid grid-cols-2 gap-1.5">
            <Button onClick={() => store.splitPanel(picked, 'cols')} title={t('Cut this panel in two, side by side')}>
              <Icon>
                <rect x="2" y="3" width="12" height="10" />
                <path d="M8 3v10" />
              </Icon>
              {t('Split side by side')}</Button>
            <Button onClick={() => store.splitPanel(picked, 'rows')} title={t('Cut this panel in two, one above the other')}>
              <Icon>
                <rect x="2" y="3" width="12" height="10" />
                <path d="M2 8h12" />
              </Icon>
              {t('Split top and bottom')}</Button>
            <Button onClick={() => store.mergePanel(picked)} title={t('Join this panel with the one next to it')}>
              <Icon>
                <rect x="2" y="3" width="12" height="10" />
                <path d="M6 8h4M8.5 6.5L10 8l-1.5 1.5" />
              </Icon>
              {t('Join with next')}</Button>
            <Button disabled={!fill} onClick={() => store.clearPanel(picked)} title={t('Remove image from this panel')}>
              {t('Remove image')}</Button>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            <Button onClick={() => store.addAuto('bubble', picked)} title={t('A speech bubble in this panel; type its text, and it is placed automatically')}>
              {t('+ Bubble')}</Button>
            <Button onClick={() => store.addAuto('voice', picked)} title={t('A box for a speaker outside the panel, placed automatically')}>
              {t('+ Voice')}</Button>
            <Button onClick={() => store.addAuto('card', picked)} title={t('A form: a header, then LABEL: value lines; placed automatically')}>
              {t('+ Card')}</Button>
          </div>
          <Button
            onClick={() => void store.autoPlace([picked])}
            title={t('Place this panel\'s bubbles, voice boxes and cards marked auto again. What you moved by hand stays, and the rest keeps off it.')}
          >
            {t('Auto-place this panel')}</Button>
          {fill && (
            <>
              <Slider
                label={t('Zoom')}
                hint={t('1 shows as much of the image as the panel\'s shape allows; the wheel on the panel zooms too')}
                value={Math.round((zoom ?? fill.zoom ?? 1) * 100) / 100}
                min={1}
                max={MAX_ZOOM}
                step={0.05}
                onChange={setZoom}
                onCommit={(value) => {
                  if (value !== Math.round((fill.zoom ?? 1) * 100) / 100) store.setPanelView(picked, { cx: fill.cx, cy: fill.cy, zoom: value })
                  setZoom(null)
                }}
              />
              <p className={`text-2xs leading-snug ${upscale !== null && upscale > UPSCALE_WARN ? 'text-cl-warning' : 'text-cl-muted'}`}>
                {fill.name}, {fill.width} × {fill.height}{page.print && upscale !== null ? `, ${t('{0} dpi', realDpi(page.print, upscale))}` : ''}{t('. Upscale ×')}{upscale?.toFixed(2)}
                {upscale !== null && upscale > UPSCALE_WARN ? t(': above 1.5x the panel looks soft. Zoom out or use a larger image.') : '.'}
              </p>
            </>
          )}
        </>
      )}
      </Section>
      <Section id="cl-layout" title={t('Layout')} summary={t('{0} {0|panel|panels}', ids.length)} open={open.layout} onToggle={(value) => store.setOpen('layout', value)}>
        <Layouts />
      </Section>
      <Section id="cl-page" title={t('Page')} summary={paperName} open={open.page} onToggle={(value) => store.setOpen('page', value)}>
      <Paper />
        <label className="flex items-center justify-between gap-2">
          <Label>{t('Background')}</Label>
          <span className="flex h-7 items-center gap-2">
            <input
              ref={paint}
              type="color"
              value={draft.background ?? page.background}
              aria-label={t('Page background colour')}
              // The picker reports every move; the page is built once it is closed (`usePickedColour`).
              onChange={(event) => setDraft({ ...draft, background: event.target.value })}
              className="cl-swatch h-[22px] w-[22px] cursor-pointer rounded border border-cl-border bg-transparent p-0"
            />
            <span className="text-2xs text-cl-muted">{draft.background ?? page.background}</span>
          </span>
        </label>
      {page.font && (
        <div className="flex items-center justify-between gap-2 text-2xs text-cl-muted">
          <span className="truncate" title={t('This page\'s bubbles use the font its spec names; the editor\'s own font is not changed')}>
            {t('Bubble font on this page:')}{' '}<span className="text-cl-text">{page.font}</span>
          </span>
          <Button variant="quiet" onClick={() => store.changePage({ font: undefined })} title={t('Use the font set in Bubbles on this page too')}>
            {t('Use the editor\'s')}</Button>
        </div>
      )}
      {paper('margin', t('Margin'), 200)}
      {paper('gutter', t('Gutter'), 120)}
      {paper('border', t('Panel border'), 20)}
        <SpecPages />
      </Section>
    </>
  )
}
