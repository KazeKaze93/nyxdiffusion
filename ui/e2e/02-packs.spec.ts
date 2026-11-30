import { expect, test, type Page } from '@playwright/test'

import { goTo, open } from './helpers'

// The pack list on Compose (handoff 10): the chevron only folds; the name chooses the pack and,
// from one of its categories, goes back to the whole pack.
const nav = (page: Page) => page.getByRole('navigation', { name: 'Packs of cards' })
const name = (page: Page, pack: string) => nav(page).getByRole('button', { name: new RegExp(`^${pack} \\d+$`) })
const chevron = (page: Page, pack: string) => nav(page).getByRole('button', { name: new RegExp(`the categories of ${pack}$`) })
const category = (page: Page, label: string) => nav(page).getByRole('button', { name: new RegExp(`^${label} \\d+$`) })
const headings = (page: Page) => page.locator('main h3')

test('the pack row: the name chooses, the chevron only folds', async ({ page }) => {
  await open(page)
  await goTo(page, 'Compose')

  // A pack not chosen: chosen and unfolded.
  await name(page, 'creatures').click()
  await expect(chevron(page, 'creatures')).toHaveAttribute('aria-expanded', 'true')
  await expect(headings(page)).toHaveText([/^CREATURE/, /^PLACE/, /^LIGHT/])

  // A category, then the name: the whole pack again, in one click, still unfolded.
  await category(page, 'PLACE').click()
  await expect(headings(page)).toHaveText([/^PLACE/])
  await name(page, 'creatures').click()
  await expect(headings(page)).toHaveText([/^CREATURE/, /^PLACE/, /^LIGHT/])
  await expect(chevron(page, 'creatures')).toHaveAttribute('aria-expanded', 'true')

  // The name of the chosen pack with no category: folds, then unfolds.
  await name(page, 'creatures').click()
  await expect(chevron(page, 'creatures')).toHaveAttribute('aria-expanded', 'false')
  await expect(category(page, 'CREATURE')).toHaveCount(0)
  await name(page, 'creatures').click()
  await expect(chevron(page, 'creatures')).toHaveAttribute('aria-expanded', 'true')

  // The chevron with a category as the filter: folds, the filter and the grid stay.
  await category(page, 'CREATURE').click()
  await chevron(page, 'creatures').click()
  await expect(chevron(page, 'creatures')).toHaveAttribute('aria-expanded', 'false')
  await expect(headings(page)).toHaveText([/^CREATURE/])
  await expect(name(page, 'creatures')).toHaveAttribute('aria-pressed', 'true')

  // The chevron of a pack not chosen: unfolds it; what is chosen and the grid stay.
  await chevron(page, 'adventure').click()
  await expect(chevron(page, 'adventure')).toHaveAttribute('aria-expanded', 'true')
  await expect(name(page, 'adventure')).toHaveAttribute('aria-pressed', 'false')
  await expect(headings(page)).toHaveText([/^CREATURE/])

  // All packs: as always.
  await nav(page).getByRole('button', { name: /^All packs \d+$/ }).click()
  await expect(headings(page)).toHaveCount(6)
})

test('the chevron and the name are two stops for the keyboard', async ({ page }) => {
  await open(page)
  await goTo(page, 'Compose')
  await chevron(page, 'creatures').focus()
  await page.keyboard.press('Enter')
  await expect(chevron(page, 'creatures')).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Tab')
  await expect(name(page, 'creatures')).toBeFocused()
  await page.keyboard.press('Space')
  await expect(name(page, 'creatures')).toHaveAttribute('aria-pressed', 'true')
})
