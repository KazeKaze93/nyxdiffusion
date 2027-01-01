import { movedTo, type Move, type Placed } from './geometry'
import type { LayoutNode, PageDoc, PanelFill, PrintSize } from './types'
import { t } from '@/lib/i18n'

/** x0, y0, x1, y1 in page pixels. */
export type Rect = [number, number, number, number]

/** The least a panel is across, in page pixels; the server refuses smaller ones. */
export const MIN_PANEL = 16
/** Panel pixels per source pixel above which a panel looks soft. */
export const UPSCALE_WARN = 1.5
export const MAX_ZOOM = 8

export const PAGE_PRESETS: { label: string; size: [number, number] }[] = [
  { label: t('1600 × 2100 (portrait)'), size: [1600, 2100] },
  { label: t('1600 × 2040 (portrait)'), size: [1600, 2040] },
  { label: t('1200 × 1700 (portrait)'), size: [1200, 1700] },
  { label: t('2100 × 1600 (landscape)'), size: [2100, 1600] },
]

const MM = 25.4
/** What is printed at, dots an inch. */
export const PRINT_DPI = 300
/** How far from the cut words are safe, in millimetres. */
export const SAFE = 5
/** The least and the most a page is cut to, and the most bleed; the server refuses others (comics.rs). */
export const TRIM_ENDS: [number, number] = [50, 600]
export const MOST_BLEED = 10

/** The common sizes a page is printed at. */
export const PRINT_SIZES: { id: string; label: string; trim: [number, number]; bleed: number }[] = [
  { id: 'us', label: t('US comic, 6.625 × 10.25 in'), trim: [168.275, 260.35], bleed: 3.175 },
  { id: 'b5', label: t('Manga B5, 182 × 257 mm'), trim: [182, 257], bleed: 3 },
  { id: 'a5', label: t('A5, 148 × 210 mm'), trim: [148, 210], bleed: 3 },
  { id: 'a4', label: t('A4, 210 × 297 mm'), trim: [210, 297], bleed: 3 },
  { id: 'square', label: t('Square, 210 × 210 mm'), trim: [210, 210], bleed: 3 },
]

/** The page of a print size in pixels, bleed on every side included. */
export function printPixels({ trim, bleed, dpi }: PrintSize): [number, number] {
  const side = (cut: number) => Math.round(((cut + 2 * bleed) / MM) * dpi)
  return [side(trim[0]), side(trim[1])]
}

/** Where a page for print is cut, and what is safe from the knife, in page pixels. */
export function printLines(size: [number, number], { bleed, dpi }: PrintSize): { cut: Rect; safe: Rect } {
  const inside = (mm: number): Rect => {
    const by = (mm / MM) * dpi
    return [by, by, size[0] - by, size[1] - by]
  }
  return { cut: inside(bleed), safe: inside(bleed + SAFE) }
}

const bleedOf = (print?: PrintSize) => (print ? (print.bleed / MM) * print.dpi : 0)

/** The page on another paper, and what is lettered on it. The margin, the gutters and the frames
 * keep their share of the page as it is cut; a margin goes in from the cut, not from the bleed.
 * What stands on a panel stays on the same place of its picture, whatever part of the picture
 * the panel shows now, and does not leave the panel; the rest keeps its place on the page. */
export function onPaper(page: PageDoc, places: Placed, size: [number, number], print?: PrintSize): { page: Partial<PageDoc>; places: Placed } {
  const [was, now] = [bleedOf(page.print), bleedOf(print)]
  const area = (of: [number, number], bleed: number) => (of[0] - 2 * bleed) * (of[1] - 2 * bleed)
  const share = Math.sqrt(area(size, now) / area(page.size, was))
  const paper = {
    size,
    print,
    margin: page.margin && Math.round(Math.max(0, page.margin - was) * share + now),
    gutter: Math.round(page.gutter * share),
    border: page.border && Math.max(1, Math.round(page.border * share)),
  }
  const before = layoutRects(page).rects
  const after = layoutRects({ ...page, ...paper }).rects
  const whole = (of: [number, number]): Rect => [0, 0, of[0], of[1]]
  const wide = (rect: Rect) => rect[2] - rect[0]
  const tall = (rect: Rect) => rect[3] - rect[1]
  const where = (box: Rect | null): Move => {
    if (!box) return { point: (at) => at, by: share }
    const middle: [number, number] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]
    const has = (rect: Rect, [x, y]: [number, number]) => rect[0] <= x && x < rect[2] && rect[1] <= y && y < rect[3]
    const id = Object.keys(before).find((one) => has(before[one], middle))
    const [from, to] = id ? [before[id], after[id]] : [whole(page.size), whole(size)]
    const fill = id ? page.panels[id] : undefined
    let by = Math.min(wide(to) / wide(from), tall(to) / tall(from))
    let at: [number, number] = [to[0] + ((middle[0] - from[0]) / wide(from)) * wide(to), to[1] + ((middle[1] - from[1]) / tall(from)) * tall(to)]
    if (fill) {
      const image: [number, number] = [fill.width, fill.height]
      const [old, next] = [viewCrop(image, [wide(from), tall(from)], fill), viewCrop(image, [wide(to), tall(to)], fill)]
      const [grownWas, grownNow] = [wide(from) / wide(old), wide(to) / wide(next)]
      by = grownNow / grownWas
      at = [0, 1].map((axis) => to[axis] + (old[axis] + (middle[axis] - from[axis]) / grownWas - next[axis]) * grownNow) as [number, number]
    }
    // What was whole inside its panel is so still.
    for (const axis of [0, 1]) {
      const inside = box[axis] >= from[axis] && box[axis + 2] <= from[axis + 2]
      const half = inside ? Math.min((box[axis + 2] - box[axis]) * by, to[axis + 2] - to[axis]) / 2 : 0
      at[axis] = Math.min(to[axis + 2] - half, Math.max(to[axis] + half, at[axis]))
    }
    return { point: ([x, y]) => [at[0] + (x - middle[0]) * by, at[1] + (y - middle[1]) * by], by }
  }
  return { page: paper, places: movedTo(places, where) }
}

/** Panel pixels per source pixel of a filled panel. */
export function upscaleOf(fill: PanelFill, rect: Rect, view: Pick<PanelFill, 'cx' | 'cy' | 'zoom'> = fill): number {
  const crop = viewCrop([fill.width, fill.height], [rect[2] - rect[0], rect[3] - rect[1]], view)
  return (rect[2] - rect[0]) / (crop[2] - crop[0])
}

/** The dots an inch a picture really has on paper, when it is enlarged this many times. */
export const realDpi = (print: PrintSize, upscale: number) => Math.round(print.dpi / upscale)

const leaf = (id: string): LayoutNode => ({ panel: id })
const rows = (sizes: number[], children: LayoutNode[]): LayoutNode => ({ split: 'rows', sizes, children })
const cols = (sizes: number[], children: LayoutNode[]): LayoutNode => ({ split: 'cols', sizes, children })

/** The layouts a page starts from. Each can be cut further by hand. */
export const TEMPLATES: { id: string; name: string; layout: LayoutNode }[] = [
  { id: 'one', name: t('One panel'), layout: leaf('1') },
  { id: 'two-rows', name: t('Two rows'), layout: rows([1, 1], [leaf('1'), leaf('2')]) },
  { id: 'two-cols', name: t('Two columns'), layout: cols([1, 1], [leaf('1'), leaf('2')]) },
  { id: 'three-rows', name: t('Three rows'), layout: rows([1, 1, 1], [leaf('1'), leaf('2'), leaf('3')]) },
  { id: 'one-two', name: t('One over two'), layout: rows([1, 1], [leaf('1'), cols([1, 1], [leaf('2'), leaf('3')])]) },
  { id: 'two-one', name: t('Two over one'), layout: rows([1, 1], [cols([1, 1], [leaf('1'), leaf('2')]), leaf('3')]) },
  { id: 'grid', name: t('Two by two'), layout: rows([1, 1], [cols([1, 1], [leaf('1'), leaf('2')]), cols([1, 1], [leaf('3'), leaf('4')])]) },
  { id: 'one-two-one', name: t('One, two, one'), layout: rows([1, 1, 1], [leaf('1'), cols([1, 1], [leaf('2'), leaf('3')]), leaf('4')]) },
  { id: 'tall-left', name: t('Tall panel left'), layout: cols([1, 1], [leaf('1'), rows([1, 1], [leaf('2'), leaf('3')])]) },
  { id: 'tall-right', name: t('Tall panel right'), layout: cols([1, 1], [rows([1, 1], [leaf('1'), leaf('2')]), leaf('3')]) },
  { id: 'tall-left-4', name: t('Tall left, row under'), layout: rows([2, 1], [cols([1, 1], [leaf('1'), rows([1, 1], [leaf('2'), leaf('3')])]), leaf('4')]) },
  { id: 'tall-right-4', name: t('Tall right, row under'), layout: rows([2, 1], [cols([1, 1], [rows([1, 1], [leaf('1'), leaf('2')]), leaf('3')]), leaf('4')]) },
  { id: 'four-rows', name: t('Four rows'), layout: rows([1, 1, 1, 1], [leaf('1'), leaf('2'), leaf('3'), leaf('4')]) },
  { id: 'one-three', name: t('One over three'), layout: rows([3, 2], [leaf('1'), cols([1, 1, 1], [leaf('2'), leaf('3'), leaf('4')])]) },
  { id: 'two-one-two', name: t('Two, one, two'), layout: rows([1, 1, 1], [cols([1, 1], [leaf('1'), leaf('2')]), leaf('3'), cols([1, 1], [leaf('4'), leaf('5')])]) },
  { id: 'one-two-two', name: t('One, two, two'), layout: rows([1, 1, 1], [leaf('1'), cols([1, 1], [leaf('2'), leaf('3')]), cols([1, 1], [leaf('4'), leaf('5')])]) },
  { id: 'two-three', name: t('Two over three'), layout: rows([3, 2], [cols([1, 1], [leaf('1'), leaf('2')]), cols([1, 1, 1], [leaf('3'), leaf('4'), leaf('5')])]) },
  { id: 'three-by-two', name: t('Three rows of two'), layout: rows([1, 1, 1], [cols([1, 1], [leaf('1'), leaf('2')]), cols([1, 1], [leaf('3'), leaf('4')]), cols([1, 1], [leaf('5'), leaf('6')])]) },
  { id: 'one-two-three', name: t('One, two, three'), layout: rows([3, 2, 2], [leaf('1'), cols([1, 1], [leaf('2'), leaf('3')]), cols([1, 1, 1], [leaf('4'), leaf('5'), leaf('6')])]) },
  { id: 'eight', name: t('Four rows of two'), layout: rows([1, 1, 1, 1], [1, 3, 5, 7].map((first) => cols([1, 1], [leaf(String(first)), leaf(String(first + 1))]))) },
  { id: 'nine', name: t('Three by three'), layout: rows([1, 1, 1], [1, 4, 7].map((first) => cols([1, 1, 1], [0, 1, 2].map((step) => leaf(String(first + step)))))) },
]

/** The most panels a layout above has. */
export const MOST_PANELS = 9

/** Whether two pages are cut the same way, however their panels are named and sized. */
export function sameCut(one: LayoutNode, other: LayoutNode): boolean {
  if (isLeaf(one) || isLeaf(other)) return isLeaf(one) && isLeaf(other)
  return one.split === other.split && one.children.length === other.children.length && one.children.every((child, index) => sameCut(child, other.children[index]))
}

export function isLeaf(node: LayoutNode): node is { panel: string } {
  return 'panel' in node
}

/** The panel ids in reading order: left to right, top to bottom, as the tree is cut. */
export function panelIds(node: LayoutNode): string[] {
  return isLeaf(node) ? [node.panel] : node.children.flatMap(panelIds)
}

/** The panels in the order a reader reads them: by their top edge, then left to right. Panels
 * whose tops are within a gutter of each other count as one row. This is the order of their numbers. */
export function readingOrder(rects: Record<string, Rect>, gutter: number): string[] {
  return Object.keys(rects).sort((a, b) => {
    const [ax, ay] = rects[a]
    const [bx, by] = rects[b]
    if (Math.abs(ay - by) > Math.max(2, gutter)) return ay - by
    return ax - bx
  })
}

/** One gap between two parts of a split, where a drag resizes the two. */
export interface Gutter {
  /** The split's place in the tree: child indexes from the root. */
  path: number[]
  /** The gap is between part `index` and part `index + 1`. */
  index: number
  axis: 'rows' | 'cols'
  /** The gap itself, in page pixels. */
  rect: Rect
  /** The two parts' lengths along the axis, and the room all parts share. */
  lengths: [number, number]
  room: number
}

/** Every panel's rectangle and every gutter, as the server works them out (page.layout_rects). */
export function layoutRects(page: Pick<PageDoc, 'layout' | 'size' | 'margin' | 'gutter'>): { rects: Record<string, Rect>; gutters: Gutter[] } {
  const rects: Record<string, Rect> = {}
  const gutters: Gutter[] = []
  const gutter = page.gutter
  const place = (node: LayoutNode, path: number[], x0: number, y0: number, x1: number, y1: number) => {
    if (isLeaf(node)) {
      rects[node.panel] = [Math.round(x0), Math.round(y0), Math.round(x1), Math.round(y1)]
      return
    }
    const across = node.split === 'cols'
    const start = across ? x0 : y0
    const end = across ? x1 : y1
    const room = end - start - gutter * (node.children.length - 1)
    const total = node.sizes.reduce((sum, size) => sum + size, 0)
    const parts = node.sizes.map((size) => (room * size) / total)
    let at = start
    node.children.forEach((child, index) => {
      const part = parts[index]
      if (across) place(child, [...path, index], at, y0, at + part, y1)
      else place(child, [...path, index], x0, at, x1, at + part)
      if (index < node.children.length - 1) {
        const gap: Rect = across ? [at + part, y0, at + part + gutter, y1] : [x0, at + part, x1, at + part + gutter]
        gutters.push({ path, index, axis: node.split, rect: gap, lengths: [part, parts[index + 1]], room })
      }
      at += part + gutter
    })
  }
  const [width, height] = page.size
  place(page.layout, [], page.margin, page.margin, width - page.margin, height - page.margin)
  return { rects, gutters }
}

/** The node at a path, and a copy of the tree with that node replaced. */
function nodeAt(root: LayoutNode, path: number[]): LayoutNode {
  let node = root
  for (const index of path) {
    if (isLeaf(node)) break
    node = node.children[index]
  }
  return node
}

function replaceAt(root: LayoutNode, path: number[], next: LayoutNode): LayoutNode {
  if (!path.length || isLeaf(root)) return next
  const [head, ...rest] = path
  return { ...root, children: root.children.map((child, index) => (index === head ? replaceAt(child, rest, next) : child)) }
}

/** The path from the root to a panel's leaf. */
function pathOf(root: LayoutNode, id: string, path: number[] = []): number[] | null {
  if (isLeaf(root)) return root.panel === id ? path : null
  for (let index = 0; index < root.children.length; index += 1) {
    const found = pathOf(root.children[index], id, [...path, index])
    if (found) return found
  }
  return null
}

/** The two parts by a gutter after a drag of `by` page pixels; neither gets smaller than a panel may be. */
export function dragGutter(root: LayoutNode, gutter: Gutter, by: number): LayoutNode {
  const node = nodeAt(root, gutter.path)
  if (isLeaf(node)) return root
  const [a, b] = gutter.lengths
  const first = Math.min(a + b - MIN_PANEL * 2, Math.max(MIN_PANEL * 2, a + by))
  const total = node.sizes.reduce((sum, size) => sum + size, 0)
  const sizes = [...node.sizes]
  sizes[gutter.index] = (first / gutter.room) * total
  sizes[gutter.index + 1] = ((a + b - first) / gutter.room) * total
  return replaceAt(root, gutter.path, { ...node, sizes })
}

/** The smallest whole number not yet a panel's id. */
export function freeId(root: LayoutNode): string {
  const used = new Set(panelIds(root))
  let next = 1
  while (used.has(String(next))) next += 1
  return String(next)
}

/** Cut a panel in two: side by side ('cols') or one above the other ('rows'). The new panel comes after it. */
export function splitPanel(root: LayoutNode, id: string, axis: 'rows' | 'cols'): { layout: LayoutNode; added: string } | null {
  const path = pathOf(root, id)
  if (!path) return null
  const added = freeId(root)
  const parentPath = path.slice(0, -1)
  const parent = path.length ? nodeAt(root, parentPath) : null
  if (parent && !isLeaf(parent) && parent.split === axis) {
    // The same direction as its split: one more part there, so one gutter resizes them all.
    const index = path[path.length - 1]
    const half = parent.sizes[index] / 2
    const sizes = [...parent.sizes.slice(0, index), half, half, ...parent.sizes.slice(index + 1)]
    const children = [...parent.children.slice(0, index + 1), leaf(added), ...parent.children.slice(index + 1)]
    return { layout: replaceAt(root, parentPath, { split: axis, sizes, children }), added }
  }
  return { layout: replaceAt(root, path, { split: axis, sizes: [1, 1], children: [leaf(id), leaf(added)] }), added }
}

/** Join a panel with what is next to it in its split: a single panel next to it first (the next
 * one, else the one before); if both neighbours are cut further, the whole next part (else the one
 * before), all its panels taken in. Returns the ids that went, or why it cannot be done. */
export function mergePanel(root: LayoutNode, id: string): { layout: LayoutNode; removed: string[] } | { error: string } {
  const path = pathOf(root, id)
  if (!path || !path.length) return { error: t('One panel fills the page: there is nothing to join it with.') }
  const parentPath = path.slice(0, -1)
  const parent = nodeAt(root, parentPath)
  if (isLeaf(parent)) return { error: t('Nothing to join.') }
  const index = path[path.length - 1]
  const single = [index + 1, index - 1].find((candidate) => {
    const sibling = parent.children[candidate]
    return sibling !== undefined && isLeaf(sibling)
  })
  const other = single ?? (index + 1 < parent.children.length ? index + 1 : index - 1)
  const removed = panelIds(parent.children[other])
  const sizes = parent.sizes.filter((_, at) => at !== other)
  const children = parent.children.filter((_, at) => at !== other)
  sizes[children.findIndex((child) => isLeaf(child) && child.panel === id)] += parent.sizes[other]
  const next: LayoutNode = children.length === 1 ? children[0] : { split: parent.split, sizes, children }
  return { layout: replaceAt(root, parentPath, next), removed }
}

/** A template's layout with the images of the panels before it, in the order of the panels' numbers: taken and put
 * in by the same order, so that the story stays. The tree itself is cut in another order where a panel is tall. An
 * image keeps its zoom and its place where its new panel has the shape of the old one. */
export function applyTemplate(page: Pick<PageDoc, 'layout' | 'size' | 'margin' | 'gutter' | 'panels'>, template: LayoutNode): { layout: LayoutNode; panels: Record<string, PanelFill> } {
  const [old, now] = [page.layout, template].map((layout) => {
    const { rects } = layoutRects({ ...page, layout })
    return readingOrder(rects, page.gutter).map((id) => ({ id, shape: (rects[id][2] - rects[id][0]) / (rects[id][3] - rects[id][1]) }))
  })
  const before = old.filter(({ id }) => page.panels[id])
  const next: Record<string, PanelFill> = {}
  now.forEach(({ id, shape }, index) => {
    const was = before[index]
    if (!was) return
    const fill = page.panels[was.id]
    next[id] = Math.abs(was.shape / shape - 1) < 0.01 ? { ...fill } : { ...fill, cx: undefined, cy: undefined, zoom: undefined }
  })
  return { layout: template, panels: next }
}

/** The crop of a source image a panel shows (page.view_crop): the panel's shape, zoomed, inside the image. */
export function viewCrop(image: [number, number], panel: [number, number], view: Pick<PanelFill, 'cx' | 'cy' | 'zoom'>): Rect {
  const [width, height] = image
  const want = panel[0] / panel[1]
  const [baseW, baseH] = width / height > want ? [height * want, height] : [width, width / want]
  const zoom = Math.min(MAX_ZOOM, Math.max(1, view.zoom ?? 1))
  const cropW = baseW / zoom
  const cropH = baseH / zoom
  const cx = view.cx ?? width / 2
  const cy = view.cy ?? height / 2
  const x0 = Math.min(Math.max(0, cx - cropW / 2), width - cropW)
  const y0 = Math.min(Math.max(0, cy - cropH / 2), height - cropH)
  return [x0, y0, x0 + cropW, y0 + cropH]
}

/** A view that keeps its crop inside the image, with the middle written as the crop's own. */
export function settledView(image: [number, number], panel: [number, number], view: Pick<PanelFill, 'cx' | 'cy' | 'zoom'>) {
  const crop = viewCrop(image, panel, view)
  const zoom = Math.min(MAX_ZOOM, Math.max(1, view.zoom ?? 1))
  return { cx: Math.round(((crop[0] + crop[2]) / 2) * 10) / 10, cy: Math.round(((crop[1] + crop[3]) / 2) * 10) / 10, zoom: Math.round(zoom * 1000) / 1000 }
}
