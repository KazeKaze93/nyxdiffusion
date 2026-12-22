import { useEffect, useRef } from 'react'

export type SphereLight = { from: number; height: number; colour: string; strength: number }

const parts = (colour: string) => [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16) / 255)

/** How bright each channel of a matte white sphere is where its surface looks along (x, y, z):
 * the light around, and each light by how straight it falls there. */
export function shade(x: number, y: number, z: number, lights: SphereLight[], ambient: number): [number, number, number] {
  const made: [number, number, number] = [0, 0, 0].map(() => 0.08 + (ambient / 100) * 0.45) as [number, number, number]
  for (const light of lights) {
    const [side, height] = [(light.from * Math.PI) / 180, (light.height * Math.PI) / 180]
    const falls = x * Math.cos(side) * Math.cos(height) + y * Math.sin(side) * Math.cos(height) + z * Math.sin(height)
    if (falls <= 0) continue
    parts(light.colour).forEach((share, channel) => (made[channel] += share * falls * (light.strength / 100)))
  }
  return made.map((value) => Math.min(1, value)) as [number, number, number]
}

/** The matte sphere of Relight: lit as the picture will be, drawn anew as the lights move. */
export function LightSphere({ size, lights, ambient }: { size: number; lights: SphereLight[]; ambient: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const key = JSON.stringify([lights, ambient])
  useEffect(() => {
    const pen = canvas.current?.getContext('2d')
    if (!pen) return
    const picture = pen.createImageData(size, size)
    const half = size / 2
    for (let row = 0; row < size; row += 1) {
      for (let column = 0; column < size; column += 1) {
        const [x, y] = [(column + 0.5 - half) / half, (half - row - 0.5) / half]
        const out = Math.hypot(x, y)
        if (out >= 1) continue
        const made = shade(x, y, Math.sqrt(1 - out * out), lights, ambient)
        const at = (row * size + column) * 4
        // Seen as light is: the middle greys lifted.
        made.forEach((value, channel) => (picture.data[at + channel] = 255 * Math.pow(value, 1 / 1.6)))
        picture.data[at + 3] = 255 * Math.min(1, (1 - out) * half)
      }
    }
    pen.putImageData(picture, 0, 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, size])
  return <canvas ref={canvas} aria-hidden width={size} height={size} className="pointer-events-none absolute inset-0 size-full rounded-full" />
}
