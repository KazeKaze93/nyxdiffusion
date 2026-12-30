import { desktopInvoke } from '@/lib/desktop'
import { arranged } from '@/lib/layout'
import { t } from '@/lib/i18n'
import type { Setup } from '@/types'
import { names } from './names'

export type Section = 'look' | 'stations' | 'fixTools' | 'request' | 'compose' | 'fixPanel' | 'setups' | 'tags' | 'fonts' | 'sounds' | 'modelFolders' | 'models' | 'transfer' | 'storage' | 'connection' | 'updates' | 'developer'

/** A setting to be found: its section, its name, its line, and where it stands in the section ('' : its top). */
export type SettingRow = [Section, string, string, string]

/** The sections of Settings in their groups, each by its name. */
export const sectionGroups = (): [string, [Section, string][]][] => [
  [t('General'), [
    ['look', t('Appearance')],
    ['sounds', t('Sounds')],
    // Only in the desktop app's window: a browser tab has nothing to update.
    ...(desktopInvoke() ? [['updates', t('Updates')] as [Section, string]] : []),
  ]],
  [t('Workspace'), [
    ['setups', t('Layouts')],
    ['stations', t('Stations')],
    ['fixTools', t('Fix tools')],
    ['request', t('Generation fields')],
    ['compose', t('Right panel of Generate')],
    ['fixPanel', t('Anatomy panel')],
  ]],
  [t('Resources'), [
    ['modelFolders', t('Model folders')],
    ['models', t('Optional models')],
    ['transfer', t('Transfer from WebUI')],
    ['tags', t('Tag suggestions')],
    ['fonts', t('Fonts')],
    ['storage', t('Storage')],
    ['connection', t('Connection')],
    ['developer', t('Diagnostics')],
  ]],
]

/** Every setting by its name and its line. */
export function settingRows(setup: Setup | null | undefined): SettingRow[] {
  const named = names()
  return [
    ...(['stations', 'fixTools', 'request', 'compose', 'fixPanel'] as const).flatMap((place) =>
      arranged(place, setup).map(({ id }): SettingRow => [place, named[id]?.[0] ?? id, named[id]?.[1] ?? '', `[data-part="${id}"]`]),
    ),
    ['look', t('Language'), '', '[data-setting="language"]'],
    ['look', t('Theme'), `${t('Dark')}, ${t('Light')}`, '[data-setting="theme"]'],
    ['look', t('Accent colour'), t('For what is chosen or switched on, sliders and progress.'), '[data-setting="accent"]'],
    ['look', t('Interface size'), '', '[data-setting="scale"]'],
    ['look', t('Interface animation'), '', '[data-setting="motion"]'],
    ['look', t('Live preview'), t('Show each step on the tile'), '[data-setting="live"]'],
    ['look', t('Start screen'), '', '[data-setting="start"]'],
    ['look', t('Opens on'), t('The station shown at startup'), '[data-setting="opens"]'],
    ['look', t('Session'), t('Restore the last session'), '[data-setting="session"]'],
    ['look', t('First picture, step by step'), t('Go through it again'), '[data-setting="tour"]'],
    ['sounds', t('Volume'), '', ''],
    ...(desktopInvoke() ? [['updates', t('What is new'), '', '[data-setting="news"]'] as SettingRow] : []),
    ['connection', t('Proxy'), `${t('Address')}, ${t('Password')}`, '[data-setting="proxy"]'],
    ['modelFolders', t('Main folder of models'), `${t('Checkpoints')}, ${t('LoRAs')}`, '[data-setting="models-main"]'],
    ['modelFolders', t('More folders'), 'ComfyUI, A1111, Forge, reForge, Stability Matrix', '[data-setting="models-more"]'],
    ['fonts', t('Google Fonts'), '', ''],
    ['tags', t('Danbooru’s tags'), '', ''],
    ['tags', t('Order of the suggestions'), `${t('Tags')}, ${t('Trigger words of LoRAs')}, ${t('Styles')}`, '[data-setting="tag-order"]'],
    ['tags', t('Tags in the list'), `${t('Spaces in place of underscores')} · ${t('Comma after a tag put in')}`, ''],
  ]
}
