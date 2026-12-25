import { useState } from 'react'
import { Volume2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { SliderField, Switch, SwitchField } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { SOUNDS, keepSoundSettings, play, soundSettings, type Sound } from '@/lib/sounds'
import { chosenOwn } from '@/lib/theme'

/* The page's sounds (lib/sounds.ts): on or off, how loud, each tried out. */

const named = (): Record<Sound, string> => ({
  done: t('A job done'),
  failed: t('A job failed'),
  pick: t('A picture picked'),
  keep: t('A file saved'),
})

export function SoundsSection() {
  const [settings, setSettings] = useState(soundSettings)
  const change = (next: Partial<typeof settings>) => {
    const made = { ...settings, ...next }
    setSettings(made)
    keepSoundSettings(made)
  }
  const theme = chosenOwn()
  const names = named()
  const own = SOUNDS.filter((sound) => theme?.sounds?.includes(sound))
  return (
    <section className="flex max-w-md flex-col gap-3">
      <label className="flex cursor-pointer items-center justify-between gap-3">
        <span className="text-sm font-medium">{t('Play sounds')}</span>
        <Switch checked={settings.on} onCheckedChange={(on) => change({ on })} />
      </label>
      <SliderField
        label={t('Volume')}
        value={Math.round(settings.volume * 100)}
        min={0}
        max={100}
        step={5}
        format={(value) => `${value}%`}
        onChange={(value) => change({ volume: value / 100 })}
      />
      <SwitchField
        label={t('The end of a job only while another window is in front')}
        disabled={!settings.on}
        checked={settings.away}
        onChange={(away) => change({ away })}
      />
      <ul className="flex flex-col gap-1 border-t border-divider pt-3" aria-label={t('The sounds')}>
        {SOUNDS.map((sound) => (
          <li key={sound} className="flex items-center gap-3 text-xs">
            <span className="min-w-0 flex-1">
              {names[sound]}
              {own.includes(sound) && <span className="text-muted-foreground"> · {t('from the theme')}</span>}
            </span>
            <Button variant="outline" className="h-7 gap-1 px-2 text-xs" aria-label={t('Try: {0}', names[sound])} onClick={() => play(sound, true)}>
              <Volume2 className="size-3.5" />
              {t('Try')}
            </Button>
            <Switch
              aria-label={t('Sound: {0}', names[sound])}
              disabled={!settings.on}
              checked={!settings.off.includes(sound)}
              onCheckedChange={(on) => change({ off: on ? settings.off.filter((one) => one !== sound) : [...settings.off, sound] })}
            />
          </li>
        ))}
      </ul>
      <p className="text-2xs text-muted-foreground">{t('A theme made by others may bring sounds of its own; the others stay the app’s.')}</p>
    </section>
  )
}
