import { api } from '@/api'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'

const NAMES = { civitai: t('Civitai key'), huggingface: t('Hugging Face token'), proxy: t('Proxy password') }

type Lost = keyof typeof NAMES

function say(lost: Lost[]) {
  if (!lost.length) return
  const [first, ...rest] = lost
  const notice = t('Kept, but cannot be read here: {0}.', lost.map((one) => NAMES[one]).join(', '))
  const run = () => {
    if (first === 'proxy') useStore.getState().showSettings('connection', '[data-setting="proxy"]')
    else useStore.getState().askKey(first)
    say(rest)
  }
  useStore.setState({ notice, noticeUndo: { notice, label: t('Type it in again'), aside: true, stays: true, run } })
}

/** After the start: keys that are kept and cannot be read here (another user of the computer, another
 * computer, a damaged file) are named, and the way to give them again is one press for each. It stays
 * until then. */
export const sayLostKeys = () => void api.lostKeys().then(({ lost }) => say(lost), () => undefined)
