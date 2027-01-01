import { expect, test, type Page } from '@playwright/test'

import { artistsOf, bareArtists, matching, TAGS_USUAL } from '../src/lib/suggest'
import { goTo, open } from './helpers'

// Anima reads an artist only as `@name`: the tags offered put it in so, and one written without it is said.

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))

const TAGS: [string, number, number, string][] = [
  ['kantoku', 1, 2200, 'afterschool_of_the_5th_year'],
  ['kantai_collection', 3, 500000, ''],
  ['kani_(crab)', 1, 90, ''],
  ['long_hair', 0, 5100000, ''],
  ['@_@', 0, 9000, ''],
]

/** The page with every model an Anima, or as the engine has them. */
async function with_(page: Page, anima: boolean) {
  await page.route('**/nyxdiffusion/tags/list', (route) => route.fulfill({ json: { tags: TAGS, sources: [], folder: '' } }))
  await page.route('**/nyxdiffusion/options', async (route) => {
    const answer = await route.fetch()
    const json = await answer.json()
    const own = { steps: 30, cfg: 4, sampler: json.samplers[0], scheduler: json.schedulers[0], width: 1024, height: 1024, family: 'anima', blocks: 28 }
    await route.fulfill({ response: answer, json: anima ? { ...json, modelDefaults: Object.fromEntries(json.models.map((name: string) => [name, own])) } : json })
  })
  await open(page)
  await goTo(page, 'Generate')
}
const prompt = (page: Page) => page.locator('aside').getByLabel('Prompt', { exact: true })
const offered = (page: Page) => page.getByRole('listbox', { name: 'Tags to put in' }).getByRole('option')
const note = (page: Page) => page.locator('aside [data-bare-artists]')

test('[UI-143] on Anima an artist of the tag list goes in with @, found by the name and by @ alike', async ({ page }) => {
  await with_(page, true)
  const field = prompt(page)
  await field.fill('')
  await field.pressSequentially('1girl, kan')
  await expect(offered(page).filter({ hasText: '@kantoku' })).toHaveCount(1)
  await expect(offered(page).filter({ hasText: /^kantai collection/ })).toHaveCount(1)
  await field.fill('')
  await field.pressSequentially('1girl, @kan')
  await expect(offered(page)).toHaveText([/^@kantoku/, /^@kani \\\(crab\\\)/])
  await page.keyboard.press('Enter')
  await expect(field).toHaveValue('1girl, @kantoku, ')
  await expect(note(page)).toHaveCount(0)
  // What is sent is what stands there.
  const sent = page.waitForRequest((one) => one.url().endsWith('/nyxdiffusion/sheet') && one.method() === 'POST')
  await page.getByRole('button', { name: /^Generate/ }).last().click()
  expect((await sent).postDataJSON().request.prompt).toContain('@kantoku')
  await field.fill('')
})

test('[UI-144] with another model an artist goes in by its bare name, and nothing is said of it', async ({ page }) => {
  await with_(page, false)
  const field = prompt(page)
  await field.fill('')
  await field.pressSequentially('kanto')
  await expect(offered(page)).toHaveText([/^kantoku/])
  await page.keyboard.press('Enter')
  await expect(field).toHaveValue('kantoku, ')
  await field.pressSequentially('@kan')
  await page.waitForTimeout(800)
  await expect(offered(page)).toHaveCount(0)
  await expect(note(page)).toHaveCount(0)
  await field.fill('')
})

test('[UI-145] on Anima an artist already written without @ is named, and the words are left as they are', async ({ page }) => {
  await with_(page, true)
  const field = prompt(page)
  await field.fill('1girl, (kantoku:1.2), kani \\(crab\\), long hair')
  await expect(note(page)).toHaveText('Anima follows an artist only with @ before the name, such as @kantoku. Without it here: kantoku, kani \\(crab\\).')
  await expect(field).toHaveValue('1girl, (kantoku:1.2), kani \\(crab\\), long hair')
  await field.fill('1girl, (@kantoku:1.2), long hair')
  await expect(note(page)).toHaveCount(0)
  await field.fill('')
})

test('[UI-146] artists are told from the words by whole tags alone', () => {
  const artists = artistsOf(TAGS)
  const bare = (text: string) => bareArtists(text, artists)
  expect(bare('by Kantoku, KANTOKU, [kantoku:kani_\\(crab\\):0.5]')).toEqual(['Kantoku', 'kani_\\(crab\\)'])
  expect(bare('kantoku style, a girl drawn by kantoku, <lora:kantoku:1>, {sg:x:kantoku}, @kantoku, @_@')).toEqual([])
  expect(bare('')).toEqual([])
  const texts = (typed: string, marked: boolean) => matching(TAGS, typed, TAGS_USUAL, marked).map((one) => one.text)
  // The kaomoji that begins with @ is found as before; one letter after the @ is as few as one letter alone.
  expect(texts('@_', true)).toEqual(['@_@'])
  expect(texts('@k', true)).toEqual([])
  expect(texts('@kan', false)).toEqual([])
  expect(texts('afterschool', true)).toEqual(['@kantoku'])
})
