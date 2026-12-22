import { test as base, expect } from '@playwright/test'
import { CONSENT_VERSION } from '../src/consent.js'

export { expect }

// An uncaught error in the page fails the test, even when the screen still looks right.
const watched = new WeakSet()
let collected = []
export function watchErrors(page) {
  if (watched.has(page)) return
  watched.add(page)
  page.on('pageerror', error => collected.push(error.stack || error.message))
}
export const test = base.extend({
  failOnPageError: [async ({ page }, use) => {
    collected = []
    watchErrors(page)
    await use()
    expect(collected, 'uncaught errors in the page').toEqual([])
  }, { auto: true }],
})

// Skips the first-launch notice for tests that are about something else.
export async function acceptConsent(page) {
  watchErrors(page)
  await page.addInitScript(version => {
    window.localStorage.setItem('ortayol-consent', JSON.stringify({ version, accepted_at: '2026-01-01T00:00:00.000Z' }))
    // The first-launch guide has its own test; other flows start with it already seen.
    if (!window.sessionStorage.getItem('ortayol-guide-test')) window.localStorage.setItem('ortayol-guide', '2')
    // Most flows test the search itself; start them on sample locations unless a test picks a mode.
    if (!window.localStorage.getItem('ortayol-input-mode')) window.localStorage.setItem('ortayol-input-mode', 'synthetic')
  }, CONSENT_VERSION)
}

/** Opens one of the four steps from the bar at the top. */
export const openStep = (page, name) => page.getByRole('navigation', { name: 'Adımlar' }).getByRole('button', { name: new RegExp(`^${name}`) }).click()

/** The part of the page that belongs to one step. */
export const stepOf = (page, title) => page.getByRole('region', { name: title, exact: true })

/** Starts the search; its button stands in the bar at the bottom of step 2 (and 3). */
export async function find(page) {
  await openStep(page, 'Kişiler')
  await page.getByRole('button', { name: 'Buluşma yerini bul', exact: true }).click()
}

/** Opens a closed row by its title. */
export async function unfold(scope, title) {
  const row = scope.locator('summary', { hasText: title })
  if (!(await row.evaluate(el => el.parentElement.open))) await row.click()
}

/** Opens a result: beside the cards on a wide screen, in a sheet over them on a phone. */
export async function openPlace(page, index = 0) {
  const card = page.locator('.recommendation-card .card-main').nth(index), name = await card.getByRole('heading').textContent()
  await card.click()
  const place = page.viewportSize().width >= 1100 ? page.getByRole('complementary', { name: 'Seçili öneri' }) : page.getByRole('dialog', { name, exact: true })
  await expect(place.getByRole('heading', { name, exact: true, level: 2 })).toBeVisible()
  return place
}

// Opens the "Ayrıntılı ayarlar" section of step 3 (sliders, filters, conditions).
export async function openMore(page) {
  await openStep(page, 'Öncelikler')
  await unfold(page, 'Ayrıntılı ayarlar')
}

/** The three sliders of the criteria: Puan, Fiyat, Yakınlık. */
export const criteria = page => page.locator('#priorities-step input[type=range]')

// Opens the optional "Kendi cümlenizle anlatın" panel of step 3.
export async function openWish(page) {
  await openStep(page, 'Öncelikler')
  await unfold(stepOf(page, 'Neye önem veriyorsunuz?'), 'Kendi cümlenizle anlatın')
}

// Opens transport and weight of every person in "Konumları ben gireyim" mode.
export async function openPeopleOptions(page) {
  for (const button of await page.locator('.person-more').all()) if (await button.getAttribute('aria-expanded') === 'false') await button.click()
}
