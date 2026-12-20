import { expect, type APIRequestContext, type Page } from '@playwright/test'

/** The button of a station in the rail. */
export const station = (page: Page, name: string) => page.getByRole('navigation', { name: 'Stations' }).getByRole('button', { name, exact: true }).first()

/** The station the page is on. */
export const current = (page: Page) => page.getByRole('navigation', { name: 'Stations' }).locator('[aria-current]')

export async function goTo(page: Page, name: string) {
  await station(page, name).click()
  await expect(current(page)).toHaveText(name)
}

/** Open the page and wait until it has opened on a station. */
export async function open(page: Page) {
  await page.goto('/nyxdiffusion/ui')
  await expect(current(page)).toBeVisible()
}

/** Wait until no job is waiting or running. */
export async function settled(request: APIRequestContext) {
  await expect
    .poll(async () => {
      const { jobs } = await (await request.get('/nyxdiffusion/jobs')).json()
      return jobs.some((job: { state: string }) => job.state === 'waiting' || job.state === 'running')
    }, { timeout: 30_000 })
    .toBe(false)
}

/** Make a sheet through the server, behind the page's back, and wait for it. */
export async function makeSheet(request: APIRequestContext, prompt: string, count = 2) {
  const { settings } = await (await request.get('/nyxdiffusion/options')).json()
  const answer = await request.post('/nyxdiffusion/sheet', { data: { request: { ...settings, prompt, count, cards: [], refs: [] } } })
  expect(answer.ok()).toBe(true)
  await settled(request)
}

/** The sheets as the server has them, newest first. */
export async function sheets(request: APIRequestContext) {
  const { sheets: found } = await (await request.get('/nyxdiffusion/library')).json()
  return found as { id: string; deletable: number; pictures: { id: string; picked: boolean; rejected: boolean }[] }[]
}

/** The floating notice of the page. */
export const notice = (page: Page) => page.getByRole('status').filter({ hasNotText: /^$/ })

/** Choose in one of the page's lists (never the browser's own select): press the field, then
 * the option by its words. */
export async function choose(page: Page, field: import('@playwright/test').Locator, option: string | RegExp) {
  await field.click()
  await page.getByRole('option', typeof option === 'string' ? { name: option, exact: true } : { name: option }).click()
  await expect(page.getByRole('listbox')).toHaveCount(0)
}
