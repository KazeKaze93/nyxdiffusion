import { useEffect, useRef, useState } from 'react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { CardName, useCardMarks } from '@/components/CardMark'
import { FIELD, Labeled } from '@/components/Sheet'
import { DISABLED } from '@/components/Shell'
import { detailsOn, finishingSentence } from '@/lib/loras'
import { cardTitle } from '@/lib/tokens'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { AxisForm, Recipe } from '@/types'
import { axisSet } from '@/lib/axes'
import { t } from '@/lib/i18n'
import { KIND_LABELS } from '@/stations/compare/axisKinds'

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60'

const shortModel = (name: string) =>
  name
    .replace(/\s*\[[0-9a-f]+\]$/, '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.replace(/\.(safetensors|ckpt)$/, '') ?? ''

const axisWords = (form?: AxisForm) =>
  !form || form.kind === 'none' ? '' : form.kind.startsWith('cards:') ? t('styles of {0}', form.kind.slice(6)) : (KIND_LABELS[form.kind] ?? form.kind)

const NO_STEPS: { name: string }[] = []

/** What a recipe holds, in a few lines. */
function lines(recipe: Pick<Recipe, 'request' | 'finish' | 'axes'>, detail: { name: string }[]) {
  const request = recipe.request
  const found = []
  if (request.prompt) found.push([t('Prompt'), request.prompt])
  if (request.cards.length) found.push([t('Styles ({0})', request.cards.length), request.cards.map((card) => card.title || card.name).join(' · ')])
  if (request.negative) found.push([t('Negative prompt'), request.negative])
  const settings = [
    request.model && shortModel(request.model),
    request.width && request.height && `${request.width} × ${request.height}`,
    request.steps && t('{0} {0|step|steps}', request.steps),
    request.cfg && `CFG ${request.cfg}`,
    request.sampler,
    request.scheduler,
    request.seed !== undefined && request.seed >= 0 && t('seed {0}', request.seed),
  ].filter(Boolean)
  if (settings.length) found.push([t('Settings'), settings.join(' · ')])
  if (recipe.finish?.scale)
    found.push([
      t('Hires fix'),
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
  const axes = [recipe.axes?.x, recipe.axes?.y, recipe.axes?.z].map(axisWords).filter(Boolean)
  if (axes.length) found.push([t('Axes'), axes.join(' × ')])
  return found
}

function RecipeCard({ recipe }: { recipe: Recipe }) {
  const { useRecipe, renameRecipe, deleteRecipe } = useStore.getState()
  const [name, setName] = useState(recipe.name)
  const [sure, setSure] = useState(false)
  // Its cards' pictures: a name with one is underlined with dots and shows it on resting.
  const markOf = useCardMarks(recipe.request.cards)
  const detail = useStore((state) => state.options?.detail ?? NO_STEPS)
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
              className="aspect-square overflow-hidden rounded-md bg-canvas outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <img src={api.imageUrl(id, 'thumb')} alt="" loading="lazy" decoding="async" draggable={false} className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <input
          aria-label={t('Name of the recipe')}
          className="-mx-1 min-w-0 flex-1 rounded bg-transparent px-1 py-0.5 text-sm font-bold outline-none hover:bg-secondary focus-visible:bg-secondary focus-visible:ring-2 focus-visible:ring-ring/60"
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
      <dl className="grid grid-cols-[64px_1fr] gap-x-3 gap-y-1 text-xs">
        {lines(recipe, detail).map(([label, text]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="line-clamp-2 min-w-0 break-words" title={text}>
              {label.startsWith('Cards (')
                ? recipe.request.cards.map((card, index) => (
                    <span key={`${card.source}
${card.name}`}>
                      {index > 0 && ' · '}
                      <CardName card={markOf(card)}>{card.title || card.name}</CardName>
                    </span>
                  ))
                : text}
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex items-center gap-2">
        {/* Not the page's main button: that one is Save as a recipe, in the form. */}
        <button
          type="button"
          onClick={() => void useRecipe(recipe.id)}
          title={t('Fills in the prompt and settings. Nothing is generated until you ask.')}
          className="h-[30px] rounded-md bg-foreground px-3 text-sm font-semibold text-[hsl(var(--canvas))] outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          {t('Use')}</button>
        <a
          href={api.recipeFileUrl(recipe.id)}
          download
          className="inline-flex h-[30px] items-center rounded-md border border-input px-3 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
          title={t('The recipe as a file to hand to someone else')}
        >
          {t('Download')}</a>
        <span className="flex-1" />
        {recipe.addon ? null : sure ? (
          <>
            <Button variant="ghost" size="sm" onClick={() => setSure(false)}>
              {t('Keep')}</Button>
            <Button variant="destructive" size="sm" onClick={() => void deleteRecipe(recipe.id)}>
              {t('Delete for good')}</Button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setSure(true)}
            className="h-[30px] rounded-md px-2 text-xs text-destructive outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            {t('Delete')}</button>
        )}
      </div>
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
  const [withAxes, setWithAxes] = useState(false)
  const file = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void useStore.getState().loadRecipes()
  }, [])

  if (!request) return null
  const hasAxes = [axisX, axisY, axisZ].some(axisSet)
  // The form's request names its cards only; the recipe will hold them whole. Their titles are
  // read off their names, as the packs read them, so both panels say `Neon Night`.
  const now = lines({
    request: { ...request, cards: request.cards.map((card) => ({ ...card, title: cardTitle(card.name), category: '', description: '', prompt: '', negative: '' })) },
    finish: finish ?? undefined,
    axes: withAxes && hasAxes ? { x: axisX, y: axisY, z: axisZ } : undefined,
  }, detail)
  const save = async () => {
    if (await saveRecipe(name.trim() || t('Recipe'), note, withAxes && hasAxes)) {
      setName('')
      setNote('')
    }
  }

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
        {hasAxes && (
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={withAxes} onChange={(event) => setWithAxes(event.target.checked)} />
            {t('With the axes of X/Y/Z plot')}</label>
        )}
        <dl className="grid grid-cols-[64px_1fr] gap-x-3 gap-y-1 rounded-[6px] border bg-background p-2.5 text-xs">
          {now.length === 0 && <dd className="col-span-2 text-muted-foreground">{t('Nothing to save yet: the prompt is empty.')}</dd>}
          {now.map(([label, text]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="line-clamp-3 min-w-0 break-words" title={text}>
                {text}
              </dd>
            </div>
          ))}
        </dl>
        <Button className={cn('h-9 shrink-0', DISABLED)} disabled={!request.prompt.trim() && !request.cards.length} onClick={() => void save()}>
          {t('Save as a recipe')}</Button>
        <p className="text-xs leading-snug text-muted-foreground">
          {t('A recipe holds the prompt, the styles with their text, the generation settings and the Hires fix settings. It holds no pictures: it shows the newest four made from it. The seed is saved as it is on Generate; -1 means a new one each time.')}</p>
        <hr />
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(event) => {
            const picked = event.target.files?.[0]
            if (picked) void importRecipe(picked)
            event.target.value = ''
          }}
        />
        <Button variant="outline" className="h-9 shrink-0" onClick={() => file.current?.click()}>
          {t('Open a recipe file')}</Button>
        <p className="text-xs leading-snug text-muted-foreground">
          {t('Or drop a')}{' '}<code>.nyxd.json</code> {' '}{t('file anywhere on the page. A recipe from someone else only fills the forms; it makes nothing by itself.')}</p>
      </aside>
      <main className="scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pb-4 pt-3">
        {recipes.length === 0 ? (
          <p className="mx-auto mt-16 max-w-md text-center text-sm text-muted-foreground">
            {t('No recipes yet. Set up a request and save it on the left to reuse or share. You can also save a recipe from a picture opened large.')}</p>
        ) : (
          <>
            <p className="mb-2 text-xs tabular-nums text-muted-foreground">
              {t('{0} {0|recipe|recipes}', recipes.length)}
            </p>
            {/* A card is as tall as its own content: the cards of a row stand at their tops. */}
            <div className="grid items-start gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(380px, 1fr))' }}>
              {recipes.map((recipe) => (
                <RecipeCard key={`${recipe.id}:${recipe.name}`} recipe={recipe} />
              ))}
            </div>
          </>
        )}
      </main>
    </div>
  )
}
