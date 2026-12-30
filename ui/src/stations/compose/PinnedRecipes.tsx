import { useEffect, useState } from 'react'
import { BookmarkPlus } from 'lucide-react'

import { FOCUS } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { t } from '@/lib/i18n'
import { usePinnedRecipes } from '@/lib/pinnedRecipes'
import { cn } from '@/lib/utils'
import { SaveRecipeWindow } from '@/stations/recipes/SaveRecipe'
import { useStore } from '@/store'

/** The recipes in daily use, one press each, and the way to keep what the form has now as one more. */
export function PinnedRecipes() {
  const pinned = usePinnedRecipes()
  const [saving, setSaving] = useState(false)
  // Read once: a recipe renamed or deleted elsewhere is known from the list itself.
  const wanted = pinned.length > 0 || saving
  const read = useStore((state) => state.recipesRead)
  useEffect(() => {
    if (wanted && !read) void useStore.getState().loadRecipes()
  }, [wanted, read])
  return (
    <div role="group" aria-label={t('Pinned recipes')} className="flex flex-wrap items-center gap-1.5">
      {pinned.map(({ id, name }) => (
        <Chip key={id} label={name} title={`${name}\n${t('Fills in the prompt and settings. Nothing is generated until you ask.')}`} className="max-w-[180px]" onClick={() => void useStore.getState().useRecipe(id)} />
      ))}
      <button
        type="button"
        title={t('Save the current settings as a recipe')}
        onClick={() => setSaving(true)}
        className={cn('flex h-7 items-center gap-1.5 rounded-md border border-dashed border-input px-2 text-xs text-muted-foreground hover:border-foreground/40 hover:bg-accent hover:text-foreground', FOCUS)}
      >
        <BookmarkPlus aria-hidden className="size-3.5 shrink-0" />
        {t('Save…')}
      </button>
      {saving && <SaveRecipeWindow onClose={() => setSaving(false)} />}
    </div>
  )
}
