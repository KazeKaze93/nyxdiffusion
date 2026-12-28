import { useEffect, useRef, useState } from 'react'
import { BookOpen, Check, ChevronRight, Ellipsis, TriangleAlert } from 'lucide-react'
import { Popover } from 'radix-ui'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/controls'
import { EmptyState } from '@/components/ui/empty'
import { CardName, useCardMarks } from '@/components/CardMark'
import { FIELD, Labeled } from '@/components/Sheet'
import { DISABLED } from '@/components/Shell'
import { modelFile } from '@/lib/captions'
import { RECIPE_PARTS } from '@/lib/recipeParts'
import { cardTitle } from '@/lib/tokens'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Recipe, RecipePart } from '@/types'
import { axisSet } from '@/lib/axes'
import { contents, FILE_WORDS, isHere, type Content } from './contents'
import { ExamplePicture } from './parts'
import { RecipeHandout } from './RecipeHandout'
import { storedLanguage, t } from '@/lib/i18n'

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

const NO_STEPS: { name: string }[] = []
const NO_MODELS: string[] = []

/** What a recipe needs and this computer does not have: a checkpoint can be changed to another,
 * the rest is left out when the recipe is used. `whole`: what is here is listed too. */
function Needs({ recipe, whole }: { recipe: Recipe; whole: boolean }) {
  const models = useStore((state) => state.options?.models ?? NO_MODELS)
  const needs = recipe.needs ?? []
  const missing = needs.filter((need) => !isHere(need))
  if (!needs.length || (!whole && !missing.length)) return null
  return (
    <section aria-label={t('What it needs')} className={cn('flex flex-col gap-1.5 rounded-md border px-2.5 py-2 text-xs', missing.length ? 'border-warning/50' : 'border-border')}>
      <p className="font-semibold">{missing.length ? t('{0} of {1} files are missing here', missing.length, needs.length) : t('Everything it needs is here')}</p>
      {(whole ? needs : missing).map((need) => (
        <div key={`${need.kind}:${need.name}`} className="flex items-center gap-2" data-need={isHere(need) ? 'here' : 'missing'}>
          {isHere(need) ? <Check className="size-3.5 shrink-0 text-chosen" aria-label={t('here')} /> : <TriangleAlert className="size-3.5 shrink-0 text-warning" aria-label={t('missing')} />}
          <span className="min-w-0 flex-1 truncate" title={need.name}>
            <span className="text-muted-foreground">{FILE_WORDS[need.kind]}</span> {modelFile(need.name)}
            {need.as && <span className="text-muted-foreground"> · {t('yours: {0}', need.as)}</span>}
          </span>
          {!isHere(need) &&
            (need.kind === 'checkpoint' && !recipe.addon ? (
              <Select
                small
                label={t('Use another instead of {0}', modelFile(need.name))}
                placeholder={t('Use another…')}
                value=""
                className="w-40 shrink-0"
                onValueChange={(name) => void useStore.getState().recipeModel(recipe.id, need.name, name)}
                items={models.map((name) => ({ value: name, label: modelFile(name) }))}
              />
            ) : (
              <span className="shrink-0 text-muted-foreground">{need.kind === 'checkpoint' ? t('the current one is used') : need.state === 'other' ? t('another file of this name, left out') : t('left out')}</span>
            ))}
        </div>
      ))}
    </section>
  )
}

const MENU_ROW = 'flex h-8 w-full items-center rounded-sm px-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent'
const PANEL = 'z-50 rounded-panel border bg-popover p-1.5 text-sm text-popover-foreground shadow-elevation-3 outline-none'

/** Only some of a recipe over what the form has now. */
function UseParts({ recipe, held }: { recipe: Recipe; held: Content[] }) {
  const [chosen, setChosen] = useState<RecipePart[]>([])
  return (
    <div role="group" aria-label={t('Use parts')} title={t('Fill in only some of it, over what the form has now')} className="flex flex-col gap-0.5 text-sm">
      <p className="mb-1 text-xs font-semibold">{t('Use parts')}</p>
      {held.map(({ part, label }) => (
        <label key={part} className="flex min-h-7 cursor-pointer items-center gap-2">
          <input type="checkbox" checked={chosen.includes(part)} onChange={(event) => setChosen(event.target.checked ? [...chosen, part] : chosen.filter((one) => one !== part))} />
          {label}
        </label>
      ))}
      <Button size="sm" variant="outline" className={cn('mt-2 h-8', DISABLED)} disabled={!chosen.length} onClick={() => void useStore.getState().useRecipe(recipe.id, chosen)}>
        {t('Use the chosen')}</Button>
    </div>
  )
}

/** The columns of the table; a small window keeps one picture and leaves the checkpoint to the unfolded row. */
const COLUMNS = 'grid grid-cols-[1.75rem_11.75rem_minmax(8rem,1.2fr)_minmax(6rem,1fr)_minmax(8rem,1.2fr)_9rem] items-center gap-x-4 px-4 max-xl:grid-cols-[1.75rem_2.75rem_minmax(0,1.2fr)_minmax(0,1fr)_9rem] max-xl:gap-x-2.5'

/** A recipe as a row of the table; unfolded, everything it holds and which of it to take. */
function RecipeRow({ recipe, fresh, open, onOpen }: { recipe: Recipe; fresh: boolean; open: boolean; onOpen: (open: boolean) => void }) {
  const { useRecipe, renameRecipe, deleteRecipe, copyRecipe, saveRecipe } = useStore.getState()
  const [name, setName] = useState(recipe.name)
  const [sure, setSure] = useState<'' | 'delete' | 'update'>('')
  const [menu, setMenu] = useState(false)
  // Its cards' pictures: a name with one is underlined with dots and shows it on resting.
  const markOf = useCardMarks(recipe.request.cards)
  const detail = useStore((state) => state.options?.detail ?? NO_STEPS)
  const held = contents(recipe, detail)
  const needs = recipe.needs
  const missing = (needs ?? []).filter((need) => !isHere(need)).length
  const [handing, setHanding] = useState(false)
  const model = recipe.request.model ? modelFile(recipe.request.model) : ''
  // Four in a row, the example among them.
  const made = (recipe.pictures ?? []).slice(0, recipe.example ? 3 : 4)
  const rename = () => {
    const next = name.trim()
    if (next && next !== recipe.name) void renameRecipe(recipe.id, next, recipe.note)
    else setName(recipe.name)
  }
  return (
    <article className={cn('border-b', open && 'bg-card')}>
      <div
        className={cn(COLUMNS, 'min-h-[60px] py-2', open && 'bg-selected')}
        onClick={(event) => {
          if (event.target instanceof Element && event.currentTarget.contains(event.target) && !event.target.closest('button, input, a')) onOpen(!open)
        }}
      >
        <button
          type="button"
          aria-expanded={open}
          aria-label={t('What it holds')}
          title={t('What it holds')}
          onClick={() => onOpen(!open)}
          className="flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
        >
          <ChevronRight className={cn('size-4', open && 'rotate-90')} aria-hidden />
        </button>
        {/* The author's example, then the newest pictures made from it: a click opens them large. */}
        <div className="flex gap-1">
        {recipe.example && (
          <button
            type="button"
            aria-label={t('The author’s example')}
            title={t('The author’s example')}
            onClick={() => onOpen(true)}
            className="size-11 shrink-0 overflow-hidden rounded bg-canvas outline-none hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          >
            <img src={api.recipeExampleUrl(recipe.id)} alt="" loading="lazy" decoding="async" draggable={false} className={cn('h-full w-full object-cover', recipe.example.adult && 'blur-md')} />
          </button>
        )}
        <div role={recipe.pictures?.length ? 'group' : undefined} aria-label={recipe.pictures?.length ? t('Pictures made from it') : undefined} className="flex gap-1">
          {made.map((id, index) => (
            <button
              key={id}
              type="button"
              aria-label={t('Picture {0} of {1}, large', index + 1, recipe.pictures!.length)}
              onClick={() => useStore.getState().view({ ids: recipe.pictures!, index, beside: null })}
              className={cn('size-11 shrink-0 overflow-hidden rounded bg-canvas outline-none hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', (index > 0 || recipe.example) && 'max-xl:hidden')}
            >
              <img src={api.imageUrl(id, 'thumb')} alt="" loading="lazy" decoding="async" draggable={false} className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
        </div>
        <div className="min-w-0">
          <input
            aria-label={t('Name of the recipe')}
            className="-mx-1 w-full min-w-0 text-ellipsis rounded bg-transparent px-1 py-0.5 text-sm font-semibold outline-none hover:bg-secondary focus-visible:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
            value={name}
            title={name}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            onBlur={rename}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur()
            }}
          />
          <p className="truncate text-xs text-muted-foreground">
            {recipe.addon ? t('From the add-on “{0}”', recipe.addon) : [new Date(recipe.created * 1000).toLocaleDateString(storedLanguage()), recipe.from_file && t('from a file')].filter(Boolean).join(' · ')}
          </p>
        </div>
        <span className="truncate text-sm max-xl:hidden" title={model}>{model || '—'}</span>
        <span className={cn('flex min-w-0 items-center gap-1.5 text-xs', !missing && 'text-muted-foreground')}>
          {missing > 0 && <TriangleAlert className="size-3.5 shrink-0 text-warning" aria-hidden />}
          <span className="min-w-0">{!needs ? '' : missing ? t('{0} of {1} files are missing here', missing, needs.length) : t('Everything it needs is here')}</span>
        </span>
        <div className="flex items-center justify-end gap-1">
          {/* Not the page's main button: that one is Save as a recipe, in the form. */}
          <button
            type="button"
            onClick={() => void useRecipe(recipe.id)}
            title={t('Fills in the prompt and settings. Nothing is generated until you ask.')}
            className="h-8 rounded-md bg-foreground px-3 text-sm font-semibold text-[hsl(var(--canvas))] outline-none hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          >
            {t('Use')}</button>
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
                <button
                  type="button"
                  role="menuitem"
                  className={MENU_ROW}
                  title={t('The recipe as a file to hand to someone else')}
                  onClick={() => {
                    setMenu(false)
                    setHanding(true)
                  }}
                >
                  {t('Hand over…')}</button>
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
      </div>
      {handing && <RecipeHandout recipe={recipe} onClose={() => setHanding(false)} />}
      {sure && (
        <div role="group" aria-label={sure === 'delete' ? t('Delete the recipe?') : t('Update the recipe?')} className="flex items-center gap-2 border-t py-2 pl-[3.75rem] pr-4">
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
      )}
      {open && (
        <div className="grid grid-cols-[minmax(0,1fr)_240px] gap-x-8 gap-y-4 border-t py-4 pl-[3.75rem] pr-4 max-xl:pl-4 max-xl:gap-x-4 max-xl:grid-cols-[minmax(0,1fr)_200px]">
          <div className="flex min-w-0 gap-5 max-xl:gap-3">
          {recipe.example && <ExamplePicture src={api.recipeExampleUrl(recipe.id)} adult={recipe.example.adult} className="h-64 w-44 shrink-0 max-xl:h-44 max-xl:w-28" />}
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            {recipe.note && <p className="text-sm">{recipe.note}</p>}
            <dl className="grid grid-cols-[minmax(96px,auto)_1fr] gap-x-4 gap-y-2 text-sm max-xl:grid-cols-1 max-xl:gap-y-0.5">
              {held.map(({ part, label, text }) => (
                <div key={part} className="contents">
                  <dt className="max-w-44 text-muted-foreground max-xl:text-xs">{label}</dt>
                  <dd className="line-clamp-4 min-w-0 break-words max-xl:mb-1.5" title={text}>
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
          </div>
          </div>
          {held.length > 1 && <UseParts recipe={recipe} held={held} />}
        </div>
      )}
    </article>
  )
}

// The row left unfolded, for coming back from another station.
let lastOpen = ''

/** Recipes: the way of working kept as files, to use again and to hand to others. */
export function RecipesView() {
  const recipes = useStore((state) => state.recipes)
  const request = useStore((state) => state.request)
  const finish = useStore((state) => state.finish)
  const axisX = useStore((state) => state.axisX)
  const axisY = useStore((state) => state.axisY)
  const axisZ = useStore((state) => state.axisZ)
  const detail = useStore((state) => state.options?.detail ?? NO_STEPS)
  const { saveRecipe, openRecipe } = useStore.getState()
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  // What is left out of the recipe; the axes until asked for, as they are another station's.
  const [left, setLeft] = useState<RecipePart[]>(['axes'])
  const [open, setOpenNow] = useState(lastOpen)
  const file = useRef<HTMLInputElement>(null)
  const setOpen = (id: string) => {
    lastOpen = id
    setOpenNow(id)
  }
  // A recipe just saved or opened from a file is unfolded: what came of it is seen at once.
  const known = useRef<Set<string> | null>(null)
  const awaited = useRef(false)
  const arrived = useStore((state) => state.arrivedRecipe)
  useEffect(() => {
    if (arrived) setOpen(arrived)
  }, [arrived])
  useEffect(() => {
    const come = known.current && recipes.find((one) => !known.current!.has(one.id))
    known.current = new Set(recipes.map((one) => one.id))
    if (!come || !awaited.current) return
    awaited.current = false
    setOpen(come.id)
  }, [recipes])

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
  const saving = useRef(false)
  const save = async () => {
    // A double click is one recipe.
    if (saving.current) return
    saving.current = true
    awaited.current = true
    const kept = await saveRecipe(name.trim() || t('Recipe'), note, parts).finally(() => (saving.current = false))
    if (kept) {
      setName('')
      setNote('')
    }
  }
  const pickFile = () => file.current?.click()

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <aside className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-background p-3">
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
        <hr />
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(event) => {
            const picked = event.target.files?.[0]
            if (picked) openRecipe(picked)
            event.target.value = ''
          }}
        />
        <Button variant="outline" className="h-9 shrink-0" onClick={pickFile}>
          {t('Open a recipe file')}</Button>
        <p className="text-xs leading-snug text-muted-foreground">
          {t('Or drop a')}{' '}<code>.nyxd.json</code> {' '}{t('file anywhere on the page. A recipe from someone else only fills the forms; it makes nothing by itself.')}</p>
        <div className="sticky -bottom-3 -mx-3 -mb-3 mt-auto flex flex-col border-t bg-background p-3">
        <Button className={cn('h-9 shrink-0', DISABLED)} disabled={!worthIt} title={worthIt ? undefined : t('Nothing to save yet: the prompt is empty.')} onClick={() => void save()}>
          {t('Save as a recipe')}</Button>
        </div>
      </aside>
      <main className="scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto">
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
            <div className={cn(COLUMNS, 'sticky top-0 z-10 min-h-9 border-b bg-secondary text-xs font-semibold')}>
              <span className="col-span-2 font-normal tabular-nums text-muted-foreground max-xl:sr-only">{t('{0} {0|recipe|recipes}', recipes.length)}</span>
              <span className="max-xl:col-start-3">{t('Name')}</span>
              <span className="max-xl:hidden">{t('Checkpoint')}</span>
              <span>{t('What it needs')}</span>
              <span />
            </div>
            {recipes.map((recipe) => (
              <RecipeRow key={`${recipe.id}:${recipe.name}`} recipe={recipe} fresh={recipe.id === arrived} open={open === recipe.id} onOpen={(next) => setOpen(next ? recipe.id : '')} />
            ))}
          </>
        )}
      </main>
    </div>
  )
}
