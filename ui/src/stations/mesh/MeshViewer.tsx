import { useEffect, useRef, useState, type ReactNode } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { Grid3x3, Rotate3d, RotateCcw } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/controls'
import { t } from '@/lib/i18n'

import { HdriPicker, PoweredBy } from './HdriPicker'

const LIGHT_KEY = 'nyxdiffusion.mesh.light'
const STUDIO = 'studio'

const storedLight = () => {
  try {
    return localStorage.getItem(LIGHT_KEY) || STUDIO
  } catch {
    return STUDIO
  }
}

/** A colour of the page's theme (an `hsl` token of index.css) for three.js. */
function token(element: Element, name: string) {
  const value = getComputedStyle(element).getPropertyValue(name).trim()
  const [h, s, l] = value.split(/\s+/)
  return new THREE.Color(h ? `hsl(${h}, ${s}, ${l})` : '#808080')
}

/** What the viewer keeps between draws: the scene's parts the buttons and the light change. */
interface View {
  controls: OrbitControls
  reset: () => void
  /** Something in the scene changed: draw it once more. */
  redraw: () => void
  materials: THREE.MeshStandardMaterial[]
  scene: THREE.Scene
  renderer: THREE.WebGLRenderer
  lamps: THREE.Light[]
  plain: THREE.Color
  /** The HDRI's textures in use, freed when another comes or the view goes. */
  lit: THREE.Texture[]
}

const freed = (view: View) => {
  view.lit.forEach((texture) => texture.dispose())
  view.lit = []
}

/** A .glb shown in 3D: dragged to turn it, wheel to come closer, right-drag to move it. It turns
 * by itself until touched; Wires shows its faces, Reset brings back the first view. Light: the
 * studio's lamps, or an HDRI from Poly Haven fetched into the data folder. What is chosen here
 * (turning, wires, light) stays when another model is shown. `actions` stand at the end of the
 * bar over the model, `below` in the line under it. */
export function MeshViewer({ url, actions, below }: { url: string; actions?: ReactNode; below?: ReactNode }) {
  const holder = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading')
  const [faces, setFaces] = useState(0)
  const [turning, setTurning] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const turns = useRef(turning)
  turns.current = turning
  const [wires, setWires] = useState(false)
  const view = useRef<View | null>(null)
  const [light, setLightNow] = useState(storedLight)
  const [lit, setLit] = useState<'studio' | 'loading' | 'shown' | 'failed'>('studio')
  const [hdris, setHdris] = useState<string[]>([])
  const setLight = (next: string) => {
    setLightNow(next)
    try {
      localStorage.setItem(LIGHT_KEY, next)
    } catch {
      // Not kept: the studio's next time.
    }
  }
  const readHdris = () =>
    api
      .hdriList()
      .then((found) => setHdris(found.hdris.map((one) => one.file)))
      .catch(() => setHdris([]))
  useEffect(() => {
    void readHdris()
  }, [])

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
    const plain = token(element, '--muted')
    scene.background = plain
    const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100)
    const sky = new THREE.HemisphereLight(0xffffff, 0x444450, 1.6)
    scene.add(sky)
    const key = new THREE.DirectionalLight(0xffffff, 2.2)
    key.position.set(2, 3, 4)
    scene.add(key)
    const rim = new THREE.DirectionalLight(0xffffff, 0.8)
    rim.position.set(-3, 1, -2)
    scene.add(rim)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.autoRotate = turns.current
    controls.autoRotateSpeed = 1.5
    controls.addEventListener('start', () => {
      controls.autoRotate = false
      setTurning(false)
    })
    // Drawn only when something moved: a model that stands still costs the graphics card nothing.
    let stale = true
    const redraw = () => {
      stale = true
    }
    controls.addEventListener('change', redraw)
    const materials: THREE.MeshStandardMaterial[] = []
    const first = { position: new THREE.Vector3(0, 0.4, 3), target: new THREE.Vector3() }
    // As far away as it takes for the whole of it to be seen from any side: its sphere has the radius 1.
    const reset = () => {
      const upright = THREE.MathUtils.degToRad(camera.fov / 2)
      const half = Math.min(upright, Math.atan(Math.tan(upright) * camera.aspect))
      camera.position.copy(first.position).setLength(1.03 / Math.sin(half))
      controls.target.copy(first.target)
      controls.update()
    }
    view.current = { controls, reset, redraw, materials, scene, renderer, lamps: [sky, key, rim], plain, lit: [] }

    const size = () => {
      const width = element.clientWidth || 1
      const height = element.clientHeight || 1
      renderer.setSize(width, height, false)
      renderer.domElement.style.width = '100%'
      renderer.domElement.style.height = '100%'
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      redraw()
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
        size()
        reset()
        redraw()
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
      if (!stale) return
      stale = false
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
      if (view.current) freed(view.current)
      renderer.dispose()
      // A browser holds few of these at once: this one is given back now, not when it is swept up.
      renderer.forceContextLoss()
      renderer.domElement.remove()
      view.current = null
    }
  }, [url])

  useEffect(() => {
    view.current?.materials.forEach((material) => {
      material.wireframe = wires
    })
    view.current?.redraw()
  }, [wires, state])

  // The light: the studio's lamps, or the HDRI around the model, lighting it and behind it.
  const hdri = light !== STUDIO && hdris.includes(light) ? light : ''
  useEffect(() => {
    const current = view.current
    if (!current) return
    const studio = () => {
      freed(current)
      current.scene.environment = null
      current.scene.background = current.plain
      current.lamps.forEach((lamp) => (lamp.visible = true))
      current.redraw()
    }
    if (!hdri) {
      studio()
      setLit('studio')
      return
    }
    let gone = false
    setLit('loading')
    new HDRLoader().load(
      api.hdriUrl(hdri),
      (texture) => {
        if (gone || view.current !== current) {
          texture.dispose()
          return
        }
        texture.mapping = THREE.EquirectangularReflectionMapping
        const maker = new THREE.PMREMGenerator(current.renderer)
        const around = maker.fromEquirectangular(texture).texture
        maker.dispose()
        freed(current)
        current.lit = [texture, around]
        current.scene.environment = around
        current.scene.background = texture
        current.lamps.forEach((lamp) => (lamp.visible = false))
        current.redraw()
        setLit('shown')
      },
      undefined,
      () => {
        if (gone) return
        studio()
        setLit('failed')
      },
    )
    return () => {
      gone = true
    }
  }, [hdri, state])

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-11 flex-wrap items-center gap-1.5 border-b px-4 py-1.5 max-xl:px-3">
        <Button size="sm" variant={turning ? 'secondary' : 'outline'} aria-pressed={turning} title={t('Turn')}
          onClick={() => {
            const next = !turning
            setTurning(next)
            if (view.current) view.current.controls.autoRotate = next
          }}>
          <Rotate3d className="xl:hidden" aria-hidden />
          <span className="max-xl:sr-only">{t('Turn')}</span>
        </Button>
        <Button size="sm" variant={wires ? 'secondary' : 'outline'} aria-pressed={wires} onClick={() => setWires(!wires)}
          title={t('Show the faces of the model as lines')}>
          <Grid3x3 className="xl:hidden" aria-hidden />
          <span className="max-xl:sr-only">{t('Wires')}</span>
        </Button>
        <Button size="sm" variant="outline" title={t('Reset the view')} onClick={() => view.current?.reset()}>
          <RotateCcw className="xl:hidden" aria-hidden />
          <span className="max-xl:sr-only">{t('Reset the view')}</span>
        </Button>
        <Select
          label={t('Lighting')}
          className="h-8 w-40 text-xs max-xl:w-28"
          value={hdri || STUDIO}
          options={[STUDIO, ...hdris]}
          renderOption={(value) => (value === STUDIO ? t('Studio lamps') : value.replace(/\.hdr$/, '').replace(/_/g, ' '))}
          onValueChange={setLight}
        />
        <HdriPicker
          onChoose={(file) => {
            void readHdris().then(() => setLight(file))
          }}
        />
        {hdri && lit !== 'failed' && <PoweredBy />}
        {lit === 'failed' && <span role="alert" className="text-2xs text-destructive">{t('That HDRI could not be read; the studio’s lamps are on.')}</span>}
        <span className="flex-1" />
        {actions}
      </div>
      <div ref={holder} data-mesh-view={state} data-faces={faces} data-light={lit} className="relative min-h-0 flex-1 overflow-hidden bg-muted">
        {state !== 'shown' && (
          <p role={state === 'failed' ? 'alert' : 'status'} className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">
            {state === 'failed' ? t('This 3D model could not be shown.') : t('Loading the 3D model…')}
          </p>
        )}
      </div>
      <div className="flex min-h-14 items-center gap-3 border-t px-4 py-1.5 text-xs text-muted-foreground">
        {below}
        <span className="ml-auto text-right tabular-nums">
          {state === 'shown' ? t('{0} faces · drag to rotate, scroll to zoom', faces.toLocaleString()) : ''}
        </span>
      </div>
    </div>
  )
}
