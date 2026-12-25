import { chosenOwn } from '@/lib/theme'

/** The page's sounds: a job done, a job failed, a picture picked, something kept. Off until
 * switched on in Settings, kept in this browser with their volume. The files come with the app
 * (ui/public/sounds, made by ui/scripts/sounds.py); a theme made by others may bring its own
 * (app/server/src/themes.rs), asked for from the server by the theme's id. */

export const SOUNDS = ['done', 'failed', 'pick', 'keep'] as const
export type Sound = (typeof SOUNDS)[number]

export interface SoundSettings {
  on: boolean
  /** 0 to 1. */
  volume: number
  /** The sounds left out while the rest play. */
  off: Sound[]
  /** The end of a job is heard only while another window is in front. */
  away: boolean
}

const KEY = 'nyxdiffusion.sounds'
export const USUAL: SoundSettings = { on: false, volume: 0.5, off: [], away: false }

export function soundSettings(): SoundSettings {
  try {
    const kept = JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as Partial<SoundSettings> | null
    const volume = typeof kept?.volume === 'number' && Number.isFinite(kept.volume) ? Math.min(1, Math.max(0, kept.volume)) : USUAL.volume
    return { on: kept?.on === true, volume, off: SOUNDS.filter((sound) => Array.isArray(kept?.off) && kept.off.includes(sound)), away: kept?.away === true }
  } catch {
    return { ...USUAL }
  }
}

export function keepSoundSettings(settings: SoundSettings) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(settings))
  } catch {
    // A browser that keeps nothing: they hold until the page is closed.
  }
  held = settings
}

let held: SoundSettings | null = null
const current = () => (held ??= soundSettings())

/** Where a sound is: the chosen theme's own, else the app's. */
export function soundAddress(sound: Sound): string {
  const theme = chosenOwn()
  if (theme?.sounds?.includes(sound)) return `/nyxdiffusion/themes/sound?id=${encodeURIComponent(theme.id)}&name=${sound}`
  return `/nyxdiffusion/static/sounds/${sound}.wav`
}

/** Play a sound when sounds are on; `anyway` plays it to try it out while they are off. */
export function play(sound: Sound, anyway = false) {
  const settings = current()
  // A file saved or a picture picked is the user's own act: the window is in front anyway.
  const seen = settings.away && (sound === 'done' || sound === 'failed') && !document.hidden && document.hasFocus()
  if (((!settings.on || seen || settings.off.includes(sound)) && !anyway) || settings.volume <= 0) return
  try {
    const audio = new Audio(soundAddress(sound))
    audio.volume = settings.volume
    void audio.play().catch(() => undefined)
  } catch {
    // No sound where audio cannot be made.
  }
}
