import { useState } from 'react'
import { api } from '../api'
import { layoutRects, MAX_ZOOM, PAGE_PRESETS, panelIds, readingOrder, sameCut, TEMPLATES, UPSCALE_WARN, viewCrop } from '../pageLayout'
import { useStore } from '../store'
import type { LayoutNode, PageDoc, SpecEntry } from '../types'
import { Button, Icon, Label, Section, Segmented, Select, Slider } from './controls'
import { PagePictures } from './PagePictures'
import { t } from '@/lib/i18n'

const SPEC_FOLDER = 'nyxdiffusion.letter:spec-folder'

/** Open a page of a spec file: its texts are placed by the engine. */
function SpecPages() {
  const store = useStore.getState()
  const [shown, setShown] = useState(false)
  const [folder, setFolder] = useState(() => window.localStorage.getItem(SPEC_FOLDER) ?? '')
  const [specs, setSpecs] = useState<SpecEntry[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const listSpecs = async () => {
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
          <div className="flex items-end gap-1.5">
            <label className="flex min-w-0 flex-1 flex-col gap-0.5">
              <Label>{t('Folder with spec files')}</Label>
              <input
                type="text"
                value={folder}
                spellCheck={false}
                placeholder={t('e.g. {0}', 'C:\\Users\\you\\comic\\specs')}
                onChange={(event) => setFolder(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void listSpecs()
                }}
                className={FIELD}
              />
            </label>
            <Button onClick={() => void listSpecs()}>{t('List')}</Button>
          </div>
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

const FIELD = 'h-7 w-full rounded border border-cl-border bg-cl-raised px-2 text-xs text-cl-text'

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
  if (fill && rect) {
    const crop = viewCrop([fill.width, fill.height], [rect[2] - rect[0], rect[3] - rect[1]], fill)
    upscale = (rect[2] - rect[0]) / (crop[2] - crop[0])
  }
  const preset = PAGE_PRESETS.find((entry) => entry.size[0] === page.size[0] && entry.size[1] === page.size[1])
  const paper = (key: 'margin' | 'gutter' | 'border', label: string, max: number) => (
    <Slider
      label={label}
      value={draft[key] ?? page[key]}
      min={0}
      max={max}
      step={1}
      onChange={(value) => setDraft({ ...draft, [key]: value })}
      onCommit={() => {
        if (draft[key] !== undefined && draft[key] !== page[key]) store.changePage({ [key]: draft[key] })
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
                onCommit={() => {
                  if (zoom !== null) store.setPanelView(picked, { cx: fill.cx, cy: fill.cy, zoom })
                  setZoom(null)
                }}
              />
              <p className={`text-2xs leading-snug ${upscale !== null && upscale > UPSCALE_WARN ? 'text-cl-warning' : 'text-cl-muted'}`}>
                {fill.name}, {fill.width} × {fill.height}{t('. Upscale ×')}{upscale?.toFixed(2)}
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
      <Section id="cl-page" title={t('Page')} summary={`${page.size[0]} × ${page.size[1]}`} open={open.page} onToggle={(value) => store.setOpen('page', value)}>
      <div className="grid grid-cols-2 gap-2">
        <Select
          label={t('Size')}
          value={preset?.label ?? `${page.size[0]} × ${page.size[1]}`}
          options={PAGE_PRESETS.map((entry) => entry.label)}
          onChange={(label) => {
            const next = PAGE_PRESETS.find((entry) => entry.label === label)
            if (next) store.changePage({ size: next.size })
          }}
        />
        <label className="flex min-w-0 flex-col gap-0.5">
          <Label>{t('Background')}</Label>
          <span className="flex h-7 items-center gap-2">
            <input
              type="color"
              value={page.background}
              aria-label={t('Page background colour')}
              // The picker reports every move; the page is built once it is closed.
              onChange={(event) => setDraft({ ...draft, background: event.target.value })}
              onBlur={() => {
                if (draft.background && draft.background !== page.background) store.changePage({ background: draft.background })
                setDraft({})
              }}
              className="cl-swatch h-[22px] w-[22px] cursor-pointer rounded border border-cl-border bg-transparent p-0"
            />
            <span className="text-2xs text-cl-muted">{draft.background ?? page.background}</span>
          </span>
        </label>
      </div>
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
