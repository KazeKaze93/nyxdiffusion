import { api } from '@/api'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'
import type { Picture } from '@/types'

type Invoke = (command: string, args?: unknown) => Promise<unknown>
/** The app's own window, when the page is in it; undefined in a browser. Asked anew each time. */
export const shell = () => (window as unknown as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__?.core?.invoke

/** A file the app's window wrote (app/src-tauri, downloads.rs). */
export interface SavedFile {
  number: number
  name: string
  folder: string
  /** In the system's own folder of downloads. */
  usual: boolean
  /** The folder chosen for it, when that one could not be used. */
  lost?: string | null
}
const SAVED = 'nyx-saved'
/** Pictures were handed to a browser, which does not say what became of them. */
export const SENT = 'nyx-sent'
/** How long several files of one press are waited for, to be told in one message. */
const TOGETHER_MS = 500

const folderWords = (file: SavedFile) => (file.usual ? t('Downloads folder') : file.folder)
export const lostWords = (folder: string) => t('The folder {0} cannot be used now.', folder)
/** Where the files went, in one sentence, and which chosen folder did not take them. */
export const savedWords = (files: SavedFile[]) => {
  const lost = files.find((file) => file.lost)?.lost
  return lost ? `${goneTo(files).replace(/[.。]?$/, '.')} ${lostWords(lost)}` : goneTo(files)
}
const goneTo = (files: SavedFile[]) =>
  files.length === 1 ? t('{0} saved in {1}.', files[0].name, folderWords(files[0])) : t('{0} {0|file|files} saved in {1}.', files.length, folderWords(files[files.length - 1]))
export const showSaved = (file: SavedFile) =>
  void shell()?.('show_saved', { number: file.number }).catch(() => useStore.setState({ error: t('The file is not there any more: it was moved or deleted.'), notice: '' }))

/** Put a picture on the clipboard, this very version, to paste it into another program. */
export async function copyPicture(id: string) {
  try {
    const read = async () => {
      const answer = await fetch(api.imageUrl(id, 'full'))
      if (!answer.ok) throw new Error(String(answer.status))
      return new Blob([await answer.arrayBuffer()], { type: 'image/png' })
    }
    // Handed over before it is read: the window allows it only in the moment of the press.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': read() })])
    useStore.setState({ error: '', notice: t('Picture copied.'), noticeUndo: null })
  } catch {
    useStore.setState({ error: t('The picture could not be copied. Download it instead.'), notice: '' })
  }
}
/** Whether the file of a picture can be shown in its folder: in the window of the program. */
export const canShow = () => !!shell()
/** The file of a picture, this very version, shown in the folder of the library. */
export const showPicture = (id: string) =>
  void shell()?.('show_picture', { id }).catch(() => useStore.setState({ error: t('The file is not there any more: it was moved or deleted.'), notice: '' }))

/** Hear of every file the app's window writes, whichever button it came from. */
export function onSaved(hear: (file: SavedFile | null) => void) {
  const on = (event: Event) => {
    const told = (event as CustomEvent<SavedFile & { failed?: boolean }>).detail
    hear(told.failed ? null : told)
  }
  window.addEventListener(SAVED, on)
  return () => window.removeEventListener(SAVED, on)
}

/** Say where each file saved from the page went, with a button that shows it. */
export function followSaves() {
  let files: SavedFile[] = []
  let failed = 0
  let timer = 0
  return onSaved((file) => {
    if (file) files.push(file)
    else failed += 1
    window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      if (files.length) {
        const last = files[files.length - 1]
        const notice = savedWords(files)
        useStore.setState({ notice, noticeUndo: { notice, label: t('Show in folder'), aside: true, run: () => showSaved(last) } })
      }
      if (failed) useStore.setState({ error: t('{0} {0|file|files} could not be saved. Is there room on the disk?', failed) })
      files = []
      failed = 0
    }, TOGETHER_MS)
  })
}

/** Hand a file to the user under `name`. */
export function saveFile(href: string, name: string) {
  const link = document.createElement('a')
  link.href = href
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
}

/** The version of a picture the user means by it: the newest made from it, else itself. */
export const newestOf = (picture: Pick<Picture, 'id' | 'final'>) => picture.final || picture.id

const nameOf = (picture: Picture) => `${String(picture.params.subseed ?? picture.params.seed ?? '') || picture.id.slice(0, 8)}.png`

/** Save pictures as they are: PNG, the newest version of each (or `version`), the generation
 * settings in the file. The app's window then says where they went. */
export async function savePictures(pictures: Picture[], version?: string) {
  const whole = pictures.filter((picture) => !picture.early || version)
  if (!whole.length) return
  for (const picture of whole) {
    saveFile(api.toSave(api.imageUrl(version ?? newestOf(picture), 'full'), nameOf(picture)), nameOf(picture))
    // Asked for in the same moment, a browser keeps only the last.
    if (whole.length > 1) await new Promise((then) => window.setTimeout(then, 120))
  }
  if (shell()) return
  useStore.setState({ error: '', notice: t('{0} {0|picture|pictures} sent to the browser’s downloads.', whole.length), noticeUndo: null })
  window.dispatchEvent(new Event(SENT))
}

/** Why no folder can be chosen here, or '' where one can. */
export const noFolders = () => (shell() ? '' : t('A folder is chosen in the NyxDiffusion window; a browser cannot open it.'))
export const openFolder = (path: string) => void shell()?.('open_folder', { path }).catch(() => useStore.setState({ error: t('That folder is not there any more.'), notice: '' }))
/** The system's own window for choosing a folder. Null: closed without one. */
export const askFolder = async (start: string) => ((await shell()?.('pick_folder', { start: start || null })) as string | null | undefined) ?? null

/** The kinds of files a folder is chosen for (app/src-tauri, downloads.rs). */
export type SaveKind = 'pictures' | 'films' | 'sounds' | 'meshes' | 'recipes' | 'exports' | 'other'
/** The folders chosen, and the usual one for the rest; `change` keeps some first ('' goes back to
 * the usual). Null in a browser. */
export const saveFolders = async (change?: Partial<Record<SaveKind, string>>) =>
  ((await shell()?.('save_folders', { folders: change ?? null })) as { folders: Partial<Record<SaveKind, string>>; usual: string } | undefined) ?? null
/** Where files of a kind go now, tried by the app's window; `lost` a chosen folder that cannot be used. */
export const savePlace = async (kind: SaveKind) => ((await shell()?.('save_place', { kind })) as { folder: string; lost: string | null } | undefined) ?? null
