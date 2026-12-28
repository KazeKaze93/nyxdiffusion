import type { MouseEvent, ReactNode } from 'react'
import { Box, Check, Copy, CopyPlus, Download, Film, FileOutput, Maximize2, MessageSquare, Sparkles, Undo2, Wand2, X } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'

import { openExport } from '@/components/ExportDialog'
import { t } from '@/lib/i18n'
import { copyText, parametersOf } from '@/lib/parameters'
import { newestOf, savePictures } from '@/lib/saving'
import { unfinished, useStore } from '@/store'

/** Open the picture's menu where the right button was pressed. */
export const menuOf = (id: string) => (event: MouseEvent) => {
  event.preventDefault()
  event.stopPropagation()
  // The menu key of the keyboard gives no place of the pointer: the menu stands on the picture.
  const box = event.currentTarget.getBoundingClientRect()
  const byKey = event.clientX === 0 && event.clientY === 0
  useStore.setState({ pictureMenu: { id, x: byKey ? box.left + 16 : event.clientX, y: byKey ? box.top + 16 : event.clientY } })
}

const ROW =
  'flex h-8 cursor-default select-none items-center gap-2.5 rounded-md px-2 text-sm outline-none data-[disabled]:text-disabled-foreground data-[highlighted]:bg-accent'

/** What can be done with one picture, on the right button: on a tile of Results, in the large
 * view and in the tray. One for the page; `pictureMenu` of the store says whose it is and where. */
export function PictureMenu() {
  const at = useStore((state) => state.pictureMenu)
  const picture = useStore((state) => {
    const id = state.pictureMenu?.id
    // The tray first: what was made of a picture in work is told there at once.
    return id === undefined ? undefined : (state.tray.find((one) => one.id === id) ?? state.find(id))
  })
  const films = useStore((state) => (state.options?.video?.models.length ?? 0) > 0)
  const shapes = useStore((state) => (state.options?.mesh?.models.length ?? 0) > 0)
  const { mark, openFinish, moreLike, sendTo, view } = useStore.getState()
  const close = () => useStore.setState({ pictureMenu: null })
  const row = (icon: ReactNode, label: string, run: () => void, key?: string) => (
    <DropdownMenu.Item className={ROW} onSelect={run}>
      <span aria-hidden className="shrink-0 text-muted-foreground [&>svg]:size-4">
        {icon}
      </span>
      <span className="flex-1">{label}</span>
      {key && <span className="text-xs text-muted-foreground">{key}</span>}
    </DropdownMenu.Item>
  )
  const line = <DropdownMenu.Separator className="mx-1 my-1 h-px bg-border" />
  const page = !!picture?.params.page
  const prompt = String(picture?.params.prompt ?? '')
  const negative = String(picture?.params.negative ?? '')
  return (
    <DropdownMenu.Root key={at ? `${at.id}:${at.x}:${at.y}` : 'none'} open={!!at && !!picture} onOpenChange={(open) => !open && close()}>
      <DropdownMenu.Trigger asChild>
        <span aria-hidden className="pointer-events-none fixed size-0" style={{ left: at?.x ?? 0, top: at?.y ?? 0 }} />
      </DropdownMenu.Trigger>
      {at && picture && (
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            aria-label={t('Picture')}
            data-picture-menu
            align="start"
            sideOffset={2}
            collisionPadding={8}
            // Shortcuts of the page under it are not for it, nor its keys for them.
            onKeyDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            className="z-[70] flex w-60 flex-col rounded-panel border bg-popover p-1 shadow-elevation-3 outline-none"
          >
            {row(<Maximize2 />, t('View large'), () => view({ ids: [picture.final || picture.id], index: 0, beside: null }), 'V')}
            {row(picture.picked ? <Undo2 /> : <Check />, picture.picked ? t('Remove from tray') : t('Pick'), () => void mark(picture.id, { picked: !picture.picked }))}
            {!page && row(<CopyPlus />, t('More like this'), () => void moreLike(picture.id), 'M')}
            {line}
            {!picture.early && row(<Download />, t('Download'), () => void savePictures([picture]))}
            {!picture.early && row(<FileOutput />, t('Export…'), () => openExport([newestOf(picture)]))}
            {line}
            {!page && !picture.early && row(<Sparkles />, unfinished(picture) ? t('Hires fix…') : t('Hires fix again…'), () => openFinish(picture.id))}
            {row(<Wand2 />, t('Send to Fix'), () => void sendTo(picture.id, 'fix'), 'F')}
            {!page && row(<MessageSquare />, t('Send to Letter'), () => void sendTo(picture.id, 'letter'))}
            {films && row(<Film />, t('Animate'), () => void sendTo(picture.id, 'video'))}
            {shapes && row(<Box />, t('Make 3D'), () => void sendTo(picture.id, 'mesh'))}
            {(prompt || negative) && line}
            {prompt && row(<Copy />, t('Copy prompt'), () => void copyText(prompt, t('Prompt copied.')))}
            {negative && row(<Copy />, t('Copy negative prompt'), () => void copyText(negative, t('Negative prompt copied.')))}
            {prompt && row(<Copy />, t('Copy all metadata'), () => void copyText(parametersOf(picture), t('All metadata copied.')))}
            {!picture.picked && line}
            {!picture.picked && row(picture.rejected ? <Undo2 /> : <X />, picture.rejected ? t('Undo rejection') : t('Reject'), () => void mark(picture.id, { rejected: !picture.rejected }), 'X')}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      )}
    </DropdownMenu.Root>
  )
}
