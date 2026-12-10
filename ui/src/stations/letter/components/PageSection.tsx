import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { layoutRects, MAX_ZOOM, PAGE_PRESETS, readingOrder, TEMPLATES, UPSCALE_WARN, viewCrop } from '../pageLayout'
import { useStore } from '../store'
import type { LayoutNode, PageDoc, PageImage, SpecEntry } from '../types'
import { Button, Icon, Label, Section, Select, Slider, Toggle } from './controls'
import { OUTPUT_DRAG, TRAY_DRAG } from './PagePanels'
import { t } from '@/lib/i18n'

const THUMB = 'relative aspect-square overflow-hidden rounded border bg-cl-raised'

const SPEC_FOLDER = 'nyxdiffusion.letter:spec-folder'

/** Open a page again: one saved by the editor, or a page of a spec file (its texts are placed by the engine). */
function OpenPages() {
  const store = useStore.getState()
  const [shown, setShown] = useState<'saved' | 'spec' | null>(null)
  const [saved, setSaved] = useState<{ project: string; number: number; mtime: number }[] | null>(null)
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
      <div className="flex items-center gap-1.5">
        <Button
          active={shown === 'saved'}
          onClick={() => {
            if (shown !== 'saved') void api.savedPages().then((listed) => setSaved(listed.pages)).catch(() => setSaved([]))
            setShown(shown === 'saved' ? null : 'saved')
          }}
          title={t('Pages saved with Keep: open one to change it')}
        >
          {t('Saved pages')}</Button>
        <Button active={shown === 'spec'} onClick={() => setShown(shown === 'spec' ? null : 'spec')} title={t('Open a page of a spec file (.txt): its texts are placed automatically')}>
          {t('Import spec')}</Button>
      </div>
      {shown === 'saved' && (
        <div className="flex max-h-56 flex-col overflow-y-auto rounded border border-cl-border">
          {saved === null ? (
            <p className="p-2 text-[11px] text-cl-muted">{t('Looking…')}</p>
          ) : saved.length === 0 ? (
            <p className="p-2 text-[11px] text-cl-muted">{t('No saved pages yet: Keep saves each page so it can be opened again.')}</p>
          ) : (
            saved.map((entry) => (
              <button key={`${entry.project}/${entry.number}`} type="button" className={row} onClick={() => void store.openSaved(entry.project, entry.number)}>
                <span className="truncate">
                  {entry.project} {' '}{t('· page')}{' '}{entry.number}
                </span>
                <span className="shrink-0 text-[11px] text-cl-muted">{new Date(entry.mtime * 1000).toLocaleString()}</span>
              </button>
            ))
          )}
        </div>
      )}
      {shown === 'spec' && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-end gap-1.5">
            <label className="flex min-w-0 flex-1 flex-col gap-0.5">
              <Label>{t('Folder with spec files')}</Label>
              <input
                type="text"
                value={folder}
                spellCheck={false}
                placeholder="C:\Users\you\comic\specs"
                onChange={(event) => setFolder(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void listSpecs()
                }}
                className={FIELD}
              />
            </label>
            <Button onClick={() => void listSpecs()}>{t('List')}</Button>
          </div>
          {problem && <p className="text-[11px] text-cl-danger">{problem}</p>}
          {specs && (
            <div className="flex max-h-64 flex-col overflow-y-auto rounded border border-cl-border">
              {specs.length === 0 && <p className="p-2 text-[11px] text-cl-muted">{t('No .txt files in this folder.')}</p>}
              {specs.map((entry) =>
                entry.error ? (
                  <p key={entry.path} className="px-2 py-1 text-[11px] text-cl-danger" title={entry.error}>
                    {entry.file}: {entry.error}
                  </p>
                ) : (
                  <button key={`${entry.path}#${entry.page}`} type="button" className={row} onClick={() => void store.openSpec(entry.path, entry.page)}>
                    <span className="truncate">{entry.file}</span>
                    <span className="shrink-0 text-[11px] text-cl-muted">{t('PAGE')}{' '}{entry.page}</span>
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

/** The images put aside for the page: a click puts one into the picked panel (or the first empty
 * one), a drag puts it into the panel it is dropped on. Below them, the pictures in work in the
 * tray (NyxDiffusion, handoff 16), open from the start, each numbered with the panel it is in. */
function Images() {
  const tray = useStore((state) => state.page.tray)
  const panels = useStore((state) => state.page.panels)
  const recent = useStore((state) => state.recent)
  const embedded = useStore((state) => state.embedded)
  const hasGallery = useStore((state) => (state.hostImage?.count ?? 0) > 0)
  const store = useStore.getState()
  const files = useRef<HTMLInputElement>(null)
  const [showRecent, setShowRecent] = useState(true)
  const used = new Set(Object.values(panels).map((fill) => fill.session))
  const page = useStore((state) => state.page)
  // Which panel each picture is in, numbered as the panels are on the canvas: by its path, or by
  // its name for a saved page opened again, whose panels hold copies of the pictures (sources/).
  const byPath = new Map<string, number>()
  const byName = new Map<string, number>()
  readingOrder(layoutRects(page).rects, page.gutter).forEach((id, index) => {
    const fill = panels[id]
    if (fill?.path && !byPath.has(fill.path)) byPath.set(fill.path, index + 1)
    if (fill?.name && !byName.has(fill.name)) byName.set(fill.name, index + 1)
  })
  const inPanel = (entry: { path: string; name: string }) => byPath.get(entry.path) ?? byName.get(entry.name)
  // The list is open from the start: it is loaded once, when the section comes.
  useEffect(() => {
    void useStore.getState().loadRecent()
  }, [])
  return (
    <>
      <div className="mt-1 text-[11px] uppercase tracking-wide text-cl-muted">{t('Images')}</div>
      <div className="flex flex-wrap gap-1.5">
        <Button onClick={() => files.current?.click()} title={t('Add image files; the first goes into the picked panel, the next ones into the empty panels')}>
          {t('Add files…')}</Button>
        {embedded && (
          <Button disabled={!hasGallery} onClick={() => void store.addGallery()} title={t('Every image of the last generation in txt2img or img2img')}>
            {t('From the gallery')}</Button>
        )}
        <Button
          active={showRecent}
          onClick={() => {
            if (!showRecent) void store.loadRecent()
            setShowRecent(!showRecent)
          }}
          title={t('The pictures in work')}
        >
          {t('In work')}</Button>
        <input
          ref={files}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(event) => {
            const chosen = Array.from(event.target.files ?? [])
            if (chosen.length) void store.addFiles(chosen)
            event.target.value = ''
          }}
        />
      </div>
      {tray.length > 0 ? (
        <div className="grid grid-cols-4 gap-1.5">
          {tray.map((image: PageImage) => (
            <div key={image.session} className="group relative">
              <button
                type="button"
                draggable
                title={t('{0}, {1} × {2}. Click: into the picked panel. Drag: onto a panel.', image.name, image.width, image.height)}
                onDragStart={(event) => {
                  event.dataTransfer.setData(TRAY_DRAG, JSON.stringify(image))
                  event.dataTransfer.effectAllowed = 'copy'
                }}
                onClick={() => store.putImage(image)}
                className={`${THUMB} w-full ${used.has(image.session) ? 'border-cl-accent' : 'border-cl-border hover:border-cl-muted'}`}
              >
                <img src={api.thumbUrl(image)} alt={image.name} draggable={false} className="h-full w-full object-cover" />
              </button>
              <button
                type="button"
                aria-label={t('Remove {0} from Images', image.name)}
                title={t('Remove from Images (panels keep it)')}
                onClick={() => store.removeFromTray(image.session)}
                className="absolute right-0.5 top-0.5 hidden h-4 w-4 items-center justify-center rounded-full bg-cl-bg/80 text-[11px] leading-none text-cl-text group-hover:flex"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-[11px] leading-snug text-cl-muted">
          {t('Images you add stay here for this page. Put one into a panel with a click, or drag it onto a panel.')}</p>
      )}
      {showRecent && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <Label>{t('In work: click to use, or drag onto a panel')}</Label>
            <Button variant="quiet" onClick={() => void store.loadRecent()} title={t('Look for new images')}>
              {t('Refresh')}</Button>
          </div>
          {recent === null ? (
            <p className="text-[11px] text-cl-muted">{t('Looking…')}</p>
          ) : recent.length === 0 ? (
            <p className="text-[11px] text-cl-muted">{t('Nothing in work: pick pictures on a sheet first.')}</p>
          ) : (
            <div className="grid max-h-64 grid-cols-4 gap-1.5 overflow-y-auto pr-1">
              {recent.map((entry) => {
                const number = inPanel(entry)
                return (
                  <button
                    key={entry.path}
                    type="button"
                    draggable
                    title={entry.name}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(OUTPUT_DRAG, entry.path)
                      event.dataTransfer.effectAllowed = 'copy'
                    }}
                    onClick={() => void store.openRecent(entry.path)}
                    className={`${THUMB} border-cl-border hover:border-cl-muted`}
                  >
                    <img src={api.outputThumbUrl(entry.path)} alt={entry.name} loading="lazy" draggable={false} className="h-full w-full object-cover" />
                    {number !== undefined && (
                      <span className="pointer-events-none absolute left-0.5 top-0.5 rounded bg-cl-bg/80 px-1 text-[11px] leading-4 text-cl-text" aria-label={t('In panel {0}', number)}>
                        {number}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}
    </>
  )
}

/** A template drawn small: its panels as boxes on a page. */
export function TemplateIcon({ layout }: { layout: LayoutNode }) {
  const { rects } = layoutRects({ layout, size: [32, 42], margin: 2, gutter: 2 })
  return (
    <svg viewBox="0 0 32 42" width="26" height="34" aria-hidden="true">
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

/** A number typed in, kept on Enter or when the field is left. */
function NumberField({ label, value, min, max, onCommit }: { label: string; value: number; min: number; max: number; onCommit: (value: number) => void }) {
  const [text, setText] = useState<string | null>(null)
  const commit = () => {
    if (text === null) return
    const parsed = Math.round(Number(text))
    setText(null)
    if (!Number.isNaN(parsed)) onCommit(Math.min(max, Math.max(min, parsed)))
  }
  return (
    <label className="flex min-w-0 flex-col gap-0.5">
      <Label>{label}</Label>
      <input
        type="number"
        min={min}
        max={max}
        value={text ?? String(value)}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit()
        }}
        className={FIELD}
      />
    </label>
  )
}

/** The comic page: its paper, how it is cut, the picked panel's image, and where the page is saved. */
export function PageSection() {
  const page = useStore((state) => state.page)
  const picked = useStore((state) => state.panel)
  const open = useStore((state) => state.open.page)
  const hasGeneration = useStore((state) => state.slots.generation !== null)
  const embedded = useStore((state) => state.embedded)
  const store = useStore.getState()
  const file = useRef<HTMLInputElement>(null)
  // The paper's numbers while a slider moves: the page is built when it is let go.
  const [draft, setDraft] = useState<Partial<PageDoc>>({})
  const [project, setProject] = useState<string | null>(null)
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
    <Section
      id="cl-page"
      title={t('Page')}
      summary={t('{0} {0|panel|panels} · {1} × {2}', ids.length, page.size[0], page.size[1])}
      open={open}
      onToggle={(value) => store.setOpen('page', value)}
    >
      <OpenPages />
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
            <span className="text-[11px] text-cl-muted">{draft.background ?? page.background}</span>
          </span>
        </label>
      </div>
      {page.font && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-cl-muted">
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

      <div className="mt-1 text-[11px] uppercase tracking-wide text-cl-muted">{t('Layout')}</div>
      <div className="grid grid-cols-6 gap-1">
        {TEMPLATES.map((template) => (
          <button
            key={template.id}
            type="button"
            title={t('{0}: the images stay, in reading order', template.name)}
            aria-label={template.name}
            onClick={() => store.useTemplate(template.layout)}
            className="flex h-11 items-center justify-center rounded border border-cl-border bg-cl-raised text-cl-muted hover:border-cl-muted hover:text-cl-text"
          >
            <TemplateIcon layout={template.layout} />
          </button>
        ))}
      </div>

      {/* Above the picked panel's buttons, which come and go: the images stay where they are. */}
      <Images />

      <div className="flex items-center justify-between">
        <div className="mt-1 text-[11px] uppercase tracking-wide text-cl-muted">{picked ? t('Panel {0}', number) : t('Panel')}</div>
        <Button
          variant="quiet"
          onClick={() => void store.autoPlace()}
          title={t('Place every bubble, voice box and card marked auto on the whole page. What you moved by hand stays.')}
        >
          {t('Auto-place page')}</Button>
      </div>
      {!picked && <p className="text-[11px] leading-snug text-cl-muted">{t('Click a panel on the page to pick it. Drag its image to move it, use the wheel to zoom, drag a gutter to resize.')}</p>}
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
            <Button disabled={!fill} onClick={() => store.clearPanel(picked)} title={t('Take the image out of this panel')}>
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
          <div className="grid grid-cols-2 gap-1.5">
            {embedded && (
              <Button
                disabled={!hasGeneration}
                onClick={() => store.fillPanelGeneration(picked)}
                title={hasGeneration ? t('Put the image the editor was opened with (txt2img or img2img) into this panel') : t('Open the editor from a generated image first')}
              >
                {t('Generated image')}</Button>
            )}
            <Button onClick={() => file.current?.click()} title={t('Put an image file into this panel; you can also drop one on the panel')}>
              {t('Upload…')}</Button>
            <input
              ref={file}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(event) => {
                const chosen = event.target.files?.[0]
                if (chosen) void store.fillPanelFile(picked, chosen, chosen.name)
                event.target.value = ''
              }}
            />
          </div>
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
              <p className={`text-[11px] leading-snug ${upscale !== null && upscale > UPSCALE_WARN ? 'text-cl-warning' : 'text-cl-muted'}`}>
                {fill.name}, {fill.width} × {fill.height}{t('. Upscale ×')}{upscale?.toFixed(2)}
                {upscale !== null && upscale > UPSCALE_WARN ? t(': above 1.5x the panel looks soft. Zoom out or use a larger image.') : '.'}
              </p>
            </>
          )}
        </>
      )}

      <div className="mt-1 text-[11px] uppercase tracking-wide text-cl-muted">{t('Save')}</div>
      <div className="grid grid-cols-[minmax(0,1fr)_72px] gap-2">
        <label className="flex min-w-0 flex-col gap-0.5">
          <Label>{t('Project')}</Label>
          <input
            type="text"
            value={project ?? page.project}
            spellCheck={false}
            onChange={(event) => setProject(event.target.value)}
            onBlur={() => {
              if (project !== null && project.trim() && project !== page.project) useStore.setState({ page: { ...page, project: project.trim() } })
              setProject(null)
            }}
            className={FIELD}
          />
        </label>
        <NumberField label={t('Page')} value={page.number} min={1} max={999} onCommit={(value) => useStore.setState({ page: { ...useStore.getState().page, number: value } })} />
      </div>
      <Toggle
        checked={page.debug}
        onChange={(value) => useStore.setState({ page: { ...useStore.getState().page, debug: value } })}
        label={t('Debug files (grid, crops, report.json) in _debug')}
      />
      <p className="text-[11px] leading-snug text-cl-muted">
        {t('Keep writes letter/comic-pages/')}{(project ?? page.project).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'comic'}/page_{String(page.number).padStart(2, '0')}{t('.png in the data folder, replacing a page of that number.')}</p>
    </Section>
  )
}
