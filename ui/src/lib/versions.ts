import { t } from '@/lib/i18n'
import type { Version } from '@/types'

/* The versions of a picture: what each is called, and which of them Hires fix made again starts from. */

const TOOLS: Record<string, string> = { anatomy: t('Anatomy'), text: t('Text'), repaint: t('Inpaint'), extend: t('Outpaint'), redraw: t('img2img'), instruct: t('Change'), relight: t('Relight'), frame: t('Crop'), edit: t('Another program'), addon_tool: t('Add-on') }
export const toolName = (tool: string) => TOOLS[tool] ?? (tool ? tool[0].toUpperCase() + tool.slice(1) : '')

/** Each version's name, as the menu and the tags give it; a name met again gets `· 2`, `· 3`. */
export function versionNames(list: Version[]) {
  const seen: Record<string, number> = {}
  const names: Record<string, string> = {}
  for (const version of list) {
    const tool = toolName(version.tool)
    const name =
      version.made === 'draft'
        ? t('Draft')
        : version.made === 'finished'
          ? t('Hires fix')
          : version.made === 'fixed'
            ? tool
              ? t('Fixed · {0}', tool)
              : t('Fixed')
            : version.made === 'adjusted'
              ? version.look
                ? t('Adjusted · {0}', version.look)
                : t('Adjusted')
              : t('Lettered')
    seen[name] = (seen[name] ?? 0) + 1
    names[version.id] = seen[name] > 1 ? `${name} · ${seen[name]}` : name
  }
  return names
}

/** What Hires fix made again starts from, as the engine finds it (web.py, _finish_source): what the first Hires fix
 * below the newest version was made from, else the newest itself; never one with lettering. `later`: what was made
 * after it and so is not in the result. `moved`: it was cropped or extended, and its regions and pose lie elsewhere. */
export function againFrom(list: Version[]): { source: Version; later: Version[]; moved: boolean } | null {
  const newest = list.at(-1)
  if (!newest) return null
  const from = (version: Version) => list.find((one) => one.id === version.from)
  const line: Version[] = []
  for (let at: Version | undefined = newest; at && !line.includes(at); at = at.made === 'draft' ? undefined : from(at)) line.push(at)
  let start = line.findLastIndex((version) => version.made === 'finished') + 1
  while (line[start]?.made === 'lettered' && line[start + 1]) start += 1
  const source = line[start] ?? newest
  return { source, later: line.slice(0, start).filter((version) => version.made !== 'finished').reverse(), moved: line.slice(start).some((version) => ['frame', 'extend'].includes(version.tool)) }
}
