import { t } from '@/lib/i18n'
import { LAYOUTS, PARTS, arranged, columnsOf, layoutOf, type LayoutName, type PlaceName } from '@/lib/layout'
import { useStore } from '@/store'
import type { SavedSetup, Setup } from '@/types'

export const LAYOUT_WORDS: Record<LayoutName, [string, string]> = {
  standard: [t('Standard'), t('Every station and field')],
  minimal: [t('Minimal'), t('Generate, Fix and the library, few fields')],
  comics: [t('Comics'), t('Generation, Fix and Letter')],
  research: [t('Researcher'), t('X/Y/Z plot, statistics and merging')],
  video: [t('Video'), t('Opens on Video, sound beside it')],
}

const LAST = 'nyxdiffusion.layout'
/** The layout taken last, by the id of one of the app or the name of one's own. */
export function rememberLayout(name: string) {
  try {
    window.localStorage.setItem(LAST, name)
  } catch {
    /* then the page says the standard one was changed */
  }
}

const looks = (setup: Setup | null | undefined) =>
  JSON.stringify([setup?.start ?? '', ...(Object.keys(PARTS) as PlaceName[]).map((place) => [columnsOf(place, setup), arranged(place, setup)])])

/** What the page is laid out as now: the name, and whether something was changed since. The pins
 * of add-on stations do not count. */
export function nowLayout(setup: Setup | null | undefined, saved: SavedSetup[]): { name: string; changed: boolean } {
  const bare = setup?.addonPins ? { ...setup, addonPins: undefined } : setup
  const last = window.localStorage.getItem(LAST) ?? ''
  const own = saved.find((one) => one.name === last && looks(one) === looks(bare)) ?? saved.find((one) => looks(one) === looks(bare))
  if (own && last === own.name) return { name: own.name, changed: false }
  const built = layoutOf(bare)
  if (built) return { name: LAYOUT_WORDS[built][0], changed: false }
  if (own) return { name: own.name, changed: false }
  if (saved.some((one) => one.name === last)) return { name: last, changed: true }
  return { name: LAYOUT_WORDS[(last in LAYOUTS ? last : 'standard') as LayoutName][0], changed: true }
}

/** Put a layout that comes with the app on the page; the one before can be had back. The pinned
 * stations of add-ons stay. */
export function takeLayout(name: LayoutName) {
  const { options, setSetup } = useStore.getState()
  const before = options?.setup ?? null
  const layout = LAYOUTS[name]
  const pins = before?.addonPins
  const next = pins?.length ? { ...(layout ?? { kind: 'nyxdiffusion-setup' as const, version: 1, name: '', note: '', known: [], places: {} }), addonPins: pins } : layout
  void setSetup(next).then(() => {
    rememberLayout(name)
    const notice = t('Layout: {0}', LAYOUT_WORDS[name][0])
    useStore.setState({ notice, noticeUndo: { notice, run: () => void useStore.getState().setSetup(before) } })
  })
}
