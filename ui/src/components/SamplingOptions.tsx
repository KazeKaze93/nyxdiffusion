import { useState } from 'react'
import { ChevronDown } from 'lucide-react'

import { useHintTarget } from '@/components/Hint'
import { Select, Switch } from '@/components/ui/controls'
import { GOING_ON, familyOf, useStore } from '@/store'
import { cn } from '@/lib/utils'
import { RARE, clashLine, listedOptions, onLabels, settingNumber, shownValue, valuesOf, withSetting } from '@/lib/sampling'
import type { SamplingOption, SamplingSetting } from '@/types'
import { t } from '@/lib/i18n'

const SMALL_FIELD =
  'h-[26px] w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs tabular-nums outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

/** A number setting: typed freely, held to its limits when left. */
function NumberSetting({ setting, value, onChange }: { setting: SamplingSetting; value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState<string | null>(null)
  const own = setting.key === 'block' && value === -1
  return (
    <input
      type={own && text === null ? 'text' : 'number'}
      aria-label={setting.label}
      className={SMALL_FIELD}
      min={setting.min}
      max={setting.max}
      step={setting.whole ? 1 : 0.05}
      value={text ?? (own ? shownValue(setting, value) : String(value))}
      onFocus={() => setText(String(value))}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        const number = text === null ? null : settingNumber(setting, text)
        if (number !== null && number !== value) onChange(number)
        setText(null)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') (event.target as HTMLInputElement).blur()
      }}
    />
  )
}

function Setting({ option, setting, value }: { option: SamplingOption; setting: SamplingSetting; value: number | boolean | string }) {
  const set = (next: number | boolean | string) => {
    const request = useStore.getState().request
    useStore.getState().setRequest({ sampling: withSetting(option, request?.sampling, setting.key, next) })
  }
  return (
    <label className="flex min-w-0 flex-col gap-0.5 text-2xs text-muted-foreground">
      <span className="truncate">{setting.label}</span>
      {setting.kind === 'bool' ? (
        <span className="flex h-[26px] items-center">
          <Switch aria-label={setting.label} checked={!!value} onCheckedChange={set} />
        </span>
      ) : setting.kind === 'choice' ? (
        <Select label={setting.label} className="h-[26px] text-xs" value={String(value)} options={setting.choices ?? []} onValueChange={set} />
      ) : (
        <NumberSetting setting={setting} value={Number(value)} onChange={set} />
      )}
    </label>
  )
}

function OptionRow({
  option,
  shown,
  onShow,
  locked,
}: {
  option: SamplingOption
  shown: boolean
  onShow: () => void
  /** The whole section is off (a second model going on). */
  locked: boolean
}) {
  const request = useStore((state) => state.request)
  const description = useStore((state) => state.options?.descriptions?.sampling[option.name])
  const [more, setMore] = useState(false)
  const on = !!request?.sampling && option.name in request.sampling
  const clash = clashLine(option, request)
  // A LoRA typed into a part blocks the option without turning it off: then its line is red.
  const blocked = !!clash && !on
  const values = valuesOf(option, request?.sampling)
  const target = useHintTarget({ name: option.label, value: on ? 'on' : 'off', entry: description })
  const rare = RARE[option.name] ?? []
  const settings = option.settings.filter((setting) => more || !rare.includes(setting.key))
  const changed = on && request?.sampling?.[option.name] !== true
  const id = `sampling-${option.name}`
  return (
    <div className={cn('flex flex-col gap-1 border-b py-1.5 last:border-b-0', (blocked || locked) && 'opacity-[0.45]')} {...target}>
      <div className="flex min-w-0 items-center gap-2">
        <Switch
          id={id}
          aria-label={option.label}
          checked={on}
          disabled={locked || (blocked && !on)}
          onCheckedChange={(checked) => {
            useStore.getState().setSampling(option.name, checked ? true : null)
            if (checked) onShow()
          }}
        />
        <label
          htmlFor={on ? undefined : id}
          onClick={on ? onShow : undefined}
          className={cn('min-w-0 truncate text-sm', on && !shown && option.settings.length > 0 && 'cursor-pointer hover:underline')}
        >
          {option.label}
        </label>
        {on && !shown && option.settings.length > 0 && (
          <span className="ml-auto min-w-0 truncate text-xs tabular-nums text-muted-foreground">
            {option.settings.map((setting) => shownValue(setting, values[setting.key], true)).join(' · ')}
          </span>
        )}
      </div>
      <p className={cn('pl-[38px] text-2xs leading-[1.35]', clash && on ? 'text-destructive' : 'text-muted-foreground')}>
        {clash || description?.summary || ''}
      </p>
      {on && shown && option.settings.length > 0 && (
        <div className="flex flex-col gap-1 pl-[38px]">
          <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
            {settings.map((setting) => (
              <Setting key={setting.key} option={option} setting={setting} value={values[setting.key]} />
            ))}
          </div>
          <div className="flex gap-3 text-xs text-muted-foreground">
            {changed && (
              <button type="button" className="outline-none hover:text-foreground hover:underline focus-visible:underline" onClick={() => useStore.getState().setSampling(option.name, true)}>
                {t('Back to its defaults')}</button>
            )}
            {rare.length > 0 && (
              <button type="button" className="outline-none hover:text-foreground hover:underline focus-visible:underline" onClick={() => setMore(!more)}>
                {more ? t('Fewer settings') : t('More settings')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/** The request form's last block: the sampling options this model and host can take (handoff 15c §2). */
export function SamplingOptions() {
  const options = useStore((state) => state.options)
  const request = useStore((state) => state.request)
  const family = useStore(familyOf)
  const open = useStore((state) => state.samplingOpen)
  const setOpen = useStore((state) => state.setSamplingOpen)
  // The option that is on and shows its settings: the last turned on, or the one whose name was pressed.
  const [shown, setShown] = useState('')
  const listed = listedOptions(options, family)
  if (!options || !request || !listed.length) return null
  const labels = onLabels(options, request)
  const locked = !!request.switch
  const on = listed.filter((option) => request.sampling && option.name in request.sampling)
  const showing = on.some((option) => option.name === shown) ? shown : (on[on.length - 1]?.name ?? '')
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-8 min-w-0 shrink-0 items-center gap-1 rounded-md border border-input px-2.5 text-left text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
      >
        <span className="shrink-0 font-medium">{t('Sampling options')}</span>
        {labels && <span className="min-w-0 truncate text-muted-foreground">· {labels}</span>}
        <ChevronDown className={cn('ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {locked && <p className="text-2xs leading-[1.35] text-muted-foreground">{GOING_ON}</p>}
      {open && (
        <div role="group" aria-label={t('Sampling options')} className="flex flex-col px-0.5">
          {listed
            .filter((option) => !option.addon)
            .map((option) => (
              <OptionRow key={option.name} option={option} shown={showing === option.name} onShow={() => setShown(option.name)} locked={locked} />
            ))}
          {listed.some((option) => option.addon) && <p className="mt-1.5 px-1 text-2xs text-muted-foreground">{t('From add-ons')}</p>}
          {listed
            .filter((option) => option.addon)
            .map((option) => (
              <OptionRow key={option.name} option={option} shown={showing === option.name} onShow={() => setShown(option.name)} locked={locked} />
            ))}
        </div>
      )}
    </div>
  )
}
