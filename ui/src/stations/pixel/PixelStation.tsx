import { useEffect, useRef, useState } from 'react'

import { ToolPanel } from '@/components/ToolPanel'
import { CanvasFrame, Compared } from '@/components/CanvasFrame'
import { useCanvasView } from '@/lib/canvasView'
import { useCompare } from '@/lib/compare'
import { useHistory } from '@/lib/history'
import { api } from '@/api'
import { Choices, SliderField, SwitchField } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { sizeOf, useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { useWork } from '@/lib/work'
import { useStore } from '@/store'
import type { Picture } from '@/types'

/* Pixel art, a tool of Fix: large pixels and few colours, no model. The server
 * makes it (pixel.rs): the preview comes back at its small size, one pixel a block, and is drawn
 * large here without smoothing; Keep makes it at full size as a new version. */

export type PixelPalette = 'own' | 'pico8' | 'gameboy' | 'grey'
export interface PixelSettings {
  block: number
  colours: number
  palette: PixelPalette
  dither: boolean
  large: boolean
}
const USUAL: PixelSettings = { block: 8, colours: 16, palette: 'own', dither: false, large: true }
/** The fewest pixels the small picture may have on a side (pixel.rs LEAST_SIDE). */
const LEAST_SIDE = 8
/** The colours of the palettes that never change, as pixel.rs has them. */
const FIXED: Partial<Record<PixelPalette, string[]>> = {
  pico8: ['#000000', '#1d2b53', '#7e2553', '#008751', '#ab5236', '#5f574f', '#c2c3c7', '#fff1e8', '#ff004d', '#ffa300', '#ffec27', '#00e436', '#29adff', '#83769c', '#ff77a8', '#ffccaa'],
  gameboy: ['#0f380f', '#306230', '#8bac0f', '#9bbc0f'],
}
const greys = (count: number) =>
  Array.from({ length: count }, (_, step) => {
    const grey = Math.round((step * 255) / (count - 1)).toString(16).padStart(2, '0')
    return `#${grey}${grey}${grey}`
  })
const lightness = (colour: string) => [1, 3, 5].reduce((sum, at, i) => sum + parseInt(colour.slice(at, at + 2), 16) * [0.299, 0.587, 0.114][i], 0)

/** The colours a preview is made of, dark to light: the picture's own palette as it came out. */
async function coloursOf(blob: Blob): Promise<string[]> {
  const image = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  const context = canvas.getContext('2d')
  if (!context) return []
  context.drawImage(image, 0, 0)
  image.close()
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
  const seen = new Set<number>()
  for (let at = 0; at < data.length && seen.size <= 256; at += 4) seen.add((data[at] << 16) | (data[at + 1] << 8) | data[at + 2])
  return [...seen].map((colour) => `#${colour.toString(16).padStart(6, '0')}`).sort((a, b) => lightness(a) - lightness(b))
}

/** A palette as a row of its colours. */
function Swatches({ colours }: { colours: string[] }) {
  return (
    <span aria-hidden data-swatches={colours.length} className="flex h-3 w-full overflow-hidden rounded-sm bg-sunken">
      {colours.map((colour) => (
        <span key={colour} className="h-full flex-1" style={{ backgroundColor: colour }} />
      ))}
    </span>
  )
}
const COMIC_PAGE = t('A comic page is made pixel art panel by panel: change its pictures, then open the page again.')

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))

function Refusal({ picture, words }: { picture: Picture | undefined; words: string }) {
  useToolBar({ seed: String(picture?.params.seed ?? ''), size: useVersionSize(picture, picture?.final), keep: () => undefined, canKeep: false, close: () => useStore.getState().closeFix() })
  return <p className="m-auto max-w-md text-center text-sm text-muted-foreground">{words}</p>
}

export function PixelStation() {
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  if (!fixing || !picture) return <Refusal picture={picture} words={t('Pick a picture and send it here from the tray.')} />
  if (picture.params.page) return <Refusal picture={picture} words={COMIC_PAGE} />
  return <Pixelating key={`${picture.id}|${picture.final || picture.id}`} picture={picture} />
}

function Pixelating({ picture }: { picture: Picture }) {
  const source = picture.final || picture.id
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [settings, setSettings] = useWork<PixelSettings>('pixel.settings', source, USUAL)
  const [preview, setPreview] = useState('')
  const [working, setWorking] = useState(false)
  // The picture's own colours, as the last preview with them came out.
  const [own, setOwn] = useState<string[]>([])
  const made = useRef('')

  useEffect(() => {
    const loading = new Image()
    loading.onload = () => setSize({ width: loading.naturalWidth, height: loading.naturalHeight })
    loading.src = api.imageUrl(source, 'full')
    return () => {
      loading.onload = null
    }
  }, [source])

  const small = size ? { width: Math.floor(size.width / settings.block), height: Math.floor(size.height / settings.block) } : null
  const tooSmall = !!small && (small.width < LEAST_SIDE || small.height < LEAST_SIDE)
  const result = small ? (settings.large ? { width: small.width * settings.block, height: small.height * settings.block } : small) : null

  // The preview, asked again a moment after the settings stop changing.
  useEffect(() => {
    if (!size || tooSmall) return
    const control = new AbortController()
    const timer = window.setTimeout(async () => {
      setWorking(true)
      try {
        const blob = await api.pixelPreview(picture.id, source, settings, control.signal)
        const url = URL.createObjectURL(blob)
        if (settings.palette === 'own') void coloursOf(blob).then((colours) => !control.signal.aborted && setOwn(colours), () => undefined)
        if (made.current) URL.revokeObjectURL(made.current)
        made.current = url
        setPreview(url)
      } catch (error) {
        if (!control.signal.aborted) useStore.setState({ error: said(error) })
      } finally {
        if (!control.signal.aborted) setWorking(false)
      }
    }, 200)
    return () => {
      window.clearTimeout(timer)
      control.abort()
    }
  }, [size, tooSmall, picture.id, source, settings.block, settings.colours, settings.palette, settings.dither])
  useEffect(() => () => {
    if (made.current) URL.revokeObjectURL(made.current)
  }, [])

  const change = (next: Partial<PixelSettings>) => setSettings((now) => ({ ...now, ...next }))

  // ---- the room and the picture drawn: the small picture drawn at the picture's size
  const drawn = small && small.width > 0 ? { width: small.width * settings.block, height: small.height * settings.block } : size
  // ---- keep
  const canKeep = !!size && !tooSmall
  const keep = async () => {
    if (!canKeep) return
    try {
      const { tray } = await api.pixelKeep(picture.id, source, settings)
      useStore.setState({ tray, error: '', unkept: '', kept: useStore.getState().kept + 1, notice: t('Kept.') })
    } catch (error) {
      useStore.setState({ error: said(error) })
    }
  }
  const history = useHistory(settings, setSettings, { of: source })
  useUnkept(t('Pixel art has unsaved changes'), canKeep && settings !== USUAL ? JSON.stringify(settings) : '')
  useToolBar({
    seed: String(picture.params.seed ?? ''),
    size: result ? `${result.width} × ${result.height}` : sizeOf(picture),
    undo: history.undo,
    redo: history.redo,
    canUndo: history.canUndo,
    canRedo: history.canRedo,
    keep: () => void keep(),
    canKeep,
    keepHint: t('Keep this: it takes the place of this picture in the tray'),
    close: () => useStore.getState().closeFix(),
  })

  const sizes = (one: { width: number; height: number } | null) => (one ? t('{0} × {1}', one.width, one.height) : '')
  const palettes: { value: PixelPalette; label: string; hint: string; colours: string[] }[] = [
    { value: 'own', label: t('Its own'), hint: t('Most common colours in the picture'), colours: own },
    { value: 'pico8', label: 'PICO-8', hint: t('The sixteen colours of the PICO-8 fantasy console'), colours: FIXED.pico8! },
    { value: 'gameboy', label: 'Game Boy', hint: t('The four greens of the first Game Boy'), colours: FIXED.gameboy! },
    { value: 'grey', label: t('Greys'), hint: t('Greys from black to white'), colours: greys(settings.colours) },
  ]

  const compare = useCompare(!!preview && !tooSmall)
  const view = useCanvasView(tooSmall ? null : drawn, { columns: compare.columns, grab: true })
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <CanvasFrame view={view} size={size} compare={compare} className="cursor-grab">
        {tooSmall ? (
          <p className="max-w-sm text-center text-sm text-muted-foreground">{t('Blocks that large leave too small a picture: take smaller blocks.')}</p>
        ) : size ? (
          // The original at the same scale: its edge past the last whole block is cut off.
          <Compared view={view} compare={compare} before={api.imageUrl(source, 'full')} after={preview || null} pixelated
            beforeBox={{ left: 0, top: 0, ...size }} alt={{ before: t('The picture as it was'), after: t('The picture as pixel art') }} />
        ) : (
          <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
        )}
        {working && <span role="status" className="absolute right-2 top-2 rounded bg-card/80 px-1.5 py-0.5 text-2xs text-muted-foreground">{t('Working…')}</span>}
      </CanvasFrame>
      <ToolPanel className="gap-4 overflow-y-auto px-3.5 py-3">
        <SliderField
          label={t('Pixel size')}
          hint={t('How many pixels of the picture make one large pixel.')}
          value={settings.block}
          min={1}
          max={32}
          step={1}
          format={(value) => t('{0} px', value)}
          onChange={(block) => change({ block })}
        />
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Colours')}</h3>
          <Choices label={t('Colours')} value={settings.palette} onValueChange={(palette) => change({ palette })}
            items={palettes.map(({ colours, ...one }) => ({ ...one, below: colours.length > 0 && <Swatches colours={colours} /> }))} />
          {(settings.palette === 'own' || settings.palette === 'grey') && (
            <SliderField
              label={t('How many colours')}
              value={settings.colours}
              min={2}
              max={64}
              step={1}
              onChange={(colours) => change({ colours })}
            />
          )}
          <SwitchField
            label={t('Dither')}
            hint={t('A fine pattern of two colours where a colour falls between them, so gradients stay smooth')}
            checked={settings.dither}
            onChange={(dither) => change({ dither })}
          />
        </section>
        <section data-pixel-size={sizes(result)} className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Size kept')}</h3>
          <Choices
            label={t('Size kept')}
            value={settings.large ? 'large' : 'small'}
            onValueChange={(value) => change({ large: value === 'large' })}
            items={[
              { value: 'large', label: t('As large as the picture'), hint: t('Each large pixel drawn as a block, for showing'), aside: sizes(small && { width: small.width * settings.block, height: small.height * settings.block }) },
              { value: 'small', label: t('One pixel each'), hint: t('The small picture itself, for a game or a sprite editor'), aside: sizes(small) },
            ]}
          />
        </section>
      </ToolPanel>
    </div>
  )
}
