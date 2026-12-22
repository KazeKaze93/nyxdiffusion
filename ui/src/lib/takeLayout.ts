import { t } from '@/lib/i18n'
import { LAYOUTS, type LayoutName } from '@/lib/layout'
import { useStore } from '@/store'

export const LAYOUT_WORDS: Record<LayoutName, [string, string]> = {
  standard: [t('Standard'), t('Every station and field')],
  minimal: [t('Minimal'), t('Generate, Fix and the library, few fields')],
  artist: [t('Artist'), t('Generation and Fix')],
  comics: [t('Comics'), t('Generation, Fix and Letter')],
  research: [t('Researcher'), t('X/Y/Z plot, statistics and merging')],
  video: [t('Video'), t('Opens on Video, sound beside it')],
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
    const notice = t('Layout: {0}', LAYOUT_WORDS[name][0])
    useStore.setState({ notice, noticeUndo: { notice, run: () => void useStore.getState().setSetup(before) } })
  })
}
