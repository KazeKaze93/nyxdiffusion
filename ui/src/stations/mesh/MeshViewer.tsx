import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'

/** A colour of the page's theme (an `hsl` token of index.css) for three.js. */
function token(element: Element, name: string) {
  const value = getComputedStyle(element).getPropertyValue(name).trim()
  const [h, s, l] = value.split(/\s+/)
  return new THREE.Color(h ? `hsl(${h}, ${s}, ${l})` : '#808080')
}

/** A .glb shown in 3D: dragged to turn it, wheel to come closer, right-drag to move it. It turns
 * by itself until touched; Wires shows its faces, Reset brings back the first view. */
export function MeshViewer({ url, className }: { url: string; className?: string }) {
  const holder = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading')
  const [faces, setFaces] = useState(0)
  const [turning, setTurning] = useState(true)
  const [wires, setWires] = useState(false)
  const view = useRef<{ controls: OrbitControls; reset: () => void; materials: THREE.MeshStandardMaterial[] } | null>(null)

  useEffect(() => {
    const element = holder.current
    if (!element) return
    setState('loading')
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    } catch (failed) {
      // No WebGL here (switched off, or no graphics the browser may use): said, not a crash.
      console.warn('3D view:', failed)
      setState('failed')
      return
    }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    element.appendChild(renderer.domElement)
    const scene = new THREE.Scene()
    scene.background = token(element, '--muted')
    const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100)
    scene.add(new THREE.HemisphereLight(0xffffff, 0x444450, 1.6))
    const key = new THREE.DirectionalLight(0xffffff, 2.2)
    key.position.set(2, 3, 4)
    scene.add(key)
    const rim = new THREE.DirectionalLight(0xffffff, 0.8)
    rim.position.set(-3, 1, -2)
    scene.add(rim)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.autoRotate = true
    controls.autoRotateSpeed = 1.5
    controls.addEventListener('start', () => {
      controls.autoRotate = false
      setTurning(false)
    })
    const materials: THREE.MeshStandardMaterial[] = []
    const first = { position: new THREE.Vector3(0, 0.4, 3), target: new THREE.Vector3() }
    const reset = () => {
      camera.position.copy(first.position)
      controls.target.copy(first.target)
      controls.update()
    }
    view.current = { controls, reset, materials }

    const size = () => {
      const width = element.clientWidth || 1
      const height = element.clientHeight || 1
      renderer.setSize(width, height, false)
      renderer.domElement.style.width = '100%'
      renderer.domElement.style.height = '100%'
      camera.aspect = width / height
      camera.updateProjectionMatrix()
    }
    size()
    const watcher = new ResizeObserver(size)
    watcher.observe(element)

    let stopped = false
    new GLTFLoader().load(
      url,
      (gltf) => {
        if (stopped) return
        const shape = gltf.scene
        let count = 0
        const clay = token(element, '--muted-foreground').lerp(new THREE.Color(0xffffff), 0.55)
        shape.traverse((part) => {
          const piece = part as THREE.Mesh
          if (!piece.isMesh) return
          const indices = piece.geometry.index
          count += (indices ? indices.count : piece.geometry.attributes.position.count) / 3
          const own = piece.material as THREE.MeshStandardMaterial
          // A shape without colours of its own is shown as clay, the same in both themes.
          const material = own && (own.map || own.vertexColors)
            ? own
            : new THREE.MeshStandardMaterial({ color: clay, roughness: 0.75, metalness: 0.0, side: THREE.DoubleSide })
          piece.material = material
          materials.push(material)
        })
        // Centred, as big as the view, standing on nothing.
        const box = new THREE.Box3().setFromObject(shape)
        const middle = box.getCenter(new THREE.Vector3())
        const extent = box.getSize(new THREE.Vector3()).length() || 1
        shape.position.sub(middle)
        shape.scale.setScalar(2 / extent)
        scene.add(shape)
        first.position.set(1.6, 0.9, 2.4)
        reset()
        setFaces(Math.round(count))
        setState('shown')
      },
      undefined,
      () => !stopped && setState('failed'),
    )

    let frame = 0
    const draw = () => {
      frame = requestAnimationFrame(draw)
      controls.update()
      renderer.render(scene, camera)
    }
    draw()
    return () => {
      stopped = true
      cancelAnimationFrame(frame)
      watcher.disconnect()
      controls.dispose()
      scene.traverse((part) => {
        const piece = part as THREE.Mesh
        if (piece.isMesh) {
          piece.geometry.dispose()
          ;(Array.isArray(piece.material) ? piece.material : [piece.material]).forEach((one) => one.dispose())
        }
      })
      renderer.dispose()
      renderer.domElement.remove()
      view.current = null
    }
  }, [url])

  useEffect(() => {
    view.current?.materials.forEach((material) => {
      material.wireframe = wires
    })
  }, [wires, state])

  return (
    <div className={className}>
      <div ref={holder} data-mesh-view={state} data-faces={faces} className="relative size-full min-h-0 overflow-hidden rounded-md bg-muted">
        {state !== 'shown' && (
          <p role={state === 'failed' ? 'alert' : 'status'} className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">
            {state === 'failed' ? t('This 3D model could not be shown.') : t('Loading the 3D model…')}
          </p>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant={turning ? 'secondary' : 'outline'} aria-pressed={turning}
          onClick={() => {
            const next = !turning
            setTurning(next)
            if (view.current) view.current.controls.autoRotate = next
          }}>
          {t('Turn')}
        </Button>
        <Button size="sm" variant={wires ? 'secondary' : 'outline'} aria-pressed={wires} onClick={() => setWires(!wires)}
          title={t('Show the faces of the model as lines')}>
          {t('Wires')}
        </Button>
        <Button size="sm" variant="outline" onClick={() => view.current?.reset()}>{t('Reset the view')}</Button>
        <span className="ml-1 text-[11px] tabular-nums text-muted-foreground">
          {state === 'shown' ? t('{0} faces · drag to turn, wheel to come closer', faces.toLocaleString()) : ''}
        </span>
      </div>
    </div>
  )
}
