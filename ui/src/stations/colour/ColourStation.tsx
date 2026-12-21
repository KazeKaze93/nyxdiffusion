import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { SizeChip } from '@/components/ui/size-chip'
import { crisp, fitScale } from '@/lib/fit'
import { api } from '@/api'
import { Select, SliderField } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { useToolBar, useVersionSize } from '@/lib/toolbar'
import { useUnkept } from '@/lib/unkept'
import { useStore } from '@/store'
import type { Picture } from '@/types'
import { useHoldKey } from '@/lib/holdKey'

/* Colour, a tool of Fix (ROADMAP 369): a black and white photo coloured by DDColor. The engine
 * colours it once (nyxdiffusion/colour.py); the server keeps that and mixes it with the photo by
 * the strength (colour.rs), so moving the strength is quick. Keep makes a new version. */

export interface ColourSettings {
  model: string
  strength: number
}
const COMIC_PAGE = t('A comic page is coloured panel by panel: change its pictures, then open the page again.')
const NO_MODEL = t('There is no colouring model on disk: put a DDColor file (ddcolor_modelscope.pth) in the models\' colorization folder.')

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
/** A file's name as the list shows it: without its ending. */
const named = (file: string) => file.replace(/\.(pth|pt|safetensors)$/i, '')

function Refusal({ picture, words }: { picture: Picture | undefined; words: string }) {
  useToolBar({ seed: String(picture?.params.seed ?? ''), size: useVersionSize(picture, picture?.final), keep: () => undefined, canKeep: false, close: () => useStore.getState().closeFix() })
  return <p className="m-auto max-w-md text-center text-sm text-muted-foreground">{words}</p>
}

export function ColourStation() {
  const fixing = useStore((state) => state.fixing)
  const picture = useStore((state) => state.tray.find((entry) => entry.id === state.fixing))
  const models = useStore((state) => state.options?.colour_models)
  if (!fixing || !picture) return <Refusal picture={picture} words={t('Pick a picture and send it here from the tray.')} />
  if (picture.params.page) return <Refusal picture={picture} words={COMIC_PAGE} />
  if (!models?.length) return <Refusal picture={picture} words={NO_MODEL} />
  return <Colouring key={`${picture.id}|${picture.final || picture.id}`} picture={picture} models={models} />
}

function Colouring({ picture, models }: { picture: Picture; models: string[] }) {
  const source = picture.final || picture.id
  const [settings, setSettings] = useState<ColourSettings>({ model: models[0], strength: 1 })
  const [preview, setPreview] = useState('')
  const [working, setWorking] = useState(false)
  const [comparing, setComparing] = useState(false)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const made = useRef('')

  useEffect(() => {
    const loading = new Image()
    loading.onload = () => setSize({ width: loading.naturalWidth, height: loading.naturalHeight })
    loading.src = api.imageUrl(source, 'full')
    return () => {
      loading.onload = null
    }
  }, [source])

  // The preview, asked again a moment after the settings stop changing: the first one runs the
  // model, the rest only mix.
  useEffect(() => {
    const control = new AbortController()
    const timer = window.setTimeout(async () => {
      setWorking(true)
      try {
        const blob = await api.colourPreview(picture.id, source, settings, control.signal)
        const url = URL.createObjectURL(blob)
        if (made.current) URL.revokeObjectURL(made.current)
        made.current = url
        setPreview(url)
      } catch (error) {
        if (!control.signal.aborted) useStore.setState({ error: said(error) })
      } finally {
        if (!control.signal.aborted) setWorking(false)
      }
    }, 150)
    return () => {
      window.clearTimeout(timer)
      control.abort()
    }
  }, [picture.id, source, settings.model, settings.strength])
  useEffect(() => () => {
    if (made.current) URL.revokeObjectURL(made.current)
  }, [])

  const change = (next: Partial<ColourSettings>) => setSettings((now) => ({ ...now, ...next }))

  const area = useRef<HTMLDivElement | null>(null)
  const [room, setRoom] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = area.current
    if (!element) return
    const observer = new ResizeObserver(() => setRoom({ width: element.clientWidth - 32, height: element.clientHeight - 32 }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const scale = size ? fitScale(room.width, room.height, size.width, size.height) : 0
  const shown = size ? { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) } : { width: 0, height: 0 }

  const canKeep = !!preview
  const keep = async () => {
    if (!canKeep) return
    try {
      const { tray } = await api.colourKeep(picture.id, source, settings)
      useStore.setState({ tray, error: '', unkept: '', kept: useStore.getState().kept + 1, notice: t('Kept.') })
    } catch (error) {
      useStore.setState({ error: said(error) })
    }
  }
  useUnkept(t('Colour has changes you have not kept'), canKeep ? JSON.stringify(settings) : '')
  useToolBar({
    seed: String(picture.params.seed ?? ''),
    size: useVersionSize(picture, picture?.final),
    keep: () => void keep(),
    canKeep,
    keepHint: t('Keep this: it takes the place of this picture in the tray'),
    close: () => useStore.getState().closeFix(),
  })

  useHoldKey(setComparing, !!preview)
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div ref={area} className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center bg-canvas p-4">
        {size && shown.width > 0 ? (
          <div className="relative shrink-0 overflow-hidden" style={{ width: shown.width, height: shown.height }} data-colour-shown>
            <img
              src={comparing || !preview ? api.imageUrl(source, 'full') : preview}
              alt={comparing || !preview ? t('The picture as it was') : t('The picture coloured')}
              className="absolute inset-0 h-full w-full"
              style={{ imageRendering: crisp(scale) }}
            />
            {working && <span className="absolute right-2 top-2 rounded bg-card/80 px-1.5 py-0.5 text-[11px] text-muted-foreground">{t('Working…')}</span>}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t('Opening the picture…')}</p>
        )}
        {size && <SizeChip width={size.width} height={size.height} scale={scale} className="absolute bottom-3 right-3" />}
      </div>
      <aside className="scroll-thin flex w-[320px] shrink-0 flex-col gap-4 overflow-y-auto border-l bg-card px-3.5 py-3">
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t('A black and white photo coloured by a model that guesses the colours: skin, sky, leaves and the rest. It keeps the photo\'s own light and shade.')}</p>
        {models.length > 1 && (
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold">{t('Model')}</span>
            <Select label={t('Model')} value={settings.model} options={models} renderOption={named} onValueChange={(model) => change({ model })} />
          </label>
        )}
        <SliderField
          label={t('Strength')}
          hint={t('How strong the colours are: 0 leaves the photo as it was, past 100% they are brighter than the model made them.')}
          value={Math.round(settings.strength * 100)}
          min={0}
          max={150}
          step={5}
          format={(value) => `${value}%`}
          onChange={(value) => change({ strength: value / 100 })}
        />
        <button
          type="button"
          className="inline-flex h-8 items-center self-start rounded-md border border-input px-2.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground"
          disabled={!preview}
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
