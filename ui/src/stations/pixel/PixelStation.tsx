import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { SizeChip } from '@/components/ui/size-chip'
import { crisp, fitScale } from '@/lib/fit'
import { api } from '@/api'
import { SliderField, SwitchField, ToggleGroup } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { sizeOf, useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { useStore } from '@/store'
import type { Picture } from '@/types'
import { useHoldKey } from '@/lib/holdKey'

/* Pixel art, a tool of Fix (ROADMAP 369): large pixels and few colours, no model. The server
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
  const [settings, setSettings] = useState<PixelSettings>(USUAL)
  const [preview, setPreview] = useState('')
  const [working, setWorking] = useState(false)
  const [comparing, setComparing] = useState(false)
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
  const area = useRef<HTMLDivElement | null>(null)
  const [room, setRoom] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = area.current
    if (!element) return
    const observer = new ResizeObserver(() => setRoom({ width: element.clientWidth - 32, height: element.clientHeight - 32 }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const drawn = small && small.width > 0 ? { width: small.width * settings.block, height: small.height * settings.block } : size
  const scale = drawn ? fitScale(room.width, room.height, drawn.width, drawn.height) : 0
  const shown = drawn ? { width: Math.max(1, Math.round(drawn.width * scale)), height: Math.max(1, Math.round(drawn.height * scale)) } : { width: 0, height: 0 }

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
  useUnkept(t('Pixel art has changes you have not kept'), canKeep ? JSON.stringify(settings) : '')
  useToolBar({
    seed: String(picture.params.seed ?? ''),
    size: result ? `${result.width} × ${result.height}` : sizeOf(picture),
    keep: () => void keep(),
    canKeep,
    keepHint: t('Keep this: it takes the place of this picture in the tray'),
    close: () => useStore.getState().closeFix(),
  })

  const palettes: { value: PixelPalette; label: string; hint: string }[] = [
    { value: 'own', label: t('Its own'), hint: t('The colours the picture has most of') },
    { value: 'pico8', label: 'PICO-8', hint: t('The sixteen colours of the PICO-8 fantasy console') },
    { value: 'gameboy', label: 'Game Boy', hint: t('The four greens of the first Game Boy') },
    { value: 'grey', label: t('Greys'), hint: t('Greys from black to white') },
  ]

  useHoldKey(setComparing, !!preview && !tooSmall)
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div ref={area} className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center bg-canvas p-4">
        {size && shown.width > 0 ? (
          tooSmall ? (
            <p className="max-w-sm text-center text-sm text-muted-foreground">{t('Blocks that large leave too small a picture: take smaller blocks.')}</p>
          ) : (
            <div className="relative shrink-0 overflow-hidden" style={{ width: shown.width, height: shown.height }} data-pixel-shown>
              {comparing || !preview ? (
                // The picture as it was, at the same scale: its edge past the last whole block is cut off.
                <img src={api.imageUrl(source, 'full')} alt={t('The picture as it was')} className="absolute left-0 top-0 max-w-none" style={{ width: size.width * scale, height: size.height * scale, imageRendering: crisp(scale) }} />
              ) : (
                <img src={preview} alt={t('The picture as pixel art')} className="absolute inset-0 h-full w-full" style={{ imageRendering: 'pixelated' }} />
              )}
              {working && <span className="absolute right-2 top-2 rounded bg-card/80 px-1.5 py-0.5 text-[11px] text-muted-foreground">{t('Working…')}</span>}
            </div>
          )
        ) : (
          <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
        )}
        {drawn && !tooSmall && <SizeChip width={drawn.width} height={drawn.height} scale={scale} className="absolute bottom-3 right-3" />}
      </div>
      <aside className="scroll-thin flex w-[320px] shrink-0 flex-col gap-4 overflow-y-auto border-l bg-card px-3.5 py-3">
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
          <ToggleGroup value={settings.palette} onValueChange={(palette) => change({ palette })} items={palettes} className="self-start" />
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
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('Size kept')}</h3>
          <ToggleGroup
            value={settings.large ? 'large' : 'small'}
            onValueChange={(value) => change({ large: value === 'large' })}
            items={[
              { value: 'large', label: t('As large as the picture'), hint: t('Each large pixel drawn as a block, for showing') },
              { value: 'small', label: t('One pixel each'), hint: t('The small picture itself, for a game or a sprite editor') },
            ]}
            className="self-start"
          />
          {result && !tooSmall && (
            <p className="text-[11px] text-muted-foreground" data-pixel-size>
              {t('{0} × {1} px', result.width, result.height)}</p>
          )}
        </section>
        <button
          type="button"
          className="inline-flex h-8 items-center self-start rounded-md border border-input px-2.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground"
          disabled={!preview || tooSmall}
          title={t('Or hold the \\ key')}
          onPointerDown={() => setComparing(true)}
          onPointerUp={() => setComparing(false)}
          onPointerLeave={() => setComparing(false)}
        >
          {t('Hold to see the picture')}</button>
      </aside>
    </div>
  )
}
