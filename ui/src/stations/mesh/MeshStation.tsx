import { useCallback, useEffect, useState } from 'react'
import { Dialog } from 'radix-ui'
import { Box, X } from 'lucide-react'
import { api } from '@/api'
import { jobLine } from '@/components/Shell'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, SliderField, SwitchField } from '@/components/ui/controls'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'
import type { MeshOptions, Picture, Sheet } from '@/types'

// The viewer is in the page's one bundle: a chunk loaded later would import the bundle again
// under the address without the ?v= the page is loaded with (web.ui_html), a second React.
import { MeshViewer } from './MeshViewer'

const FORM_KEY = 'nyxdiffusion.mesh.form'
const FACES = [50000, 100000, 200000, 500000, 0]

interface Form {
  model: string
  detail: number
  faces: number
  cut: boolean
  texture: boolean
  refine: number
  count: number
  seed: number
}

function startForm(shapes: MeshOptions): Form {
  const model = shapes.models[0]
  const defaults = shapes.families[model.family].defaults
  const usual: Form = { model: model.name, detail: defaults.detail, faces: defaults.faces, cut: true, texture: true, refine: 0, count: 1, seed: -1 }
  try {
    const kept = JSON.parse(localStorage.getItem(FORM_KEY) || 'null') as Partial<Form> | null
    const merged = { ...usual, ...(kept ?? {}) }
    if (!shapes.models.some((one) => one.name === merged.model)) merged.model = usual.model
    return merged
  } catch {
    return usual
  }
}

/** A detail of a family in words, by where it stands from the family's usual one. */
function detailWord(details: number[], usual: number, detail: number) {
  const step = details.indexOf(detail) - details.indexOf(usual)
  return step < 0 ? t('Rough') : step === 0 ? t('Normal') : step === 1 ? t('Fine') : t('Finest')
}
/** A stage of Direct3D-V3 in words: how much finer the shape is made. */
const refineWord = (stage: number) =>
  stage === 0 ? t('Off') : stage <= 512 ? t('A little') : stage <= 1024 ? t('More') : t('The most')

const facesWord = (faces: number) => (faces ? t('Up to {0}', faces.toLocaleString()) : t('All of them'))

/** A 3D model of a sheet: the picture of it; opened, the model itself. */
function ShapeTile({ shape, onOpen }: { shape: Picture; onOpen: () => void }) {
  return (
    <button
      type="button"
      data-shape={shape.id}
      onClick={onOpen}
      aria-label={t('3D model of seed {0}', String(shape.params.seed ?? ''))}
      className="group relative aspect-square overflow-hidden rounded-md border bg-muted outline-none hover:ring-2 hover:ring-ring/60 focus-visible:ring-2 focus-visible:ring-ring/60"
    >
      <img src={api.imageUrl(shape.id, 'thumb')} alt="" className="size-full object-cover" />
      <span className="absolute bottom-1 left-1 rounded bg-background/80 px-1.5 py-0.5 text-[11px] tabular-nums">
        {t('seed')} {shape.params.seed} · {t('{0} faces', (shape.mesh?.faces ?? 0).toLocaleString())}
      </span>
    </button>
  )
}

/** A 3D model shown to be turned and looked at, beside the picture it was made from. */
function Viewer({ shape, onClose }: { shape: Picture; onClose: () => void }) {
  const from = String(shape.params.image ?? '')
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 flex h-[88vh] w-[1100px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-lg border bg-card p-4 shadow-lg outline-none"
        >
          <div className="flex items-center gap-2">
            <Dialog.Title className="flex-1 text-[15px] font-bold">{t('3D model of seed {0}', String(shape.params.seed ?? ''))}</Dialog.Title>
            <a
              href={api.meshUrl(shape.id)}
              download={`model-${shape.params.seed ?? ''}.glb`}
              className="inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              {t('Save the file')}
            </a>
            <Dialog.Close aria-label={t('Close')} className="rounded p-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60">
              <X className="size-4" aria-hidden />
            </Dialog.Close>
          </div>
          <div className="flex min-h-0 flex-1 gap-3">
            <MeshViewer url={api.meshUrl(shape.id)} className="flex min-h-0 min-w-0 flex-1 flex-col" />
            {from && (
              <figure className="flex w-56 shrink-0 flex-col gap-1.5">
                <img src={api.imageUrl(from, 'thumb')} alt="" className="w-full rounded-md border object-contain" />
                <figcaption className="text-[11px] text-muted-foreground">{t('Made from this picture')}</figcaption>
              </figure>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function MeshStation() {
  const shapes = useStore((state) => state.options?.mesh)
  const tray = useStore((state) => state.tray)
  const chosen = useStore((state) => state.meshFrom)
  const jobs = useStore((state) => state.jobs)
  const { setMeshFrom, watchJobs, cancel } = useStore.getState()
  const [form, setFormState] = useState<Form | null>(() => (shapes?.models.length ? startForm(shapes) : null))
  const [sheets, setSheets] = useState<Sheet[]>([])
  const [open, setOpen] = useState<Picture | null>(null)
  const [error, setError] = useState('')
  const setForm = (changes: Partial<Form>) =>
    setFormState((was) => {
      if (!was) return was
      const next = { ...was, ...changes }
      localStorage.setItem(FORM_KEY, JSON.stringify(next))
      return next
    })
  const load = useCallback(() => {
    api.meshes().then(({ sheets }) => setSheets(sheets), (failed: Error) => setError(failed.message))
  }, [])
  const made = jobs.filter((job) => job.kind === 'mesh').map((job) => `${job.id}:${job.done}:${job.state}`).join(',')
  useEffect(() => {
    load()
  }, [load, made])

  if (!shapes || !form || shapes.models.length === 0) {
    return (
      <main className="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
        <div className="max-w-md space-y-2">
          <Box className="mx-auto size-6" aria-hidden />
          <p>{t('There is no 3D model here. Put one in the checkpoints folder and open this station again.')}</p>
          <p>{t('Made here: Hunyuan 3D 2.1, the shape of an object from one picture of it.')}</p>
        </div>
      </main>
    )
  }
  const model = shapes.models.find((one) => one.name === form.model) ?? shapes.models[0]
  const family = shapes.families[model.family]
  const detail = family.details.includes(form.detail) ? form.detail : family.defaults.detail
  const picture = tray.find((one) => one.id === chosen) ?? null
  const shapeJobs = jobs.filter((job) => job.kind === 'mesh' && (job.state === 'waiting' || job.state === 'running'))
  const now = shapeJobs.find((job) => job.state === 'running') ?? shapeJobs[0]
  const make = async () => {
    if (!picture) return
    setError('')
    try {
      await api.makeMesh({ model: model.name, image: picture.id, detail, faces: form.faces, cut: form.cut && shapes.cut,
        texture: family.texture && form.texture, refine: shapes.refines.includes(form.refine) ? form.refine : 0,
        count: form.count, seed: form.seed })
      watchJobs()
    } catch (failed) {
      setError((failed as Error).message)
    }
  }
  return (
    <div className="flex min-h-0 flex-1">
      <aside aria-label={t('The 3D model to make')} className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-background p-3">
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">{t('From the picture')}</span>
          {tray.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t('Pick a picture in the results to make a 3D model of it.')}</p>
          ) : (
            <div role="group" aria-label={t('From the picture')} className="flex flex-wrap gap-1.5">
              {tray.map((one) => (
                <button
                  key={one.id}
                  type="button"
                  aria-pressed={one.id === chosen}
                  aria-label={t('Seed {0}', String(one.params.seed ?? ''))}
                  onClick={() => setMeshFrom(one.id)}
                  className={cn('size-14 overflow-hidden rounded-[5px] border-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                    one.id === chosen ? 'border-primary' : 'border-transparent opacity-80 hover:opacity-100')}
                >
                  <img src={api.imageUrl(one.id, 'thumb')} alt="" className="size-full object-cover" />
                </button>
              ))}
            </div>
          )}
          <p className="text-[11px] text-muted-foreground">{t('Works best with one object, seen whole, on a plain background.')}</p>
        </div>
        {shapes.models.length > 1 && (
          <Field label={t('Model')}>
            <Select label={t('Model')} value={model.name} options={shapes.models.map((one) => one.name)} onValueChange={(name) => setForm({ model: name })} />
          </Field>
        )}
        {shapes.cut && (
          <SwitchField label={t('Cut out the background first')} checked={form.cut} onChange={(cut) => setForm({ cut })} />
        )}
        {family.texture && (
          <SwitchField label={t('Colours from the picture')} hint={t('Painted on as textures; off: the shape alone, sooner.')}
            checked={form.texture} onChange={(texture) => setForm({ texture })} />
        )}
        <Field label={t('Detail')} hint={t('Finer shows smaller parts and takes longer.')}>
          <Select label={t('Detail')} value={String(detail)} options={family.details.map(String)}
            renderOption={(one) => detailWord(family.details, family.defaults.detail, Number(one))}
            onValueChange={(one) => setForm({ detail: Number(one) })} />
        </Field>
        {shapes.refines.length > 0 && (
          <Field label={t('Finer shape')} hint={t('Direct3D-V3 goes over the shape again with the picture and adds small details; each step takes longer.')}>
            <Select label={t('Finer shape')} value={String(shapes.refines.includes(form.refine) ? form.refine : 0)}
              options={[0, ...shapes.refines].map(String)} renderOption={(one) => refineWord(Number(one))}
              onValueChange={(one) => setForm({ refine: Number(one) })} />
          </Field>
        )}
        <Field label={t('Faces')} hint={t('Fewer faces: a smaller file for games and the web. All faces: every detail.')}>
          <Select label={t('Faces')} value={String(form.faces)} options={FACES.map(String)} renderOption={(one) => facesWord(Number(one))}
            onValueChange={(one) => setForm({ faces: Number(one) })} />
        </Field>
        <SliderField label={t('3D models')} value={form.count} min={1} max={shapes.most} step={1} format={(value) => String(value)}
          onChange={(count) => setForm({ count })} />
        <Field label={t('Seed')} hint={t('-1: a new one each time; each model takes the next')}>
          <Input aria-label={t('Seed')} type="number" value={form.seed} onChange={(event) => setForm({ seed: Math.trunc(Number(event.target.value) || -1) })} />
        </Field>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <Button onClick={() => void make()} disabled={!picture || shapeJobs.length > 0}>
          {t('Make {0} {0|3D model|3D models}', form.count)}
        </Button>
      </aside>
      <main aria-label={t('3D models')} className="scroll-thin min-w-0 flex-1 overflow-y-auto p-4">
        {now && (
          <div role="status" className="mb-3 flex items-center gap-2 text-xs tabular-nums">
            <span className="flex-1">{jobLine(now, jobs)}</span>
            <Button variant="outline" size="sm" onClick={() => void cancel(now.id)}>{t('Cancel')}</Button>
          </div>
        )}
        {sheets.length === 0 ? (
          <p className="mt-16 text-center text-sm text-muted-foreground">{t('The 3D models you make come here, newest first.')}</p>
        ) : (
          <div className="flex flex-col gap-6">
            {sheets.map((sheet) => (
              <section key={sheet.id} aria-label={t('Batch of 3D models')} className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3">
                {sheet.pictures.map((one) => (
                  <ShapeTile key={one.id} shape={one} onOpen={() => setOpen(one)} />
                ))}
              </section>
            ))}
          </div>
        )}
      </main>
      {open && <Viewer key={open.id} shape={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
