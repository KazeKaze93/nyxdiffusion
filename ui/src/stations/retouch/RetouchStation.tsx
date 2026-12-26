import { useState } from 'react'
import { Eraser, Paintbrush } from 'lucide-react'

import { api } from '@/api'
import { CanvasFrame, Compared } from '@/components/CanvasFrame'
import { MOST_POINTS, MOST_STROKES, StrokeLayer, type PaintedLine } from '@/components/StrokeLayer'
import { ToolPanel } from '@/components/ToolPanel'
import { Button } from '@/components/ui/button'
import { SliderField, ToggleGroup } from '@/components/ui/controls'
import { useCanvasView } from '@/lib/canvasView'
import { useCompare } from '@/lib/compare'
import { useHistory } from '@/lib/history'
import { t } from '@/lib/i18n'
import { useLivePreview } from '@/lib/livePreview'
import { usePictureSize } from '@/lib/pictureSize'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { useWork } from '@/lib/work'
import { useStore } from '@/store'
import type { Picture } from '@/types'

/* Retouch, a tool of Fix: frequency separation by hand, with no model. The server
 * splits the picture into its tones and its texture (retouch.rs) and each brush changes one of the
 * two: a spot goes, tones are evened out, texture is smoothed. Keep makes a new version. */

type How = 'spot' | 'tone' | 'texture'
export type RetouchStroke = PaintedLine & { how: How; strength: number }
export interface RetouchSettings {
  strokes: RetouchStroke[]
  /** The size of what counts as texture, in thousandths of the long side. */
  detail: number
}
/** The strokes shown while the eraser is in hand, each kind in its colour. */
const PAINT: Record<How, string> = { spot: '#f97a1f', tone: '#4aa7c9', texture: '#69b45e' }

function Refusal({ picture, words }: { picture: Picture | undefined; words: string }) {
  useToolBar({ seed: String(picture?.params.seed ?? ''), size: useVersionSize(picture, picture?.final), keep: () => undefined, canKeep: false, close: () => useStore.getState().closeFix() })
  return <p className="m-auto max-w-md text-center text-sm text-muted-foreground">{words}</p>
}

export function RetouchStation() {
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  if (!fixing || !picture) return <Refusal picture={picture} words={t('Pick a picture and send it here from the tray.')} />
  if (picture.params.page) return <Refusal picture={picture} words={t('A comic page is retouched panel by panel: change its pictures, then open the page again.')} />
  return <Retouching key={`${picture.id}|${picture.final || picture.id}`} picture={picture} />
}

function Retouching({ picture }: { picture: Picture }) {
  const source = picture.final || picture.id
  const size = usePictureSize(source)
  const [settings, setSettings] = useWork<RetouchSettings>('retouch.settings', source, { strokes: [], detail: 4 })
  const { strokes } = settings
  const [how, setHow] = useState<How>('spot')
  // Each brush keeps its own size and strength: a spot is small, a cheek is not.
  const [brushes, setBrushes] = useState<Record<How, { size: number; strength: number }>>({
    spot: { size: 0.012, strength: 100 }, tone: { size: 0.04, strength: 60 }, texture: { size: 0.03, strength: 60 },
  })
  const brush = brushes[how]
  const setBrush = (next: Partial<{ size: number; strength: number }>) => setBrushes((now) => ({ ...now, [how]: { ...now[how], ...next } }))
  const [erase, setErase] = useState(false)
  const full = strokes.length >= MOST_STROKES || strokes.reduce((sum, one) => sum + one.points.length, 0) >= MOST_POINTS

  const { preview, working } = useLivePreview(strokes.length ? settings : null, (asked, signal) => api.retouchPreview(picture.id, source, asked, signal))
  const canKeep = !!preview && strokes.length > 0 && !working
  const keep = async () => {
    if (!canKeep) return
    try {
      const { tray } = await api.retouchKeep(picture.id, source, settings)
      useStore.setState({ tray, error: '', unkept: '', kept: useStore.getState().kept + 1, notice: t('Kept.') })
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    }
  }
  const history = useHistory(settings, setSettings, { of: source })
  useUnkept(t('Retouch has unsaved changes'), strokes.length ? JSON.stringify(settings) : '')
  useToolBar({
    seed: String(picture.params.seed ?? ''),
    size: useVersionSize(picture, picture?.final),
    undo: history.undo,
    redo: history.redo,
    canUndo: history.canUndo,
    canRedo: history.canRedo,
    keep: () => void keep(),
    canKeep,
    keepHint: t('Keep this: it takes the place of this picture in the tray'),
    close: () => useStore.getState().closeFix(),
  })

  const compare = useCompare(!!preview)
  const view = useCanvasView(size, { columns: compare.columns })
  const does: Record<How, string> = {
    spot: t('Paint over a blemish, a stray hair or a speck: it goes, and the skin round it takes its place.'),
    tone: t('Paint over blotches and uneven colour: they are evened out, the skin keeps its texture.'),
    texture: t('Paint over rough or noisy places: the grain is smoothed, colours and drawn lines stay.'),
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <CanvasFrame view={view} size={size} compare={compare}
        hint={full ? t('Stroke limit reached: undo one to paint more.') : erase ? t('Click a stroke to take it away.') : does[how]}>
        {size ? (
          <Compared view={view} compare={compare} before={api.imageUrl(source, 'full')} after={preview || null}
            alt={{ before: t('The picture as it was'), after: t('The picture retouched') }}>
            <StrokeLayer
              label={t('Paint here')}
              size={size}
              lines={erase || (strokes.length > 0 && !preview) ? strokes.map((line) => ({ line, paint: PAINT[line.how] })) : []}
              paint={PAINT[how]}
              brush={brush.size}
              erase={erase}
              full={full}
              onStroke={(line) => setSettings((now) => ({ ...now, strokes: [...now.strokes, { ...line, how, strength: brush.strength }] }))}
              onErase={(index) => setSettings((now) => ({ ...now, strokes: now.strokes.filter((_, at) => at !== index) }))}
            />
          </Compared>
        ) : (
          <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
        )}
        {working && <span role="status" className="absolute right-2 top-2 rounded bg-card/80 px-1.5 py-0.5 text-2xs text-muted-foreground">{t('Working…')}</span>}
      </CanvasFrame>
      <ToolPanel className="gap-4 overflow-y-auto px-3.5 py-3">
        <ToggleGroup label={t('What to retouch')} columns={3} value={how} onValueChange={(next) => { setHow(next); setErase(false) }}
          items={[
            { value: 'spot', label: t('Spots'), hint: does.spot },
            { value: 'tone', label: t('Tones'), hint: does.tone },
            { value: 'texture', label: t('Texture'), hint: does.texture },
          ]} />
        <ToggleGroup label={t('Tool in hand')} columns={2} value={erase ? 'erase' : 'paint'} onValueChange={(next) => setErase(next === 'erase')}
          items={[
            { value: 'paint', label: <span className="flex items-center justify-center gap-1.5"><Paintbrush className="size-3.5" aria-hidden />{t('Brush')}</span> },
            { value: 'erase', label: <span className="flex items-center justify-center gap-1.5"><Eraser className="size-3.5" aria-hidden />{t('Eraser')}</span> },
          ]} />
        <SliderField label={t('Brush size')} value={Math.round(brush.size * 1000)} min={2} max={150} step={1} onChange={(value) => setBrush({ size: value / 1000 })} />
        <SliderField label={t('Strength')} hint={t('For the strokes painted from now on')} value={brush.strength} min={5} max={100} step={5} format={(value) => `${value}%`} onChange={(strength) => setBrush({ strength })} />
        <SliderField label={t('Texture size')} hint={t('What counts as texture: low, only fine grain; high, pores and folds too. It changes all the strokes.')}
          value={settings.detail} usual={4} min={1} max={20} step={1} onChange={(detail) => setSettings((now) => ({ ...now, detail }))} />
        <Button variant="outline" disabled={!strokes.length} onClick={() => setSettings((now) => ({ ...now, strokes: [] }))}>{t('Clear the strokes')}</Button>
      </ToolPanel>
    </div>
  )
}
