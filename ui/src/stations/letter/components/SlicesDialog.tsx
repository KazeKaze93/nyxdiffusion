import { useState } from 'react'
import { Dialog } from 'radix-ui'

import { Button } from '@/components/ui/button'
import { Field, SliderField, ToggleGroup } from '@/components/ui/controls'
import { t } from '@/lib/i18n'

import type { SliceSettings } from '../api'

const KEY = 'nyxdiffusion.letter.slices'
const USUAL: SliceSettings = { width: 800, height: 1280, space: 0, colour: '#ffffff', format: 'jpeg' }

function kept(): SliceSettings {
  try {
    return { ...USUAL, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<SliceSettings>) }
  } catch {
    return USUAL
  }
}

/** The comic for reading by scrolling: how wide and how high its slices are (slices.rs). */
export function SlicesDialog({ onClose, onExport }: { onClose: () => void; onExport: (settings: SliceSettings) => void }) {
  const [settings, setSettings] = useState(kept)
  const change = (next: Partial<SliceSettings>) => setSettings((now) => ({ ...now, ...next }))
  const save = () => {
    localStorage.setItem(KEY, JSON.stringify(settings))
    onExport(settings)
    onClose()
  }
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex w-[380px] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-panel border bg-popover p-4 text-foreground shadow-elevation-3 outline-none">
          <div className="flex flex-col gap-1">
            <Dialog.Title className="text-sm font-semibold">{t('Webtoon slices')}</Dialog.Title>
            <Dialog.Description className="text-xs leading-relaxed text-muted-foreground">
              {t('The pages go one under another in one long strip, cut into pictures for sites read by scrolling. Cuts go between panels where they can.')}
            </Dialog.Description>
          </div>
          <SliderField label={t('Width')} value={settings.width} usual={800} min={320} max={2048} step={10} format={(value) => t('{0} px', value)} onChange={(width) => change({ width })} />
          <SliderField label={t('Greatest height of a slice')} value={settings.height} usual={1280} min={320} max={8192} step={10} format={(value) => t('{0} px', value)} onChange={(height) => change({ height })} />
          <SliderField label={t('Space between pages')} value={settings.space} usual={0} min={0} max={1000} step={10} format={(value) => t('{0} px', value)} onChange={(space) => change({ space })} />
          {settings.space > 0 && (
            <Field label={t('Colour of the space')}>
              <ToggleGroup label={t('Colour of the space')} columns={2} value={settings.colour} onValueChange={(colour) => change({ colour })}
                items={[{ value: '#ffffff', label: t('White') }, { value: '#000000', label: t('Black') }]} />
            </Field>
          )}
          <Field label={t('File format')}>
            <ToggleGroup label={t('File format')} columns={2} value={settings.format} onValueChange={(format) => change({ format })}
              items={[{ value: 'jpeg', label: 'JPEG', hint: t('Smaller files') }, { value: 'png', label: 'PNG', hint: t('No loss, larger files') }]} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>{t('Cancel')}</Button>
            <Button onClick={save}>{t('Export the slices')}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
