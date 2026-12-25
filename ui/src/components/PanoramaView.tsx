import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'

import { t } from '@/lib/i18n'

/* A 360° panorama looked round in (ROADMAP 369): the picture, twice as wide as high and joined at
 * its sides (Compose's `360° panorama`), laid inside a sphere with the camera at its middle. Drag
 * to look round, the wheel to come closer; it turns slowly by itself until touched. Esc or Close
 * ends it. */

const FOV = { least: 30, most: 100, start: 75 }

export function PanoramaView({ url, onClose }: { url: string; onClose: () => void }) {
  const holder = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading')
  const [fov, setFov] = useState(FOV.start)
  const look = useRef({ lon: 0, lat: 0, fov: FOV.start, turning: true })

  useEffect(() => {
    const element = holder.current
    if (!element) return
    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    element.appendChild(renderer.domElement)
    renderer.domElement.style.display = 'block'
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(FOV.start, 1, 0.1, 1100)
    const geometry = new THREE.SphereGeometry(500, 96, 48)
    geometry.scale(-1, 1, 1) // seen from inside
    const material = new THREE.MeshBasicMaterial()
    scene.add(new THREE.Mesh(geometry, material))
    let texture: THREE.Texture | null = null
    let gone = false
    new THREE.TextureLoader().load(
      url,
      (loaded) => {
        if (gone) return loaded.dispose()
        loaded.colorSpace = THREE.SRGBColorSpace
        loaded.anisotropy = renderer.capabilities.getMaxAnisotropy()
        texture = loaded
        material.map = loaded
        material.needsUpdate = true
        setState('shown')
      },
      undefined,
      () => !gone && setState('failed'),
    )

    const fit = () => {
      const width = element.clientWidth
      const height = element.clientHeight
      renderer.setSize(width, height)
      camera.aspect = width / Math.max(1, height)
      camera.updateProjectionMatrix()
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)

    let frame = 0
    const draw = () => {
      const now = look.current
      if (now.turning) now.lon += 0.03
      now.lat = Math.max(-85, Math.min(85, now.lat))
      const phi = THREE.MathUtils.degToRad(90 - now.lat)
      const theta = THREE.MathUtils.degToRad(now.lon)
      camera.lookAt(500 * Math.sin(phi) * Math.cos(theta), 500 * Math.cos(phi), 500 * Math.sin(phi) * Math.sin(theta))
      if (camera.fov !== now.fov) {
        camera.fov = now.fov
        camera.updateProjectionMatrix()
      }
      renderer.render(scene, camera)
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)

    let drag: { x: number; y: number; lon: number; lat: number } | null = null
    const down = (event: PointerEvent) => {
      look.current.turning = false
      drag = { x: event.clientX, y: event.clientY, lon: look.current.lon, lat: look.current.lat }
      renderer.domElement.setPointerCapture(event.pointerId)
    }
    const move = (event: PointerEvent) => {
      if (!drag) return
      // As far as the view is wide: one drag across the window turns by the field of view.
      const degrees = look.current.fov / Math.max(1, element.clientHeight)
      look.current.lon = drag.lon - (event.clientX - drag.x) * degrees
      look.current.lat = drag.lat + (event.clientY - drag.y) * degrees
    }
    const up = () => {
      drag = null
    }
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      look.current.turning = false
      look.current.fov = Math.max(FOV.least, Math.min(FOV.most, look.current.fov + event.deltaY * 0.05))
      setFov(Math.round(look.current.fov))
    }
    const canvas = renderer.domElement
    canvas.addEventListener('pointerdown', down)
    canvas.addEventListener('pointermove', move)
    canvas.addEventListener('pointerup', up)
    canvas.addEventListener('pointercancel', up)
    canvas.addEventListener('wheel', wheel, { passive: false })
    return () => {
      gone = true
      cancelAnimationFrame(frame)
      observer.disconnect()
      canvas.removeEventListener('pointerdown', down)
      canvas.removeEventListener('pointermove', move)
      canvas.removeEventListener('pointerup', up)
      canvas.removeEventListener('pointercancel', up)
      canvas.removeEventListener('wheel', wheel)
      texture?.dispose()
      material.dispose()
      geometry.dispose()
      renderer.dispose()
      canvas.remove()
    }
  }, [url])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div role="dialog" aria-label={t('Look round the panorama')} className="fixed inset-0 z-[60] bg-background" data-panorama data-fov={fov} data-state={state}>
      <div ref={holder} className="absolute inset-0 cursor-grab active:cursor-grabbing" />
      {state !== 'shown' && (
        <p className="absolute inset-0 m-auto h-fit text-center text-sm text-muted-foreground">
          {state === 'loading' ? t('Opening the picture…') : t('The picture could not be opened.')}</p>
      )}
      <div className="absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-3 rounded-md border bg-card/85 px-3 py-1.5 text-xs text-muted-foreground">
        <span>{t('Drag to look around, scroll to zoom')}</span>
        <button
          type="button"
          onClick={onClose}
          className="rounded border border-input px-2 py-0.5 text-foreground outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
        >
          {t('Close')}</button>
      </div>
    </div>
  )
}
