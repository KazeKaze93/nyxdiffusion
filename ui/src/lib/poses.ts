import { t } from '@/lib/i18n'
import type { PoseFigure, PosePoint } from '@/types'

/* Ready poses: a figure of bones in space, turned to any side, drawn as the skeleton a pose
 * ControlNet follows and as a map of what is near and what is far. All of it is reckoned here:
 * no pictures are kept or fetched. */

type Vec = [number, number, number]
/** A limb: where its upper and its lower part point. `forward` from hanging down (0) through
 * straight ahead (90) to up (180), `out` from the body, both in degrees. */
type Limb = [forward: number, out: number, forward2: number, out2: number]

interface Body {
  /** The back bent forward, and to the figure's left. */
  back?: [number, number]
  /** The head nodded, and turned to the figure's left. */
  head?: [number, number]
  right: Limb
  left: Limb
  rightLeg: Limb
  leftLeg: Limb
  /** The whole body tipped forward (90: on the front, -90: on the back) and rolled onto its left side. */
  tip?: [number, number]
  /** Turned by this from the start: lying, it is seen along its length. */
  facing?: number
}

export interface ReadyPose {
  key: string
  name: string
  body: Body
}

const HANG: Limb = [4, 12, 14, 6]
const STAND: Limb = [0, 5, 0, 3]

export const POSES: ReadyPose[] = [
  { key: 'standing', name: t('Standing'), body: { right: HANG, left: HANG, rightLeg: STAND, leftLeg: STAND } },
  { key: 'hips', name: t('Hands on hips'), body: { right: [-18, 48, 35, -52], left: [-18, 48, 35, -52], rightLeg: [0, 9, 0, 7], leftLeg: [0, 9, 0, 7] } },
  { key: 'crossed', name: t('Arms crossed'), body: { right: [22, 14, 88, -62], left: [28, 14, 100, -58], rightLeg: STAND, leftLeg: STAND } },
  { key: 'waving', name: t('Waving'), body: { right: [70, 72, 176, 18], left: HANG, rightLeg: STAND, leftLeg: STAND, head: [0, -8] } },
  { key: 'arms-up', name: t('Arms up'), body: { right: [172, 28, 178, 12], left: [172, 28, 178, 12], rightLeg: [0, 9, 0, 7], leftLeg: [0, 9, 0, 7] } },
  { key: 'reaching', name: t('Reaching out'), body: { back: [10, 0], right: [86, 6, 88, 2], left: [-14, 14, 6, 8], rightLeg: [16, 4, 8, 3], leftLeg: [-14, 4, -22, 3] } },
  { key: 'thinking', name: t('Hand on the chin'), body: { right: [30, 4, 150, -22], left: [22, 10, 86, -56], rightLeg: STAND, leftLeg: [6, 6, 0, 4], head: [10, -10] } },
  { key: 'walking', name: t('Walking'), body: { back: [4, 0], right: [-26, 9, -6, 6], left: [26, 9, 48, 4], rightLeg: [26, 3, 14, 2], leftLeg: [-14, 3, -40, 2] } },
  { key: 'running', name: t('Running'), body: { back: [16, 0], right: [-52, 12, 30, 6], left: [44, 10, 128, -4], rightLeg: [74, 3, 2, 2], leftLeg: [-22, 3, -84, 2] } },
  { key: 'jumping', name: t('Jumping'), body: { back: [-6, 0], right: [140, 46, 168, 30], left: [140, 46, 168, 30], rightLeg: [38, 12, -52, 8], leftLeg: [14, 14, -78, 8], head: [-10, 0] } },
  { key: 'kick', name: t('High kick'), body: { back: [-16, 0], right: [40, 20, 118, -14], left: [30, 26, 112, -14], rightLeg: [104, 8, 102, 8], leftLeg: [-4, 4, -8, 3] } },
  { key: 'fighting', name: t('Fighting stance'), body: { back: [8, 0], right: [34, 16, 140, -14], left: [52, 14, 136, -18], rightLeg: [-16, 12, -42, 8], leftLeg: [34, 12, -4, 8] } },
  { key: 'dancing', name: t('Dancing'), body: { back: [-4, 8], right: [150, 34, 176, -20], left: [40, 74, 60, 60], rightLeg: [0, 3, 0, 2], leftLeg: [58, 40, -54, -26], head: [-6, 14] } },
  { key: 'bending', name: t('Bending forward'), body: { back: [72, 0], right: [14, 6, 10, 4], left: [14, 6, 10, 4], rightLeg: [-6, 7, 2, 5], leftLeg: [-6, 7, 2, 5], head: [-24, 0] } },
  { key: 'chair', name: t('Sitting on a chair'), body: { right: [24, 8, 78, -4], left: [24, 8, 78, -4], rightLeg: [88, 9, 4, 5], leftLeg: [88, 9, 4, 5] } },
  { key: 'floor', name: t('Sitting on the floor'), body: { back: [-18, 0], right: [-38, 16, -26, 10], left: [-38, 16, -26, 10], rightLeg: [86, 7, 86, 5], leftLeg: [132, 7, 34, 5] } },
  { key: 'cross-legged', name: t('Sitting cross-legged'), body: { back: [4, 0], right: [26, 20, 66, -4], left: [26, 20, 66, -4], rightLeg: [82, 52, 70, -62], leftLeg: [82, 52, 84, -62] } },
  { key: 'kneeling', name: t('Kneeling'), body: { right: [16, 9, 40, -10], left: [16, 9, 40, -10], rightLeg: [2, 8, -88, 5], leftLeg: [2, 8, -88, 5] } },
  { key: 'one-knee', name: t('On one knee'), body: { back: [6, 0], right: [34, 10, 76, -8], left: [10, 14, 24, 6], rightLeg: [88, 6, 2, 4], leftLeg: [-4, 5, -88, 3] } },
  { key: 'crouching', name: t('Crouching'), body: { back: [30, 0], right: [52, 8, 66, -6], left: [52, 8, 66, -6], rightLeg: [116, 18, -26, 6], leftLeg: [116, 18, -26, 6], head: [-16, 0] } },
  { key: 'all-fours', name: t('On all fours'), body: { back: [86, 0], right: [4, 5, 0, 3], left: [4, 5, 0, 3], rightLeg: [4, 6, -88, 4], leftLeg: [4, 6, -88, 4], head: [-46, 0] } },
  { key: 'on-back', name: t('Lying on the back'), body: { tip: [-90, 0], facing: 90, right: [150, 40, 174, -30], left: [2, 26, 6, 18], rightLeg: [2, 7, 0, 5], leftLeg: [44, 8, -38, 5] } },
  { key: 'on-front', name: t('Lying on the front'), body: { tip: [90, 0], facing: 90, back: [-28, 0], right: [80, 10, 172, -16], left: [80, 10, 172, -16], rightLeg: [0, 7, -74, 4], leftLeg: [0, 7, -52, 4], head: [-18, 0] } },
  { key: 'on-side', name: t('Lying on the side'), body: { tip: [0, 90], right: [34, 10, 66, -14], left: [112, 4, 150, 8], rightLeg: [40, 4, -30, 2], leftLeg: [14, 2, -8, 2] } },
]

/** The sides it is looked at from: turned by, seen from above by, in degrees. */
export const VIEWS: { key: string; name: string; turn: number; above: number }[] = [
  { key: 'front', name: t('From the front'), turn: 0, above: 0 },
  { key: 'three-quarter', name: t('Three-quarter'), turn: 40, above: 0 },
  { key: 'side', name: t('From the side'), turn: 90, above: 0 },
  { key: 'back', name: t('From behind'), turn: 180, above: 0 },
  { key: 'above', name: t('From above'), turn: 25, above: 55 },
]

// The parts of the body, in metres of a figure of 1.72.
const [SPINE, NECK, SHOULDER, HIP, UPPER, FORE, THIGH, SHIN, HEAD] = [0.42, 0.045, 0.17, 0.095, 0.29, 0.25, 0.42, 0.42, 0.12]
const RAD = Math.PI / 180
const add = (a: Vec, b: Vec, by = 1): Vec => [a[0] + b[0] * by, a[1] + b[1] * by, a[2] + b[2] * by]
const mix = (a: Vec, b: Vec, share: number): Vec => add(a, add(b, a, -1), share)

/** Turned about the axis across the body (forward), then about the one through it (to the figure's left). */
const bent = ([x, y, z]: Vec, forward: number, left: number): Vec => {
  const [cf, sf, cl, sl] = [Math.cos(forward * RAD), Math.sin(forward * RAD), Math.cos(left * RAD), Math.sin(left * RAD)]
  const [y1, z1] = [y * cf - z * sf, y * sf + z * cf]
  return [x * cl + y1 * sl, y1 * cl - x * sl, z1]
}
const turned = ([x, y, z]: Vec, by: number): Vec => [x * Math.cos(by * RAD) + z * Math.sin(by * RAD), y, z * Math.cos(by * RAD) - x * Math.sin(by * RAD)]
/** Where a limb points; `side`: 1 the figure's left (the right of a picture of its front), -1 its right. */
const pointing = (forward: number, out: number, side: number): Vec =>
  [side * Math.sin(out * RAD), -Math.cos(forward * RAD) * Math.cos(out * RAD), Math.sin(forward * RAD) * Math.cos(out * RAD)]

interface Round {
  from: Vec
  to: Vec
  /** Its thickness at both ends. */
  r1: number
  r2: number
}

interface Standing {
  /** OpenPose's eighteen, with the way each looks, where it can be hidden by the head. */
  joints: Vec[]
  looks: (Vec | null)[]
  rounds: Round[]
}

/** The figure in space, facing the viewer: x to the right of the picture, y up, z to the viewer. */
export function inSpace(pose: ReadyPose, mirror = false): Standing {
  const { body } = pose
  const [bend, lean] = body.back ?? [0, 0]
  const [nod, look] = body.head ?? [0, 0]
  const back = (v: Vec) => bent(v, bend, lean)
  const hip: Vec = [0, 0, 0]
  const neck = back([0, SPINE + 0.06, 0])
  const skull = (v: Vec) => add(add(neck, back([0, NECK, 0])), back(bent(turned(add(v, [0, HEAD, 0.02]), look), nod, 0)))
  const way = (v: Vec) => back(bent(turned(v, look), nod, 0))
  const limb = (start: Vec, [f1, o1, f2, o2]: Limb, side: number, a: number, b: number): [Vec, Vec, Vec] => {
    const mid = add(start, pointing(f1, o1, side), a)
    return [start, mid, add(mid, pointing(f2, o2, side), b)]
  }
  const arm = (side: number, how: Limb) => limb(back([side * SHOULDER, SPINE + 0.03, 0]), how, side, UPPER, FORE)
  const leg = (side: number, how: Limb) => limb([side * HIP, -0.02, 0], how, side, THIGH, SHIN)
  const [ra, la, rl, ll] = [arm(-1, body.right), arm(1, body.left), leg(-1, body.rightLeg), leg(1, body.leftLeg)]
  const eye = (side: number) => skull([side * 0.032, 0.02, 0.085])
  const ear = (side: number) => skull([side * 0.075, 0, 0])
  let joints: Vec[] = [skull([0, -0.015, 0.105]), neck, ...ra, ...la, ...rl, ...ll, eye(-1), eye(1), ear(-1), ear(1)]
  const none = null
  let looks: (Vec | null)[] = [way([0, 0, 1]), ...Array(13).fill(none), way([-0.4, 0, 0.92]), way([0.4, 0, 0.92]), way([-1, 0, 0.1]), way([1, 0, 0.1])]
  const hand = ([, elbow, wrist]: Vec[]): Round => ({ from: wrist, to: mix(elbow, wrist, 1.38), r1: 0.036, r2: 0.03 })
  // A foot stands across its shin, forward; that of a leg folded back points on along it.
  const foot = ([, knee, ankle]: Vec[]): Round => {
    const shin = add(ankle, knee, -1)
    const length = Math.hypot(...shin)
    const along: Vec = [shin[0] / length, shin[1] / length, shin[2] / length]
    const behind = Math.min(1, Math.max(0, -along[2] * 1.4 - 0.2))
    const forward: Vec = add(add([0, 0, 1 - behind], along, -along[2] * (1 - behind)), along, behind)
    const size = Math.hypot(...forward) || 1
    const toe = add(add(ankle, along, 0.05), [forward[0] / size, forward[1] / size, forward[2] / size], 0.17)
    return { from: add(ankle, along, 0.03), to: toe, r1: 0.045, r2: 0.034 }
  }
  const part = (from: Vec, to: Vec, r1: number, r2: number): Round => ({ from, to, r1, r2 })
  let rounds: Round[] = [
    // The trunk: a middle and two flanks, wider at the chest and at the hips.
    part(back([0, SPINE - 0.03, 0.01]), hip, 0.115, 0.105),
    ...[-1, 1].flatMap((side) => [
      part(back([side * 0.085, SPINE - 0.05, 0.005]), back([side * 0.055, SPINE * 0.4, 0]), 0.1, 0.082),
      part(back([side * 0.055, SPINE * 0.4, 0]), [side * 0.075, -0.02, 0], 0.082, 0.1),
      part(back([0, SPINE + 0.03, 0]), back([side * SHOULDER, SPINE + 0.03, 0]), 0.06, 0.058),
    ]),
    part(neck, skull([0, -0.05, 0]), 0.05, 0.05),
    part(skull([0, 0.035, 0]), skull([0, -0.045, 0.025]), 0.1, 0.066),
    ...[ra, la].flatMap((one) => [part(one[0], one[1], 0.055, 0.042), part(one[1], one[2], 0.042, 0.03), hand(one)]),
    ...[rl, ll].flatMap((one) => [part(one[0], one[1], 0.088, 0.058), part(one[1], one[2], 0.058, 0.038), foot(one)]),
  ]
  const [tip, roll] = body.tip ?? [0, 0]
  const laid = (v: Vec) => turned(bent(v, tip, roll), body.facing ?? 0)
  joints = joints.map(laid)
  looks = looks.map((one) => one && laid(one))
  rounds = rounds.map((one) => ({ ...one, from: laid(one.from), to: laid(one.to) }))
  if (!mirror) return { joints, looks, rounds }
  const over = (v: Vec): Vec => [-v[0], v[1], v[2]]
  // What was its left is its right now: the points change places too.
  const place = [0, 1, 5, 6, 7, 2, 3, 4, 11, 12, 13, 8, 9, 10, 15, 14, 17, 16]
  return { joints: place.map((one) => over(joints[one])), looks: place.map((one) => looks[one] && over(looks[one]!)), rounds: rounds.map((one) => ({ ...one, from: over(one.from), to: over(one.to) })) }
}

export interface Seen {
  figure: PoseFigure
  /** Its parts in the pixels of the frame, the nearer the greater the depth. */
  rounds: { x1: number; y1: number; z1: number; r1: number; x2: number; y2: number; z2: number; r2: number }[]
}

export interface Look {
  /** Turned to the picture's right by, and seen from above by, in degrees. */
  turn: number
  above: number
  mirror?: boolean
}

const EYE = 4.2 // how far the viewer stands, in metres
const FILLS = 0.92 // the share of the frame the figure takes

/** The figure as it is seen in a frame of this size, as large as fits it. */
export function seen(pose: ReadyPose, { turn, above, mirror }: Look, width: number, height: number): Seen {
  const { joints, looks, rounds } = inSpace(pose, mirror)
  const all = rounds.flatMap((one) => [one.from, one.to])
  const middle: Vec = [0, 1, 2].map((axis) => (Math.min(...all.map((one) => one[axis])) + Math.max(...all.map((one) => one[axis]))) / 2) as Vec
  const face = (v: Vec): Vec => {
    const [x, y, z] = turned(v, turn)
    const [c, s] = [Math.cos(above * RAD), Math.sin(above * RAD)]
    return [x, y * c - z * s, y * s + z * c]
  }
  /** Across and down in metres at the middle's distance, and how much nearer things look larger. */
  const project = (v: Vec) => {
    const [x, y, z] = face(add(v, middle, -1))
    const near = EYE / (EYE - z)
    return { x: x * near, y: -y * near, z, near }
  }
  const parts = rounds.map((one) => ({ a: project(one.from), b: project(one.to), r1: one.r1, r2: one.r2 }))
  const edges = parts.flatMap(({ a, b, r1, r2 }) => [[a.x - r1, a.y - r1], [a.x + r1, a.y + r1], [b.x - r2, b.y - r2], [b.x + r2, b.y + r2]])
  const [left, right] = [Math.min(...edges.map((one) => one[0])), Math.max(...edges.map((one) => one[0]))]
  const [top, bottom] = [Math.min(...edges.map((one) => one[1])), Math.max(...edges.map((one) => one[1]))]
  const scale = FILLS * Math.min(width / (right - left), height / (bottom - top))
  const px = (x: number) => width / 2 + (x - (left + right) / 2) * scale
  const py = (y: number) => height / 2 + (y - (top + bottom) / 2) * scale
  const body = joints.map((joint, number): PosePoint => {
    const look = looks[number]
    // The far side of the head hides what is on it: an ear a little later than the eyes.
    if (look && face(look)[2] < (number > 15 ? -0.55 : -0.12)) return null
    const { x, y } = project(joint)
    return [px(x) / width, py(y) / height]
  })
  return {
    figure: { body, left: [], right: [], face: [] },
    rounds: parts.map(({ a, b, r1, r2 }) => ({
      x1: px(a.x), y1: py(a.y), z1: a.z * scale, r1: r1 * a.near * scale, x2: px(b.x), y2: py(b.y), z2: b.z * scale, r2: r2 * b.near * scale,
    })),
  }
}

/** The map of depth: 0 where there is nothing, and from FAR to 255 on the figure, the nearest the lightest. */
const FAR = 90
export function depthOf({ rounds }: Seen, width: number, height: number): Uint8ClampedArray {
  const near = new Float32Array(width * height).fill(-Infinity)
  for (const { x1, y1, z1, r1, x2, y2, z2, r2 } of rounds) {
    // A part is a row of balls, close enough to look smooth.
    const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1, z2 - z1) / Math.max(1, Math.min(r1, r2) / 5)))
    for (let step = 0; step <= steps; step++) {
      const at = step / steps
      const [x, y, z, r] = [x1 + (x2 - x1) * at, y1 + (y2 - y1) * at, z1 + (z2 - z1) * at, r1 + (r2 - r1) * at]
      for (let row = Math.max(0, Math.ceil(y - r)); row <= Math.min(height - 1, y + r); row++) {
        const wide = Math.sqrt(Math.max(0, r * r - (row - y) ** 2))
        for (let column = Math.max(0, Math.ceil(x - wide)); column <= Math.min(width - 1, x + wide); column++) {
          const depth = z + Math.sqrt(Math.max(0, wide * wide - (column - x) ** 2))
          if (depth > near[row * width + column]) near[row * width + column] = depth
        }
      }
    }
  }
  let [low, high] = [Infinity, -Infinity]
  for (const one of near) if (one > -Infinity) [low, high] = [Math.min(low, one), Math.max(high, one)]
  const made = new Uint8ClampedArray(width * height)
  if (high > low) near.forEach((one, place) => { if (one > -Infinity) made[place] = FAR + ((255 - FAR) * (one - low)) / (high - low) })
  return made
}

/** The map as a picture. */
export function depthPicture(look: Seen, width: number, height: number): Promise<Blob | null> {
  const canvas = document.createElement('canvas')
  ;[canvas.width, canvas.height] = [width, height]
  paintDepth(canvas, look)
  return new Promise((done) => canvas.toBlob(done, 'image/png'))
}

export function paintDepth(canvas: HTMLCanvasElement, look: Seen) {
  const { width, height } = canvas
  const picture = new ImageData(width, height)
  const map = depthOf(look, width, height)
  for (let place = 0; place < map.length; place++) {
    picture.data.fill(map[place], place * 4, place * 4 + 3)
    picture.data[place * 4 + 3] = 255
  }
  canvas.getContext('2d')!.putImageData(picture, 0, 0)
}
