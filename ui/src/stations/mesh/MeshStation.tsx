import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { Box, Download, Trash2 } from 'lucide-react'
import { api } from '@/api'
import { KitInstall, KitOffer } from '@/components/KitInstall'
import { NoModel } from '@/components/NoModel'
import { jobLine } from '@/components/Shell'
import { EmptyState } from '@/components/ui/empty'
import { Button, ReasonButton } from '@/components/ui/button'
import { SeedField } from '@/components/ui/number'
import { lastSeedOf } from '@/lib/numbers'
import type { Seed } from '@/lib/seeds'
import { useVariants, VariantsField } from '@/components/Variants'
import { FrameSlot } from '@/stations/video/Stage'
import { Field, Select, SwitchField } from '@/components/ui/controls'
import { useStationChoice } from '@/components/ModelPart'
import { useDeleteMade, useMade } from '@/lib/deleteMade'
import { t } from '@/lib/i18n'
import { MESH_KITS } from '@/lib/kits'
import { cn } from '@/lib/utils'
import { useWork } from '@/lib/work'
import { useStore } from '@/store'
import type { MeshOptions, Picture, Sheet } from '@/types'

// The viewer is in the page's one bundle: a chunk loaded later would import the bundle again
// under the address without the ?v= the page is loaded with (web.ui_html), a second React.
import { MeshViewer } from './MeshViewer'

const FORM_KEY = 'nyxdiffusion.mesh.form'
const FACES = [50000, 100000, 200000, 500000, 0]

/** The sides of the object a model may be shown beside its front, seen as one walks round it to the left. */
const SIDES = { left: t('Left side'), back: t('Back side'), right: t('Right side') }

interface Form {
  model: string
  detail: number
  faces: number
  cut: boolean
  texture: boolean
  refine: number
  seed: Seed
}

function startForm(shapes: MeshOptions): Form {
  const model = shapes.models[0]
  const defaults = shapes.families[model.family].defaults
  const usual: Form = { model: model.name, detail: defaults.detail, faces: defaults.faces, cut: true, texture: true, refine: 0, seed: -1 }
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
  stage === 0 ? t('Off') : stage <= 512 ? t('Low ({0})', stage) : stage <= 1024 ? t('Medium ({0})', stage) : t('High ({0})', stage)

const facesWord = (faces: number) => (faces ? t('Up to {0}', faces.toLocaleString()) : t('All of them'))

const shapeTitle = (shape: Picture) => t('3D model of seed {0}', String(shape.params.seed ?? ''))

/** A 3D model in the list: its picture, its seed and how many faces it has. */
function ShapeRow({ shape, shown, onShow, onKeyDown }: { shape: Picture; shown: boolean; onShow: () => void; onKeyDown: (event: KeyboardEvent) => void }) {
  return (
    <button
      type="button"
      data-shape={shape.id}
      onClick={onShow}
      onKeyDown={onKeyDown}
      aria-pressed={shown}
      aria-label={shapeTitle(shape)}
      className={cn('flex w-full items-center gap-3 rounded-md p-1.5 max-xl:gap-2 text-left outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
        shown && 'bg-selected shadow-[inset_3px_0_0_hsl(var(--chosen))]')}
    >
      <img src={api.imageUrl(shape.id, 'thumb')} alt="" className="size-20 shrink-0 rounded-md bg-muted object-cover max-xl:size-12" />
      <span className="flex min-w-0 flex-col gap-0.5 tabular-nums">
        <span className="truncate text-sm font-medium max-xl:text-xs">{t('seed')} {shape.params.seed}</span>
        <span className="text-xs text-muted-foreground">{t('{0} faces', (shape.mesh?.faces ?? 0).toLocaleString())}</span>
      </span>
    </button>
  )
}

/** What a 3D model is made of and how. */
function MeshForm({ shapes, form, model, setForm, lastSeed, error, setError, onAsked }: {
  shapes: MeshOptions
  form: Form
  model: MeshOptions['models'][number]
  setForm: (changes: Partial<Form>) => void
  lastSeed: ReturnType<typeof lastSeedOf>
  error: string
  setError: (error: string) => void
  onAsked: () => void
}) {
  const chosen = useStore((state) => state.meshFrom)
  const { setMeshFrom, watchJobs } = useStore.getState()
  // The other sides belong to their front picture: another object has sides of its own, and the first has its again.
  const [sides, setSides] = useWork<Record<string, Partial<Record<keyof typeof SIDES, string>>>>('mesh:views', '', {})
  const views = sides[chosen ?? ''] ?? {}
  const setFront = (id: string) => {
    // Sides put in before any front picture go to the first one.
    if (id && !chosen && sides['']) setSides(({ '': early, ...rest }) => ({ ...rest, [id]: { ...rest[id], ...early } }))
    setMeshFrom(id || null)
  }
  const [count, setCount] = useVariants('mesh', shapes.most)
  const family = shapes.families[model.family]
  const detail = family.details.includes(form.detail) ? form.detail : family.defaults.detail
  const make = async () => {
    if (!chosen) return
    setError('')
    try {
      await api.makeMesh({ model: model.name, image: chosen, detail, faces: form.faces, cut: form.cut && shapes.cut,
        texture: family.texture && form.texture, refine: shapes.refines.includes(form.refine) ? form.refine : 0,
        count, seed: form.seed, ...Object.fromEntries(family.views.filter((side) => views[side]).map((side) => [side, views[side]])) })
      onAsked()
      watchJobs()
    } catch (failed) {
      setError((failed as Error).message)
    }
  }
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <div className="flex justify-center">
          <FrameSlot label={family.views.length ? t('Front') : t('From the picture')} shape={{ width: 1, height: 1, tall: 220 }} value={chosen ?? ''} whole onChange={setFront} />
        </div>
        {family.views.length > 0 && (
          <div className="grid grid-cols-3 gap-1">
            {family.views.map((side) => (
              <FrameSlot key={side} label={SIDES[side]} shape={{ width: 1, height: 1, tall: 90 }} value={views[side] ?? ''} whole
                onChange={(id) => setSides((was) => ({ ...was, [chosen ?? '']: { ...was[chosen ?? ''], [side]: id } }))} />
            ))}
          </div>
        )}
        <p className="text-2xs text-muted-foreground">{family.views.length
          ? t('The same object from each side, as far away and at the same height. Left and right are its own: seen from its left side it faces left. Sides you have no picture of stay empty.')
          : t('Works best with one object, seen whole, on a plain background.')}</p>
      </div>
      <Field label={t('Model')}>
        <Select label={t('Model')} value={model.name} options={shapes.models.map((one) => one.name)} onValueChange={(name) => setForm({ model: name })} />
      </Field>
      {shapes.cut ? (
        <SwitchField label={t('Cut out the background first')} checked={form.cut} onChange={(cut) => setForm({ cut })} />
      ) : (
        <KitOffer id="cutout" />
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
      <Field label={t('Face count')} hint={t('Fewer faces: a smaller file for games and the web. All faces: every detail.')}>
        <Select label={t('Face count')} value={String(form.faces)} options={FACES.map(String)} renderOption={(one) => facesWord(Number(one))}
          onValueChange={(one) => setForm({ faces: Number(one) })} />
      </Field>
      <Field label={t('Seed')} hint={t('Empty: a new one each time. Each model of a batch takes the next one.')}>
        <SeedField value={form.seed} last={lastSeed} onChange={(seed) => setForm({ seed })} />
      </Field>
      <div className="sticky -bottom-3 -mx-3 -mb-3 mt-auto flex flex-col gap-2 border-t bg-background p-3">
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <VariantsField value={count} onChange={setCount} most={shapes.most} className="justify-between" />
      <ReasonButton onClick={() => void make()} reason={chosen ? '' : t('Choose a picture to make the model from.')}>
        {t('Generate {0} {0|3D model|3D models}', count)}
      </ReasonButton>
      </div>
    </>
  )
}

export function MeshStation() {
  const shapes = useStore((state) => state.options?.mesh)
  const jobs = useStore((state) => state.jobs)
  const { cancel, setStationModel } = useStore.getState()
  const [form, setFormState] = useState<Form | null>(() => (shapes?.models.length ? startForm(shapes) : null))
  const [sheets, setSheets] = useState<Sheet[]>([])
  const [picked, setPicked] = useWork('mesh:picked', '', '')
  // Asked for from here: the first model of the new batch is shown when it comes.
  // Kept over a change of station: the newest batch there was when it was asked for.
  const [awaited, setAwaited] = useWork<string | null>('mesh:awaited', '', null)
  const [error, setError] = useState('')
  const modelName = form?.model ?? ''
  useEffect(() => {
    if (modelName) setStationModel('mesh', modelName)
  }, [modelName, setStationModel])
  // Opened with no model here, the form is filled once the first one comes.
  useEffect(() => {
    if (shapes?.models.length) setFormState((was) => was ?? startForm(shapes))
  }, [shapes])
  const setForm = (changes: Partial<Form>) =>
    setFormState((was) => {
      if (!was) return was
      const next = { ...was, ...changes }
      localStorage.setItem(FORM_KEY, JSON.stringify(next))
      return next
    })
  useStationChoice('mesh', (shapes?.models ?? []).map((one) => one.name), (name) => setForm({ model: name }))
  const madeChanged = useMade((state) => state.changed)
  const load = useCallback(() => {
    api.meshes().then(({ sheets }) => setSheets(sheets), (failed: Error) => setError(failed.message))
  }, [])
  const newest = sheets[0]?.id ?? ''
  useEffect(() => {
    if (!newest || awaited === null || awaited === newest) return
    setAwaited(null)
    setPicked('')
  }, [newest, awaited, setAwaited, setPicked])
  const made = jobs.filter((job) => job.kind === 'mesh').map((job) => `${job.id}:${job.done}:${job.state}`).join(',')
  useEffect(() => {
    load()
  }, [load, made, madeChanged])
  const all = useMemo(() => sheets.flatMap((sheet) => sheet.pictures), [sheets])
  const deleting = useDeleteMade('data-shape', all, (_, next) => {
    setAwaited(null)
    setPicked(next?.id ?? '')
  })

  // With no model the 3D models made before are still seen, saved and deleted.
  const model = form && shapes ? shapes.models.find((one) => one.name === form.model) ?? shapes.models[0] : undefined
  const shapeJobs = jobs.filter((job) => job.kind === 'mesh' && (job.state === 'waiting' || job.state === 'running'))
  const now = shapeJobs.find((job) => job.state === 'running') ?? shapeJobs[0]
  const shown = all.find((one) => one.id === picked) ?? all[0]
  const from = String(shown?.params.image ?? '')
  const status = now && (
    <div role="status" className="flex min-w-0 items-center gap-2 text-xs tabular-nums text-foreground">
      <span className="min-w-0">{jobLine(now, jobs)}</span>
      <Button variant="outline" size="sm" onClick={() => void cancel(now.id)}>{t('Cancel')}</Button>
    </div>
  )
  return (
    <div className="flex min-h-0 flex-1">
      <aside aria-label={t('The 3D model to make')} className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-background p-3">
        {shapes && form && model ? (
          <MeshForm shapes={shapes} form={form} model={model} setForm={setForm} lastSeed={lastSeedOf(sheets)} error={error} setError={setError}
            onAsked={() => setAwaited(newest)} />
        ) : (
          <div className="flex flex-col gap-2 text-xs text-muted-foreground">
            {error && <p role="alert" className="text-destructive">{error}</p>}
            <p>{t('No model for making 3D was found. Use a checkpoint, or a diffusion model with its parts.')}</p>
            <p>{t('Made here: Hunyuan 3D 2.1 for the shape alone, TRELLIS.2 and Pixal3D with colours too.')}</p>
            {MESH_KITS.map((id, index) => <KitInstall key={id} id={id} under={index > 0} />)}
            <NoModel purpose="image-to-3d" className="py-1" />
          </div>
        )}
      </aside>
      <main aria-label={t('3D model')} className="flex min-w-0 flex-1 flex-col">
        {shown ? (
          <MeshViewer
            url={api.meshUrl(shown.id)}
            actions={
              <>
              <a href={api.meshUrl(shown.id)} download={`model-${shown.params.seed ?? ''}.glb`} title={t('Save the file')}
                className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                <Download className="size-4" aria-hidden />
                <span className="max-xl:sr-only">{t('Save the file')}</span>
              </a>
              <button type="button" aria-label={t('Delete the 3D model')} title={t('Delete the 3D model (Delete key in the list)')} onClick={() => deleting.remove(shown, shapeTitle(shown))}
                className="ml-2 inline-flex size-8 items-center justify-center rounded-md text-destructive outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                <Trash2 className="size-4" aria-hidden />
              </button>
              </>
            }
            below={status || (from && (
              <span className="flex items-center gap-2">
                <img src={api.imageUrl(from, 'thumb')} alt="" className="size-11 rounded-md object-cover" onError={(event) => (event.currentTarget.style.display = 'none')} />
                {t('Made from this picture')}
              </span>
            ))}
          />
        ) : (
          <>
            <div className="flex min-h-11 items-center border-b px-4 py-1.5">{status}</div>
            <EmptyState icon={Box} title={t('No 3D models yet')}>{t('The 3D models you make come here, newest first.')}</EmptyState>
          </>
        )}
      </main>
      {all.length > 0 && (
        <aside aria-label={t('3D models')} className="scroll-thin w-64 shrink-0 overflow-y-auto border-l bg-background p-3 max-xl:w-48 max-xl:p-2">
          <h2 className="mb-2 px-1.5 text-sm font-semibold">{t('3D models')}</h2>
          {sheets.map((sheet, index) => (
            <section key={sheet.id} aria-label={t('Batch of 3D models')} className={cn('flex flex-col gap-1', index > 0 && 'mt-2 border-t pt-2')}>
              {sheet.pictures.map((one) => (
                <ShapeRow key={one.id} shape={one} shown={one.id === shown?.id} onKeyDown={(event) => deleting.onKey(event, one, shapeTitle(one))}
                  onShow={() => {
                    setAwaited(null)
                    setPicked(one.id)
                  }} />
              ))}
            </section>
          ))}
        </aside>
      )}
      {deleting.dialog}
    </div>
  )
}
