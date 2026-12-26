import { useStore } from '@/store'

/** Another window lies over the page: what is done there comes first. */
export const windowOpen = () => !!document.querySelector('[role=dialog][data-state=open], [role=alertdialog]')

/** The system's window to choose pictures from the disk; the chosen ones go to work, into the tray. */
export function choosePictures() {
  const field = document.createElement('input')
  field.type = 'file'
  field.accept = 'image/*'
  field.multiple = true
  field.onchange = () => void useStore.getState().openPictures(Array.from(field.files ?? []))
  field.click()
}
