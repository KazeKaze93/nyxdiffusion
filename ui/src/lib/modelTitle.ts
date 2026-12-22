/** A model's file name as a title: spaces for underscores, a training step's number off its end.
 * What it is called in a prompt stays the file's name, which the tile's tooltip gives. */
export function modelTitle(name: string): string {
  const title = name
    .replace(/[-_]\d{6}$/, '')
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return title || name
}
