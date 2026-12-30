import { useEffect, useRef, useState } from 'react'
import { ImageOff, ImagePlus, Loader2, Search } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Labeled } from '@/components/Sheet'
import { fileSize } from '@/lib/fileSize'
import { t } from '@/lib/i18n'
import { saveFile } from '@/lib/saving'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Handout, HandoutExample, Recipe, RecipePart } from '@/types'
import { contents, FILE_WORDS, pageOf, wayOf } from './contents'
import { ExamplePicture, PageLink, RecipeWindow } from './parts'

const NO_STEPS: { name: string }[] = []
const TILE = 'flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-background text-muted-foreground outline-none hover:border-input focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring'

/** The window a recipe is handed over in: what goes into its file, seen before it is made. */
export function RecipeHandout({ recipe, onClose }: { recipe: Recipe; onClose: () => void }) {
  const detail = useStore((state) => state.options?.detail ?? NO_STEPS)
  const pictures = recipe.pictures ?? []
  const [example, setExample] = useState<HandoutExample | null>(recipe.example ? { own: true } : pictures.length ? { picture: pictures[0] } : null)
  const [sent, setSent] = useState<{ token: string; url: string } | null>(null)
  const [adult, setAdult] = useState(!!recipe.example?.adult)
  const [note, setNote] = useState(recipe.note)
  const held = contents(recipe, detail)
  const [left, setLeft] = useState<RecipePart[]>([])
  const [inputs, setInputs] = useState<{ for: string; at: number }[]>([])
  const [pages, setPages] = useState<{ sha256: string; page: Handout['files'][number]['page'] }[]>([])
  const [now, setNow] = useState<Handout | null>(null)
  const [saving, setSaving] = useState(false)
  const [stopped, setStopped] = useState(false) // the hashes that were not read stay out
  const [finding, setFinding] = useState<'' | 'going' | 'done'>('')
  const [error, setError] = useState('')
  const upload = useRef<HTMLInputElement>(null)

  const parts = held.map((one) => one.part).filter((part) => !left.includes(part))
  // Everything it holds: no list of parts, so that what has no line here (a preset of colours) goes too.
  const asked = JSON.stringify({ id: recipe.id, parts: left.length ? parts : undefined, note, example: example && { ...example, adult }, inputs, pages })
  // The file as it would be now, measured as something is changed and while its models are read.
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    let gone = false
    const timer = window.setTimeout(
      () => {
        void api.handout({ ...JSON.parse(asked), read: !stopped, stop: stopped, save: saving }).then(
          (made) => {
            if (gone) return
            setNow(made)
            setError('')
            if (made.token) {
              setSaving(false)
              saveFile(api.handoutUrl(made.token), made.name)
              void useStore.getState().loadRecipes()
            } else if (made.reading && !stopped) setTurn((one) => one + 1)
          },
          (failed: Error) => {
            if (gone) return
            setSaving(false)
            setError(failed.message)
          },
        )
      },
      turn ? 400 : 150,
    )
    return () => {
      gone = true
      window.clearTimeout(timer)
    }
  }, [asked, saving, stopped, turn])
  useEffect(
    () => () => {
      void api.handout({ id: recipe.id, stop: true }).catch(() => undefined)
    },
    [recipe.id],
  )
  const url = sent?.url
  useEffect(() => () => (url ? URL.revokeObjectURL(url) : undefined), [url])

  const take = async (file: File) => {
    try {
      const { token } = await api.handoutExample(file)
      setSent({ token, url: URL.createObjectURL(file) })
      setExample({ token })
      setError('')
    } catch (failed) {
      setError((failed as Error).message)
    }
  }
  const unpaged = (now?.files ?? []).filter((file) => file.sha256 && !file.page)
  const find = async () => {
    setFinding('going')
    try {
      const { found } = await api.findRecipeFiles(unpaged.map((file) => file.sha256!))
      setPages([...pages, ...Object.entries(found).map(([sha256, one]) => ({ sha256, page: { site: 'civitai' as const, model: one.model, version: one.version } }))])
      setFinding('done')
      setError('')
    } catch (failed) {
      setFinding('')
      setError((failed as Error).message)
    }
  }
  const same = (one: HandoutExample | null) => JSON.stringify(one) === JSON.stringify(example)
  const tile = (one: HandoutExample, src: string, label: string, blurred = false) => (
    <button key={src} type="button" aria-pressed={same(one)} aria-label={label} title={label} onClick={() => setExample(one)} className={cn(TILE, same(one) && 'ring-2 ring-primary-strong')}>
      <img src={src} alt="" draggable={false} className={cn('h-full w-full object-cover', blurred && 'blur-md')} />
    </button>
  )
  const own = api.recipeExampleUrl(recipe.id)
  const src = !example ? '' : example.own ? own : example.token ? (sent?.url ?? '') : api.imageUrl(example.picture!, 'full')

  return (
    <RecipeWindow
      title={t('Hand over the recipe')}
      about={recipe.name}
      onClose={onClose}
      left={
        <>
          <h3 className="text-sm font-semibold">{t('Example')}</h3>
          {src ? (
            <ExamplePicture src={src} adult={example?.own && recipe.example?.adult} className="min-h-24 flex-1" />
          ) : (
            <div className="flex min-h-24 flex-1 flex-col items-center justify-center gap-2 rounded-md bg-background text-xs text-muted-foreground">
              <ImageOff className="size-5" aria-hidden />
              {t('Without an example')}
            </div>
          )}
          <div role="group" aria-label={t('Example')} className="flex flex-wrap gap-1.5">
            {recipe.example && tile({ own: true }, own, t('The author’s example'), recipe.example.adult)}
            {pictures.map((id, index) => tile({ picture: id }, api.imageUrl(id, 'thumb'), t('Picture {0} of {1}', index + 1, pictures.length)))}
            {sent && tile({ token: sent.token }, sent.url, t('Your own picture'))}
            <button type="button" className={TILE} aria-label={t('A picture from a file')} title={t('A picture from a file')} onClick={() => upload.current?.click()}>
              <ImagePlus className="size-4" aria-hidden />
            </button>
            <button type="button" aria-pressed={!example} className={cn(TILE, !example && 'ring-2 ring-primary-strong')} aria-label={t('Without an example')} title={t('Without an example')} onClick={() => setExample(null)}>
              <ImageOff className="size-4" aria-hidden />
            </button>
            <input
              ref={upload}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) void take(file)
                event.target.value = ''
              }}
            />
          </div>
          <p className="min-h-4 text-xs tabular-nums text-muted-foreground">{now?.example ? `${now.example.width} × ${now.example.height} · ${fileSize(now.example.size)}` : ''}</p>
          {example && (
            <label className="flex cursor-pointer items-start gap-2 text-xs" title={t('It opens blurred, until pressed')}>
              <input type="checkbox" className="mt-px" checked={adult} onChange={(event) => setAdult(event.target.checked)} />
              {t('The example is 18+')}
            </label>
          )}
        </>
      }
      foot={
        <>
          <Button disabled={!now || saving || now.tooLarge} onClick={() => setSaving(true)}>
            {saving && <Loader2 className="animate-spin" aria-hidden />}
            {t('Save the file')}</Button>
          {saving && (
            <Button variant="outline" onClick={() => setSaving(false)}>{t('Cancel')}</Button>
          )}
          <span role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">
            {now && [now.name, fileSize(now.size)].join(' · ')}
            {now?.tooLarge ? <span className="text-destructive"> · {t('more than 4 MB: leave some of the pictures out')}</span> : now?.reading && ` · ${saving ? t('will be saved once the hashes are read') : t('the hashes are being read')}`}
          </span>
        </>
      }
    >
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <Labeled label={t('Note')} hint={t('For whoever opens the recipe: what it is for, what to change')}>
        {(id) => (
          <textarea id={id} rows={2} maxLength={600} value={note} onChange={(event) => setNote(event.target.value)} className="block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring" />
        )}
      </Labeled>
      <section aria-label={t('What it holds')} className="flex flex-col gap-1.5">
        <h3 className="text-sm font-semibold">{t('What it holds')}</h3>
        <div className="grid grid-cols-2 gap-x-4">
          {held.map(({ part, label, text }) => (
            <label key={part} className="flex min-h-7 cursor-pointer items-center gap-2 text-sm" title={text}>
              <input type="checkbox" checked={!left.includes(part)} onChange={(event) => setLeft(event.target.checked ? left.filter((one) => one !== part) : [...left, part])} />
              {label}
            </label>
          ))}
        </div>
        {!!now?.random?.length && (
          <p data-random className="break-words text-xs leading-snug text-warning">
            {t('Random styles do not go along: {0}. Where no pack has {1|this category|these categories}, nothing is drawn from {1|it|them}.', now.random.join(', '), now.random.length)}
          </p>
        )}
        {!!now?.lists?.length && (
          <p data-lists className="break-words text-xs leading-snug text-warning">
            {t('Wildcard lists do not go along: {0}. Where there is no list of that name, the words stay as they are written.', now.lists.join(', '))}
          </p>
        )}
      </section>
      {!!now?.inputs.length && (
        <section aria-label={t('Pictures it was made from')} className="flex flex-col gap-1.5">
          <h3 className="text-sm font-semibold">{t('Pictures it was made from')}</h3>
          <div className="grid grid-cols-2 gap-x-4 gap-y-2">
            {now.inputs.map((one) => {
              const chosen = inputs.some((input) => input.for === one.for && input.at === one.at)
              return (
                <label key={`${one.for}:${one.at}`} className="flex cursor-pointer items-center gap-2 text-sm">
                  <img src={one.picture} alt="" className="size-10 shrink-0 rounded object-cover" />
                  <input type="checkbox" checked={chosen} onChange={(event) => setInputs(event.target.checked ? [...inputs, { for: one.for, at: one.at }] : inputs.filter((input) => input.for !== one.for || input.at !== one.at))} />
                  <span className="min-w-0">
                    {one.for === 'refs' ? t('Reference: {0}', wayOf(one.what)) : `ControlNet: ${wayOf(one.what)}`}
                    <span className="block text-xs tabular-nums text-muted-foreground">+ {fileSize(one.size)}</span>
                  </span>
                </label>
              )
            })}
          </div>
          <p className="text-xs text-muted-foreground">{t('If they show someone’s face or someone else’s work, it goes along with the file.')}</p>
        </section>
      )}
      {!!now?.files.length && (
        <section aria-label={t('Model files')} className="flex flex-col">
          <div className="flex min-h-8 items-center gap-2 pb-1">
            <h3 className="shrink-0 text-sm font-semibold">{t('Model files')}</h3>
            <span className="min-w-0 flex-1 text-xs text-muted-foreground">{t('their name, size, hash and page go, not the files themselves')}</span>
            {now.reading && !stopped && (
              <Button size="sm" variant="outline" onClick={() => setStopped(true)}>{t('Go without the hashes')}</Button>
            )}
            {unpaged.length > 0 && (!now.reading || stopped) && finding !== 'done' && (
              <Button size="sm" variant="outline" disabled={finding === 'going'} onClick={() => void find()} title={t('Sends Civitai the hashes of these files and nothing else')}>
                {finding ? <Loader2 className="animate-spin" aria-hidden /> : <Search aria-hidden />}
                {t('Find their pages')}</Button>
            )}
          </div>
          <ul>
            {now.files.map((file) => (
              <li key={`${file.kind}:${file.name}`} className="grid min-h-8 grid-cols-[5.5rem_minmax(0,1fr)_auto_6.5rem] items-center gap-x-3 border-b border-border py-1 text-sm last:border-b-0" data-file={file.state}>
                <span className="text-xs text-muted-foreground">{FILE_WORDS[file.kind]}</span>
                <span className="truncate" title={file.name}>{file.name}</span>
                <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">{file.size ? fileSize(file.size) : ''}</span>
                <span className="flex min-w-0 justify-end text-right text-xs tabular-nums text-muted-foreground">
                  {file.state === 'reading' && !stopped ? (
                    t('hash: {0}%', file.total ? Math.floor(((file.done ?? 0) / file.total) * 100) : 0)
                  ) : file.page ? (
                    <PageLink href={pageOf(file.page)}>{file.page.site === 'civitai' ? 'Civitai' : 'Hugging Face'}</PageLink>
                  ) : file.state === 'unknown' || file.state === 'reading' ? (
                    <span title={t('Without a hash the file goes by its name alone')}>{t('no hash')}</span>
                  ) : (
                    t('no page')
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </RecipeWindow>
  )
}
