/** The tags of a style as its large tile shows them: each with the weight it is written with. */
export type StyleTag = { text: string; /** 1 where none is written. */ weight: number }

const round = (value: number) => Math.round(value * 100) / 100

/** The tags of a prompt in their order, at most `most` of them, and how many there are.
 * `(a, b:1.3)` weighs both, `(a)` and `[a]` weigh as A1111 does (× 1.1, ÷ 1.1); escaped brackets and
 * what stands in braces (random parts) are a part of a tag, and a LoRA is said by its name. */
export function styleTags(prompt: string, most = Infinity): { tags: StyleTag[]; count: number } {
  const found: StyleTag[] = []
  /** The groups open now: where each begins among the tags. */
  const open: { mark: string; from: number }[] = []
  let text = ''
  let braces = 0
  const end = () => {
    const plain = text.replace(/\s+/g, ' ').trim()
    text = ''
    if (plain && plain !== 'BREAK') found.push({ text: plain, weight: 1 })
  }
  const weigh = (from: number, by: number) => {
    for (let at = from; at < found.length; at++) found[at].weight *= by
  }
  for (let at = 0; at < prompt.length; at++) {
    const letter = prompt[at]
    if (letter === '\\' && at + 1 < prompt.length) {
      const next = prompt[++at]
      text += '()[]{}'.includes(next) ? next : letter + next
    } else if (letter === '<') {
      const close = prompt.indexOf('>', at)
      const [, name, weight] = (close > 0 && /^<(?:lora|lyco|hypernet):([^:>]+)(?::(-?[\d.]+))?/i.exec(prompt.slice(at, close + 1))) || []
      if (!name) text += letter
      else {
        end()
        found.push({ text: name, weight: Number(weight ?? 1) || 0 })
        at = close
      }
    } else if (letter === '{') {
      braces++
      text += letter
    } else if (letter === '}') {
      braces = Math.max(0, braces - 1)
      text += letter
    } else if (braces) text += letter
    else if (letter === ',' || letter === '\n') end()
    else if (letter === '(' || letter === '[') {
      end()
      open.push({ mark: letter, from: found.length })
    } else if ((letter === ')' || letter === ']') && open.length) {
      const said = letter === ')' ? /:\s*(-?\d*\.?\d+)\s*$/.exec(text) : null
      if (said) text = text.slice(0, said.index)
      end()
      const group = open.pop()!
      weigh(group.from, said ? Number(said[1]) : group.mark === '(' ? 1.1 : 1 / 1.1)
    } else text += letter
  }
  end()
  return { tags: found.slice(0, most).map((tag) => ({ ...tag, weight: round(tag.weight) })), count: found.length }
}
