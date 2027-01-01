import { useEffect, useState } from 'react'
import { Check, Loader2, TriangleAlert } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'
import type { Recipe, RecipeFile, RecipeRead } from '@/types'
import { FILE_WORDS, isHere } from './contents'
import { RecipeWindow } from './parts'

/** What a recipe of the list needs and has not here; its files are compared as in the window of one recipe. */
function Lacks({ recipe }: { recipe: Recipe }) {
  const [files, setFiles] = useState<RecipeFile[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let left = false
    let timer = 0
    const look = async (read?: true) => {
      try {
        const now = (await api.recipeFiles({ recipe, ...(read && { read }) })).files
        if (left) return
        setFiles(now)
        if (now.some((one) => one.state === 'reading')) timer = window.setTimeout(() => void look(), 1000)
      } catch (error) {
        if (!left) setError((error as Error).message)
      }
    }
    void look(true)
    return () => {
      left = true
      window.clearTimeout(timer)
      void api.recipeFiles({ recipe, stop: true }).catch(() => undefined)
    }
  }, [recipe])
  if (error) return <p className="break-words text-xs text-destructive">{error}</p>
  if (!files || files.some((one) => one.state === 'reading'))
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
        {t('Looking for its files…')}
      </p>
    )
  const gone = files.filter((one) => !isHere(one))
  if (!gone.length)
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Check className="size-3.5 shrink-0 text-chosen" aria-hidden />
        {t('Everything it needs is here')}
      </p>
    )
  return (
    <div className="flex items-start gap-1.5 text-xs">
      <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" aria-hidden />
      <div className="min-w-0">
        <p>{t('{0} of {1} files are missing here', gone.length, files.length)}</p>
        <ul className="text-muted-foreground">
          {gone.map((one) => (
            <li key={`${one.kind}:${one.name}`} className="break-words">{FILE_WORDS[one.kind]}: {one.name}</li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/** The window of several recipe files: each with what is missing for it, and one button for all. A file
 * that cannot be read is named and left out. Nothing is kept until the button is pressed. */
export function RecipesReading({ files }: { files: File[] }) {
  const [read, setRead] = useState<(RecipeRead | Error)[]>([])
  const [busy, setBusy] = useState(false)
  const close = () => useStore.setState({ openedRecipes: null })
  useEffect(() => {
    let left = false
    void (async () => {
      const found: (RecipeRead | Error)[] = []
      for (const file of files) {
        found.push(await api.readRecipe(file).catch((error: Error) => error))
        if (left) return
        setRead([...found])
      }
    })()
    return () => {
      left = true
    }
  }, [files])
  const good = files.filter((_, at) => read[at] && !(read[at] instanceof Error))
  const done = read.length === files.length
  const take = async () => {
    setBusy(true)
    await useStore.getState().takeRecipes(good)
    close()
  }
  return (
    <RecipeWindow
      title={t('Recipes from files')}
      about={t('{0} {0|file|files}', files.length)}
      onClose={close}
      foot={
        <>
          <Button disabled={!done || !good.length || busy} title={done && !good.length ? t('None of these files is a recipe') : undefined} onClick={() => void take()}>
            {done ? t('Import {0} {0|recipe|recipes}', good.length) : t('Reading {0}…', files[read.length].name)}
          </Button>
          <span className="min-w-0 flex-1 text-xs text-muted-foreground">{done && good.length < files.length ? t('Left out: {0}', files.length - good.length) : ''}</span>
        </>
      }
    >
      <ul className="flex flex-col">
        {files.map((file, at) => {
          const one = read[at]
          return (
            <li key={at} className="flex flex-col gap-1 border-b border-border py-2 first:pt-0 last:border-b-0 last:pb-0">
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                {one && !(one instanceof Error) && <span className="min-w-0 break-words text-sm font-semibold">{one.recipe.name}</span>}
                <span className="min-w-0 break-words text-xs text-muted-foreground">{file.name}</span>
              </div>
              {one instanceof Error ? (
                <p role="alert" className="break-words text-xs text-destructive">{one.message}</p>
              ) : one ? (
                <>
                  {one.newer && <p className="break-words text-xs text-muted-foreground">{one.newer.length ? t('The file is of a newer version. Not read: {0}', one.newer.join(', ')) : t('The file is of a newer version. All of it was read.')}</p>}
                  <Lacks recipe={one.recipe} />
                </>
              ) : null}
            </li>
          )
        })}
      </ul>
    </RecipeWindow>
  )
}
