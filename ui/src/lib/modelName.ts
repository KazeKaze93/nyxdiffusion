/** The names people know models by, by what their files are called. The first that fits. */
const KNOWN: [RegExp, (found: RegExpMatchArray) => string][] = [
  [/flux[-_. ]?2.*klein(?:[-_ ]?base)?[-_ ]?(\d+)b/i, (found) => `FLUX.2 Klein ${found[1]}B`],
  [/flux[-_. ]?2.*klein/i, () => 'FLUX.2 Klein'],
  // As they were published: what others made of them goes by its own name.
  [/^flux[-_. ]?3[-_. ]?(?:image[-_. ]?)?klein(?:[-_. ]?(base))?(?=$|[-_. ](?:fp8|fp16|bf16|int8|nvfp4|q\d|f16))/i, (found) => `FLUX.3 Klein${found[1] ? ' Base' : ''}`],
  [/flux.*kontext/i, () => 'FLUX.1 Kontext'],
  // Only the models as they were published: what others made of them goes by its own name.
  [/^flux[-_. ]?1?[-_. ](?:(krea)[-_. ]?(?:dev)?|(dev|schnell))(?=$|[-_. ](?:fp8|fp16|bf16|q\d|f16))/i, (found) => `FLUX.1 ${found[1] ? 'Krea dev' : found[2].toLowerCase()}`],
  [/^chroma1?[-_. ]?(hd[-_. ]?flash|hd|base|flash)(?=$|[-_. ](?:fp8|fp16|bf16|int8|q\d|f16))/i, (found) => `Chroma1-${found[1].toLowerCase().replace('hd', 'HD').replace(/[-_. ]?flash/, (one) => (one === 'flash' ? 'Flash' : '-Flash')).replace('base', 'Base')}`],
  [/^ernie[-_ ]?image(?:[-_ ]?(turbo))?(?=$|[-_. ](?:fp8|fp16|bf16|int8|nvfp4|q\d|f16|ud))/i, (found) => `ERNIE-Image${found[1] ? ' Turbo' : ''}`],
  [/^ideogram[-_ ]?(4(?:\.\d)?)(?=$|[-_. ](?:dev|fp8|fp16|bf16|int8|nvfp4|q\d|f16))/i, (found) => `Ideogram ${found[1]}`],
  [/qwen.*image.*edit[-_ ]?(\d{4})?/i, (found) => `Qwen-Image-Edit${found[1] ? ` ${found[1]}` : ''}`],
  [/^qwen[-_ ]?image(?:[-_ ]?(2512))?(?=$|[-_. ](?:fp8|fp16|bf16|nvfp4|q\d|f16))/i, (found) => `Qwen-Image${found[1] ? ' 2512' : ''}`],
  [/krea[-_ ]?2.*raw/i, () => 'Krea 2 Raw'],
  [/krea[-_ ]?2.*turbo/i, () => 'Krea 2 Turbo'],
  [/moss[-_ ]?image.*turbo/i, () => 'MOSS-Image Turbo'],
  [/moss[-_ ]?image[-_ ]?(sft|base)/i, (found) => `MOSS-Image ${found[1].toLowerCase() === 'sft' ? 'SFT' : 'Base'}`],
  [/^minimax[-_ ]?h3[-_ ]?image/i, () => 'MiniMax H3 Image'],
  [/ic[-_]?light.*fbc/i, () => 'IC-Light FBC'],
  [/ic[-_]?light.*fc/i, () => 'IC-Light FC'],
  [/promax/i, () => 'ControlNet Union ProMax'],
]

/** A model file without its folder and kind: "flux-2-klein-4b". */
export const plainName = (file: string) => file.split(/[\\/]/).pop()!.replace(/\.(safetensors|gguf|ckpt|pth?|bin)$/i, '')

/** A model file by the name people know it by ("FLUX.2 Klein 4B"), or its plain file name. */
export function modelName(file: string): string {
  for (const [pattern, name] of KNOWN) {
    const found = plainName(file).match(pattern)
    if (found) return name(found)
  }
  return plainName(file)
}
