import { useEffect, useRef, useState } from 'react'
import { BookOpen, Check, ChevronDown, Ellipsis, TriangleAlert } from 'lucide-react'
import { Popover } from 'radix-ui'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/controls'
import { EmptyState } from '@/components/ui/empty'
import { CardName, useCardMarks } from '@/components/CardMark'
import { FIELD, Labeled } from '@/components/Sheet'
import { DISABLED } from '@/components/Shell'
import { modelFile } from '@/lib/captions'
import { detailsOn, finishingSentence, loraNameOf } from '@/lib/loras'
import { RECIPE_PARTS } from '@/lib/recipeParts'
import { cardTitle } from '@/lib/tokens'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { AxisForm, LoraChip, Options, Recipe, RecipePart } from '@/types'
import { axisSet } from '@/lib/axes'
import { t } from '@/lib/i18n'
import { KIND_LABELS } from '@/stations/compare/axisKinds'

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

const axisWords = (form?: AxisForm) =>
  !form || form.kind === 'none' ? '' : form.kind.startsWith('cards:') ? t('styles of {0}', form.kind.slice(6)) : (KIND_LABELS[form.kind] ?? form.kind)

const NO_STEPS: { name: string }[] = []

interface Content {
  part: RecipePart
  label: string
  text: string
}

/** What a recipe holds, part by part. */
function contents(recipe: Pick<Recipe, 'request' | 'finish' | 'axes'> & { request: { loras?: LoraChip[] } }, detail: { name: string }[]): Content[] {
  const request = recipe.request
  const found: Content[] = []
  const add = (part: RecipePart, label: string, said: (string | number | false | undefined | null)[]) => {
    const text = said.filter(Boolean).join(' · ')
    if (text) found.push({ part, label, text })
  }
  add('prompt', t('Prompt, negative and LoRAs'), [request.prompt, request.negative && t('negative: {0}', request.negative), ...(request.loras ?? []).map((chip) => chip.name)])
  add('styles', t('Styles ({0})', request.cards.length), request.cards.map((card) => card.title || card.name))
  add('model', t('Checkpoint'), [request.model && modelFile(request.model), request.mix?.model && t('with {0} mixed in', modelFile(request.mix.model)), request.switch?.model && t('then {0}', modelFile(request.switch.model))])
  add('settings', t('Generation settings'), [
    request.width && request.height && `${request.width} × ${request.height}`,
    request.steps && t('{0} {0|step|steps}', request.steps),
    request.cfg && `CFG ${request.cfg}`,
    request.sampler,
    request.scheduler,
  ])
  add('seed', t('Seed'), [request.seed !== undefined && request.seed >= 0 && String(request.seed)])
  if (recipe.finish?.scale)
    add('finish', t('Hires fix'), [
      finishingSentence({
        upscaler: recipe.finish.upscaler,
        scale: recipe.finish.scale,
        denoise: recipe.finish.denoise,
        enlargeOnly: recipe.finish.enlarge_only,
        tiles: recipe.finish.tiles,
        details: detailsOn(recipe.finish, detail),
        poseKept: recipe.finish.pose,
      }),
    ])
  add('axes', t('Axes of X/Y/Z plot'), [[recipe.axes?.x, recipe.axes?.y, recipe.axes?.z].map(axisWords).filter(Boolean).join(' × ')])
  return found
}

interface Need {
  kind: 'model' | 'lora' | 'upscaler'
  name: string
  here: boolean
}

/** The files a recipe works with, and whether this computer has each. */
export function needsOf(recipe: Recipe, options: Pick<Options, 'models' | 'loras' | 'loraAliases' | 'upscalers'>): Need[] {
  const found: Need[] = []
  const add = (kind: Need['kind'], name: string | undefined | null, here: boolean) => {
    if (name && !found.some((one) => one.kind === kind && one.name === name)) found.push({ kind, name, here })
  }
  const { request, finish } = recipe
  const files = options.models.map(modelFile)
  for (const name of [request.model, request.mix?.model, request.switch?.model]) add('model', name, !!name && (options.models.includes(name) || files.includes(modelFile(name))))
  const real = loraNameOf(options)
  const loras = options.loras.map(modelFile)
  for (const [, name] of (request.prompt ?? '').matchAll(/<lora:([^:>]+)/gi)) add('lora', name.trim(), loras.includes(modelFile(real(name.trim()))))
  add('upscaler', finish?.upscaler, !!finish?.upscaler && options.upscalers.includes(finish.upscaler))
  return found
}
const NEED_WORDS: Record<Need['kind'], string> = { model: t('Checkpoint'), lora: 'LoRA', upscaler: t('Upscaler') }

/** What a recipe needs and this computer does not have: a checkpoint can be changed to another,
 * the rest is left out when the recipe is used. `whole`: what is here is listed too. */
function Needs({ recipe, whole }: { recipe: Recipe; whole: boolean }) {
  const options = useStore((state) => state.options)
  if (!options) return null
  const needs = needsOf(recipe, options)
  const missing = needs.filter((need) => !need.here)
  if (!needs.length || (!whole && !missing.length)) return null
  return (
    <section aria-label={t('What it needs')} className={cn('flex flex-col gap-1.5 rounded-md border px-2.5 py-2 text-xs', missing.length ? 'border-warning/50' : 'border-border')}>
      <p className="font-semibold">{missing.length ? t('{0} of {1} files are missing here', missing.length, needs.length) : t('Everything it needs is here')}</p>
      {(whole ? needs : missing).map((need) => (
        <div key={`${need.kind}:${need.name}`} className="flex items-center gap-2" data-need={need.here ? 'here' : 'missing'}>
          {need.here ? <Check className="size-3.5 shrink-0 text-chosen" aria-label={t('here')} /> : <TriangleAlert className="size-3.5 shrink-0 text-warning" aria-label={t('missing')} />}
          <span className="min-w-0 flex-1 truncate" title={need.name}>
            <span className="text-muted-foreground">{NEED_WORDS[need.kind]}</span> {modelFile(need.name)}
          </span>
          {!need.here &&
            (need.kind === 'model' && !recipe.addon ? (
              <Select
                small
                label={t('Use another instead of {0}', modelFile(need.name))}
                placeholder={t('Use another…')}
                value=""
                className="w-40 shrink-0"
                onValueChange={(name) => void useStore.getState().recipeModel(recipe.id, need.name, name)}
                items={options.models.map((name) => ({ value: name, label: modelFile(name) }))}
              />
            ) : (
              <span className="shrink-0 text-muted-foreground">{need.kind === 'model' ? t('the current one is used') : t('left out')}</span>
            ))}
        </div>
      ))}
    </section>
  )
}

const QUIET = 'inline-flex h-[30px] items-center gap-1 rounded-md border border-input px-3 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const MENU_ROW = 'flex h-8 w-full items-center rounded-sm px-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent'
const PANEL = 'z-50 rounded-panel border bg-popover p-1.5 text-sm text-popover-foreground shadow-elevation-3 outline-none'

/** Only some of a recipe over what the form has now. */
function UseParts({ recipe, held }: { recipe: Recipe; held: Content[] }) {
  const [open, setOpen] = useState(false)
  const [chosen, setChosen] = useState<RecipePart[]>([])
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setChosen([])
      }}
    >
      <Popover.Trigger asChild>
        <button type="button" className={QUIET} title={t('Fill in only some of it, over what the form has now')}>
          {t('Use parts')}
          <ChevronDown className="size-3.5" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} aria-label={t('Use parts')} className={cn(PANEL, 'flex w-[260px] flex-col gap-1 p-3')}>
          {held.map(({ part, label }) => (
            <label key={part} className="flex h-7 cursor-pointer items-center gap-2">
              <input type="checkbox" checked={chosen.includes(part)} onChange={(event) => setChosen(event.target.checked ? [...chosen, part] : chosen.filter((one) => one !== part))} />
              {label}
            </label>
          ))}
          <Button size="sm" className={cn('mt-1', DISABLED)} disabled={!chosen.length} onClick={() => void useStore.getState().useRecipe(recipe.id, chosen)}>
            {t('Use the chosen')}</Button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function RecipeCard({ recipe, fresh }: { recipe: Recipe; fresh: boolean }) {
  const { useRecipe, renameRecipe, deleteRecipe, copyRecipe, saveRecipe } = useStore.getState()
  const [name, setName] = useState(recipe.name)
  const [sure, setSure] = useState<'' | 'delete' | 'update'>('')
  const [menu, setMenu] = useState(false)
  // Its cards' pictures: a name with one is underlined with dots and shows it on resting.
  const markOf = useCardMarks(recipe.request.cards)
  const detail = useStore((state) => state.options?.detail ?? NO_STEPS)
  const held = contents(recipe, detail)
  const rename = () => {
    const next = name.trim()
    if (next && next !== recipe.name) void renameRecipe(recipe.id, next, recipe.note)
    else setName(recipe.name)
  }
  return (
    <article className="flex flex-col gap-2.5 rounded-lg border bg-card p-3.5">
      {/* The newest pictures made from it, when there are any: a click opens them large. */}
      {!!recipe.pictures?.length && (
        <div role="group" aria-label={t('Pictures made from it')} className="grid grid-cols-4 gap-1.5">
          {recipe.pictures.map((id, index) => (
            <button
              key={id}
              type="button"
              aria-label={t('Picture {0} of {1}, large', index + 1, recipe.pictures!.length)}
              onClick={() => useStore.getState().view({ ids: recipe.pictures!, index, beside: null })}
              className="aspect-square overflow-hidden rounded-md bg-canvas outline-none hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
            >
              <img src={api.imageUrl(id, 'thumb')} alt="" loading="lazy" decoding="async" draggable={false} className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <input
          aria-label={t('Name of the recipe')}
          className="-mx-1 min-w-0 flex-1 rounded bg-transparent px-1 py-0.5 text-sm font-bold outline-none hover:bg-secondary focus-visible:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          value={name}
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
          onBlur={rename}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
        />
        <span className="shrink-0 text-xs text-muted-foreground">
          {recipe.addon ? t('From the add-on “{0}”', recipe.addon) : new Date(recipe.created * 1000).toLocaleDateString()}
        </span>
      </div>
      {recipe.note && <p className="text-xs text-muted-foreground">{recipe.note}</p>}
      <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-1 text-xs">
        {held.map(({ part, label, text }) => (
          <div key={part} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="line-clamp-2 min-w-0 break-words" title={text}>
              {part === 'styles'
                ? recipe.request.cards.map((card, index) => (
                    <span key={`${card.source}\n${card.name}`}>
                      {index > 0 && ' · '}
                      <CardName card={markOf(card)}>{card.title || card.name}</CardName>
                    </span>
                  ))
                : text}
            </dd>
          </div>
        ))}
      </dl>
      <Needs recipe={recipe} whole={fresh} />
      {sure ? (
        <div role="group" aria-label={sure === 'delete' ? t('Delete the recipe?') : t('Update the recipe?')} className="flex items-center gap-2">
          <p className="min-w-0 flex-1 text-xs">{sure === 'delete' ? t('Delete this recipe for good?') : t('Put the current prompt and settings in place of what it holds?')}</p>
          <Button variant="ghost" size="sm" onClick={() => setSure('')}>
            {t('Keep')}</Button>
          {sure === 'delete' ? (
            <Button variant="destructive" size="sm" onClick={() => void deleteRecipe(recipe.id)}>
              {t('Delete for good')}</Button>
          ) : (
            <Button
              size="sm"
              onClick={() => {
                setSure('')
                void saveRecipe(recipe.name, recipe.note, recipe.parts ?? RECIPE_PARTS.filter((part) => part !== 'axes' || !!recipe.axes), recipe.id)
              }}
            >
              {t('Update')}</Button>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-2">
          {/* Not the page's main button: that one is Save as a recipe, in the form. */}
          <button
            type="button"
            onClick={() => void useRecipe(recipe.id)}
            title={t('Fills in the prompt and settings. Nothing is generated until you ask.')}
            className="h-[30px] rounded-md bg-foreground px-3 text-sm font-semibold text-[hsl(var(--canvas))] outline-none hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          >
            {t('Use')}</button>
          {held.length > 1 && <UseParts recipe={recipe} held={held} />}
          <span className="flex-1" />
          <Popover.Root open={menu} onOpenChange={setMenu}>
            <Popover.Trigger asChild>
              <button type="button" aria-label={t('More for this recipe')} title={t('More for this recipe')} className="flex size-[30px] items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                <Ellipsis className="size-4" aria-hidden />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content align="end" sideOffset={4} role="menu" aria-label={t('More for this recipe')} className={cn(PANEL, 'w-[260px]')}>
                <button
                  type="button"
                  role="menuitem"
                  className={MENU_ROW}
                  onClick={() => {
                    setMenu(false)
                    void copyRecipe(recipe)
                  }}
                >
                  {t('Duplicate')}</button>
                <a role="menuitem" href={api.recipeFileUrl(recipe.id)} download onClick={() => setMenu(false)} className={MENU_ROW} title={t('The recipe as a file to hand to someone else')}>
                  {t('Download')}</a>
                {!recipe.addon && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className={MENU_ROW}
                      onClick={() => {
                        setMenu(false)
                        setSure('update')
                      }}
                    >
                      {t('Update from the current settings')}</button>
                    <button
                      type="button"
                      role="menuitem"
                      className={cn(MENU_ROW, 'text-destructive')}
                      onClick={() => {
                        setMenu(false)
                        setSure('delete')
                      }}
                    >
                      {t('Delete')}</button>
                  </>
                )}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      )}
    </article>
  )
}

/** Recipes: the way of working kept as files, to use again and to hand to others. */
export function RecipesView() {
  const recipes = useStore((state) => state.recipes)
  const request = useStore((state) => state.request)
  const finish = useStore((state) => state.finish)
  const axisX = useStore((state) => state.axisX)
  const axisY = useStore((state) => state.axisY)
  const axisZ = useStore((state) => state.axisZ)
  const detail = useStore((state) => state.options?.detail ?? NO_STEPS)
  const { saveRecipe, importRecipe } = useStore.getState()
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  // What is left out of the recipe; the axes until asked for, as they are another station's.
  const [left, setLeft] = useState<RecipePart[]>(['axes'])
  const [before, setBefore] = useState<string[] | null>(null) // the recipes there were before a file was opened
  const file = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void useStore.getState().loadRecipes()
  }, [])

  if (!request) return null
  const hasAxes = [axisX, axisY, axisZ].some(axisSet)
  // The form's request names its cards only; the recipe will hold them whole. Their titles are
  // read off their names, as the packs read them, so both panels say `Neon Night`.
  const now = contents({
    request: { ...request, cards: request.cards.map((card) => ({ ...card, title: cardTitle(card.name), category: '', description: '', prompt: '', negative: '' })) },
    finish: finish ?? undefined,
    axes: hasAxes ? { x: axisX, y: axisY, z: axisZ } : undefined,
  }, detail)
  const parts = now.map((one) => one.part).filter((part) => !left.includes(part))
  const worthIt = parts.length > 0 && (!!request.prompt.trim() || request.cards.length > 0 || !!request.loras?.length)
  const save = async () => {
    if (await saveRecipe(name.trim() || t('Recipe'), note, parts)) {
      setName('')
      setNote('')
    }
  }
  const pickFile = () => file.current?.click()

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <aside className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-card p-3">
        <h2 className="text-sm font-medium">{t('Save the current settings')}</h2>
        <Labeled label={t('Name')}>
          {(id) => (
            <input id={id} className={FIELD} value={name} maxLength={80} placeholder={t('e.g. {0}', t('Park in a coat'))} onChange={(event) => setName(event.target.value)} />
          )}
        </Labeled>
        <Labeled label={t('Note')} hint={t('For whoever opens the recipe: what it is for, what to change')}>
          {(id) => <textarea id={id} rows={2} className={AREA} value={note} maxLength={600} onChange={(event) => setNote(event.target.value)} />}
        </Labeled>
        <fieldset className="flex flex-col gap-2 rounded-[6px] border bg-background p-2.5">
          <legend className="px-1 text-xs text-muted-foreground">{t('What it holds')}</legend>
          {now.map(({ part, label, text }) => (
            <label key={part} className="flex cursor-pointer items-start gap-2 text-xs">
              <input type="checkbox" aria-label={label} className="mt-0.5" checked={!left.includes(part)} onChange={(event) => setLeft(event.target.checked ? left.filter((one) => one !== part) : [...left, part])} />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{label}</span>
                <span className="line-clamp-2 break-words text-muted-foreground" title={text}>
                  {text}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <Button className={cn('h-9 shrink-0', DISABLED)} disabled={!worthIt} title={worthIt ? undefined : t('Nothing to save yet: the prompt is empty.')} onClick={() => void save()}>
          {t('Save as a recipe')}</Button>
        <p className="text-xs leading-snug text-muted-foreground">{t('A recipe holds the text of its styles and no pictures: it shows the newest four made from it.')}</p>
        <hr />
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(event) => {
            const picked = event.target.files?.[0]
            if (picked) {
              setBefore(recipes.map((recipe) => recipe.id))
              void importRecipe(picked)
            }
            event.target.value = ''
          }}
        />
        <Button variant="outline" className="h-9 shrink-0" onClick={pickFile}>
          {t('Open a recipe file')}</Button>
        <p className="text-xs leading-snug text-muted-foreground">
          {t('Or drop a')}{' '}<code>.nyxd.json</code> {' '}{t('file anywhere on the page. A recipe from someone else only fills the forms; it makes nothing by itself.')}</p>
      </aside>
      <main className="scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pb-4 pt-3">
        {recipes.length === 0 ? (
          <EmptyState
            className="h-full"
            icon={BookOpen}
            title={t('No recipes yet')}
            action={
              <div className="flex gap-2">
                <Button className={DISABLED} disabled={!worthIt} onClick={() => void save()}>
                  {t('Save the current request')}</Button>
                <Button variant="outline" onClick={pickFile}>
                  {t('Import a recipe')}</Button>
              </div>
            }
          >
            {worthIt
              ? t('Save the current request with its checkpoint and settings, to use it again or to hand it to someone.')
              : t('Write a prompt on Generate first, then save it here with its checkpoint and settings. A picture opened large can be saved as a recipe too.')}
          </EmptyState>
        ) : (
          <>
            <p className="mb-2 text-xs tabular-nums text-muted-foreground">
              {t('{0} {0|recipe|recipes}', recipes.length)}
            </p>
            {/* A card is as tall as its own content: the cards of a row stand at their tops. */}
            <div className="grid items-start gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(380px, 1fr))' }}>
              {recipes.map((recipe) => (
                <RecipeCard key={`${recipe.id}:${recipe.name}`} recipe={recipe} fresh={!!before && !before.includes(recipe.id)} />
              ))}
            </div>
          </>
        )}
      </main>
    </div>
  )
}
