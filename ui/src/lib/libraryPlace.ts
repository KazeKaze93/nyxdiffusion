import { fromServer, t } from '@/lib/i18n'
import { shell } from '@/lib/saving'
import { useStore } from '@/store'

/** Where the library is, and the copy of it a move left in the old place (app/src-tauri, library.rs). */
export interface LibraryPlace {
  folder: string
  old: { folder: string; files: number; bytes: number } | null
  /** The library used before this one, when it is there; an older window does not say it. */
  earlier?: string | null
  /** What a move that was broken off left: nothing uses it. */
  unfinished?: string | null
  /** Asked for the first time since the library was moved. */
  fresh: boolean
}
/** What a move takes: `to` is the folder chosen, or a new one in it where that is not empty. */
export interface LibraryLook {
  to: string
  files: number
  bytes: number
  free: number | null
  /** The service that syncs that folder. */
  synced?: string | null
}

/** The window's answer; why it refused comes as a sentence, said in the language chosen. */
const ask = async <T>(command: string, args?: unknown) => {
  try {
    return ((await shell()?.(command, args)) as T | null | undefined) ?? null
  } catch (error) {
    throw new Error(fromServer(error instanceof Error ? error.message : String(error)))
  }
}
/** Null in a browser. */
export const libraryPlace = () => ask<LibraryPlace>('library_place')
export const lookAtPlace = (folder: string) => ask<LibraryLook>('library_look', { folder })
/** The app starts anew at once and moves the library before it opens it. */
export const moveLibrary = (folder: string) => ask<null>('library_move', { folder })
/** The folder of the library in the one chosen; when `sure`, the app starts anew with that library. */
export const openLibrary = (folder: string, sure: boolean) => ask<string>('library_open', { folder, sure })
export const removeOldLibrary = (files: number) => ask<{ freed: number; left: number; changed: number }>('library_remove_old', { files })

/** The first page after a move says where the library is now. */
export const sayLibraryMoved = () =>
  void libraryPlace().then((place) => {
    if (!place?.fresh) return
    const notice = t('The library is now in {0}. The old copy is still on the disk.', place.folder)
    useStore.setState({ notice, noticeUndo: { notice, label: t('Open Storage'), aside: true, run: () => useStore.getState().showSettings('storage') } })
  }, () => undefined)
