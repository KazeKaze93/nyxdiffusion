import { api } from '@/api'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'

/** Put a text on the clipboard and say so; where it cannot be, that is said. */
export async function copyText(text: string, notice: string) {
  try {
    await navigator.clipboard.writeText(text)
    useStore.setState({ notice, noticeUndo: null })
  } catch {
    useStore.setState({ notice: t('The clipboard is not available here.'), noticeUndo: null })
  }
}

/** All the data of a picture, in the words of its file: the server writes them for both. */
export async function copyMetadata(of: Parameters<typeof api.metadata>[0]) {
  try {
    await copyText((await api.metadata(of)).text, t('All metadata copied.'))
  } catch (error) {
    useStore.setState({ error: error instanceof Error ? error.message : String(error) })
  }
}
