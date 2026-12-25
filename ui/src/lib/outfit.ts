/** What Change tells an edit model to dress the person of picture 1 in the clothes of another picture and put
 * them in the pose of a third (or of the same one), in English, never translated. The pictures are those sent
 * beside picture 1, in that order: 2 and 3. */
export function outfitOf(clothes: string | null, pose: string | null, more = ''): { words: string; pictures: string[] } | null {
  const pictures = [...new Set([clothes, pose].filter((one): one is string => !!one))]
  if (!pictures.length) return null
  const number = (one: string) => pictures.indexOf(one) + 2
  const words = ['Keep the person of picture 1: the same face, hair, skin and build, one person alone.']
  if (clothes) words.push(`Dress this person in the clothes, shoes and accessories of picture ${number(clothes)}, whole and with the same colours and patterns.`)
  else words.push('Keep the clothes of picture 1.')
  if (pose) words.push(`Put this person in the pose of picture ${number(pose)}: the same position of the head, body, arms and legs, seen from the same side.`)
  else words.push('Keep the pose of picture 1.')
  words.push(`Take nothing else from ${pictures.length > 1 ? 'pictures 2 and 3' : 'picture 2'}: no face, no hair, no background. Keep the background and the art style of picture 1.`)
  if (more.trim()) words.push(more.trim())
  return { words: words.join(' '), pictures }
}
