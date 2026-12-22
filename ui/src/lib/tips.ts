const KEY = '(?:[A-ZА-Я0-9]|Enter|Esc|Space|Del|Delete|Tab|F\\d{1,2}|[^\\w\\s()])'
const KEYS = `(?:(?:Ctrl|Shift|Alt)\\+)*${KEY}`
const AT_END = new RegExp(`\\s*\\((${KEYS})\\)\\s*$`)
const ALONE = new RegExp(`^(?:Ctrl|Shift|Alt)\\+(?:(?:Ctrl|Shift|Alt)\\+)*${KEY}$`)

/** The words of a tooltip and the keys it names: 'Undo (Ctrl+Z)' is 'Undo' with Ctrl and Z. */
export function splitKeys(text: string): { words: string; keys: string[] } {
  const apart = (keys: string) => keys.split(/\+(?=.)/)
  if (ALONE.test(text)) return { words: '', keys: apart(text) }
  const found = AT_END.exec(text)
  return found ? { words: text.slice(0, found.index), keys: apart(found[1]) } : { words: text, keys: [] }
}
