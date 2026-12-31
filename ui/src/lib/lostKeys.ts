import { api } from '@/api'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'

const NAMES = { civitai: t('Civitai key'), huggingface: t('Hugging Face token'), proxy: t('Proxy password') }

/** After the start: keys that are kept and cannot be read here (another user of the computer, another
 * computer, a damaged file) are named, and the way to give them again is one press. It stays until then. */
export const sayLostKeys = () =>
  void api.lostKeys().then(({ lost }) => {
    if (!lost.length) return
    const notice = t('Kept, but cannot be read here: {0}.', lost.map((one) => NAMES[one]).join(', '))
    const first = lost[0]
    const run = () => (first === 'proxy' ? useStore.getState().showSettings('connection', '[data-setting="proxy"]') : useStore.getState().askKey(first))
    useStore.setState({ notice, noticeUndo: { notice, label: t('Type it in again'), aside: true, stays: true, run } })
  }, () => undefined)
