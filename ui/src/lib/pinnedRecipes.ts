import { create } from 'zustand'

import { t } from '@/lib/i18n'
import { useStore } from '@/store'
import type { Recipe } from '@/types'

/* The recipes pinned to Generate: which, and in what order. Only their ids are the pin; the names
 * are kept with them so that the row stands at once, before the recipes are read. */

export type PinnedRecipe = Pick<Recipe, 'id' | 'name'>
/** More would be a second list of recipes, not a row of the ones in daily use. */
export const MOST_PINNED = 5

const KEY = 'nyxdiffusion.pinned-recipes'

function kept(): PinnedRecipe[] {
  try {
    const list: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(list) ? list.filter((one) => typeof one?.id === 'string' && typeof one?.name === 'string').map(({ id, name }) => ({ id, name })) : []
  } catch {
    return []
  }
}

const usePins = create<{ pinned: PinnedRecipe[] }>(() => ({ pinned: kept() }))

function keep(pinned: PinnedRecipe[]) {
  usePins.setState({ pinned })
  try {
    window.localStorage.setItem(KEY, JSON.stringify(pinned))
  } catch {
    // Without storage they stand until the page is loaded anew.
  }
}

/** Those there are, under the names they have now. One deleted, or of an add-on that is off, is not among them. */
const there = (pinned: PinnedRecipe[], recipes: Recipe[], read: boolean) =>
  read ? pinned.flatMap(({ id }) => recipes.filter((one) => one.id === id).map(({ name }) => ({ id, name }))) : pinned

export function usePinnedRecipes(): PinnedRecipe[] {
  const pinned = usePins((state) => state.pinned)
  const recipes = useStore((state) => state.recipes)
  const read = useStore((state) => state.recipesRead)
  return there(pinned, recipes, read)
}

export const pinsFull = () => t('{0} of {0} are pinned: unpin one first', MOST_PINNED)

/** Pins a recipe after the others, or takes it off. One more than there is room for is not pinned: no other gives way to it. */
export function pinRecipe(id: string, on: boolean) {
  const { recipes, recipesRead } = useStore.getState()
  const now = there(usePins.getState().pinned, recipes, recipesRead)
  if (!on) return keep(now.filter((one) => one.id !== id))
  const recipe = recipes.find((one) => one.id === id)
  if (!recipe || now.length >= MOST_PINNED || now.some((one) => one.id === id)) return
  keep([...now, { id, name: recipe.name }])
}
