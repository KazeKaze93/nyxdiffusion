import { useRef, useState } from 'react'
import { Select } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { shortName } from '@/lib/loras'
import { lackedParts, modelOf, useStore } from '@/store'
import type { CheckpointDefaults } from '@/types'

/* A model no family here is of, which ComfyUI's core knows (nyxdiffusion/others.py): what works with it,
 * and the text encoders and the VAE it is loaded with, found by what the core says or chosen by hand. */

const MOST_ENCODERS = 4

/** What a model is that draws no pictures from words, as the engine names it. */
const WHAT: Record<string, string> = {
  'a model that reads a picture': t('reads a picture, for other tools'),
  'an upscaler': t('enlarges pictures'),
  'an inpainting model': t('only paints into a picture'),
  'a model that edits a picture': t('only edits a picture'),
  'a model that draws in layers': t('draws in layers'),
  'a refiner': t('only refines a picture'),
  'a sound model': t('makes sound'),
  'a 3D model': t('makes 3D models'),
  'a video model': t('makes video'),
  'a model in several stages': t('draws in several stages'),
}

export function OtherModelPart() {
  const options = useStore((state) => state.options)
  const model = useStore(modelOf)
  const save = useStore((state) => state.keepOwnSettings)
  // What was chosen and is not kept yet: shown at once, and the next choice goes on from it.
  const [asked, setAsked] = useState<{ model: string; own: CheckpointDefaults } | null>(null)
  const last = useRef<Promise<unknown>>(Promise.resolve())
  const about = options?.otherModels?.[model]
  if (!options || !about || about.what) return null
  const own = asked?.model === model ? asked.own : options.checkpointDefaults?.[model]
  const chosen = own?.encoders ?? []
  const found = about.encoders ?? []
  const inFile = (part: string) => !!about.inside?.includes(part)
  const keep = (change: Pick<CheckpointDefaults, 'encoders' | 'vae'>) => {
    const next = { model, own: { ...own, ...change } }
    setAsked(next)
    last.current = last.current.then(() => save(model, next.own, t('Kept for {0}.', shortName(model)))).then(() => setAsked((now) => (now === next ? null : now)))
  }
  const choose = (index: number, name: string) => {
    const next = [...chosen]
    if (name) next[index] = name
    else next.splice(index, 1)
    keep({ encoders: next })
  }
  const byItself = (part: string, names: string) => (inFile(part) ? t('The one in the file') : names ? t('Found: {0}', names) : t('None found'))
  const files = (options.textEncoders ?? []).map((name) => ({ value: name, label: name }))
  const rows = Math.min(MOST_ENCODERS, chosen.length + 1)
  const lacks = lackedParts(about)
  return (
    <div data-other-model className="flex flex-col gap-1.5">
      <p className="text-xs leading-snug text-muted-foreground">
        {t('ComfyUI knows this model as {0}, but it was not tried here. It makes pictures from a prompt, and Hires fix goes over them. The other tools are off. Its settings are a careful start: correct them and keep them below.', about.called)}
      </p>
      {lacks && <p role="alert" className="text-xs leading-snug text-warning">{t('It lacks {0}. Put the file into its folder, or choose one here.', lacks)}</p>}
      {Array.from({ length: rows }, (_, index) => (
        <label key={index} className="flex min-w-0 flex-col gap-1">
          <span className="text-xs text-muted-foreground">{index ? t('Text encoder {0}', index + 1) : t('Text encoder')}</span>
          <Select
            label={index ? t('Text encoder {0}', index + 1) : t('Text encoder')}
            value={chosen[index] ?? ''}
            onValueChange={(name) => choose(index, name)}
            items={[{ value: '', label: index ? t('None') : byItself('clip', chosen.length ? '' : found.join(' + ')) }, ...files.filter((file) => file.value === chosen[index] || !chosen.includes(file.value))]}
          />
        </label>
      ))}
      <label className="flex min-w-0 flex-col gap-1">
        <span className="text-xs text-muted-foreground">VAE</span>
        <Select
          label="VAE"
          value={own?.vae ?? ''}
          onValueChange={(name) => keep({ vae: name || undefined })}
          items={[{ value: '', label: byItself('vae', own?.vae ? '' : (about.vae ?? '')) }, ...(options.vaes ?? []).map((name) => ({ value: name, label: name }))]}
        />
      </label>
    </div>
  )
}

/** The files of the folders of models that make no picture from words, each named as what it is. */
export function NotForPictures() {
  const others = useStore((state) => state.options?.otherModels)
  const named = Object.entries(others ?? {}).filter(([, about]) => about.what)
  if (!named.length) return null
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">{t('{0} {0|model is|models are} not for this list', named.length)}</summary>
      <ul className="mt-1 flex flex-col gap-0.5">
        {named.map(([name, about]) => (
          <li key={name} className="break-words">{`${shortName(name)}: ${WHAT[about.what] ?? about.what}`}</li>
        ))}
      </ul>
    </details>
  )
}
