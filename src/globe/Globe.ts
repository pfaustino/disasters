import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { QuakeEvent, WeatherEvent } from '../data/types.ts'
import {
  CAMERA_DISTANCE,
  GLOBE_RADIUS,
  PACIFIC_LAT,
  PACIFIC_LON,
  PLACE_CAMERA_DISTANCE,
  latLonToVector3,
} from './geo.ts'
import { FirePool } from './FirePool.ts'
import { HurricanePool } from './HurricanePool.ts'
import { MagLabelPool } from './MagLabels.ts'
import { RipplePool } from './RipplePool.ts'
import { SequenceArcs } from './SequenceArcs.ts'
import { StormLabelPool } from './StormLabels.ts'
import { TornadoPool } from './TornadoPool.ts'

export class Globe {
  readonly renderer: THREE.WebGLRenderer
  readonly camera: THREE.PerspectiveCamera
  readonly controls: OrbitControls
  readonly ripples: RipplePool
  readonly labels: MagLabelPool
  readonly tornadoes: TornadoPool
  readonly hurricanes: HurricanePool
  readonly fires: FirePool
  readonly stormLabels: StormLabelPool
  readonly arcs: SequenceArcs
  private readonly scene = new THREE.Scene()
  private readonly pacificPos = new THREE.Vector3()
  private readonly container: HTMLElement
  private readonly quakeById = new Map<string, QuakeEvent>()
  private readonly raycaster = new THREE.Raycaster()
  private readonly pointer = new THREE.Vector2()
  private selectedId: string | null = null
  private arcMainId: string | null = null
  private hoverMainId: string | null = null

  private pinchStart = 0
  private pinching = false

  constructor(container: HTMLElement) {
    this.container = container
    this.scene.background = new THREE.Color(0x05070a)

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.setSize(container.clientWidth, container.clientHeight)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.05
    this.renderer.domElement.style.touchAction = 'none'
    container.appendChild(this.renderer.domElement)

    this.camera = new THREE.PerspectiveCamera(
      45,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.1,
      40,
    )
    latLonToVector3(PACIFIC_LAT, PACIFIC_LON, CAMERA_DISTANCE, this.pacificPos)
    this.camera.position.copy(this.pacificPos)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.enablePan = false
    this.controls.enableZoom = true
    this.controls.minDistance = 1.35
    this.controls.maxDistance = 6.5
    this.controls.target.set(0, 0, 0)
    this.controls.touches.ONE = THREE.TOUCH.ROTATE
    this.controls.touches.TWO = THREE.TOUCH.PAN
    this.controls.update()

    this.scene.add(this.makeEarth())
    this.scene.add(this.makeAtmosphere())

    this.ripples = new RipplePool()
    this.scene.add(this.ripples.group)
    this.labels = new MagLabelPool()
    this.scene.add(this.labels.group)
    this.stormLabels = new StormLabelPool()
    this.tornadoes = new TornadoPool(this.stormLabels)
    this.scene.add(this.tornadoes.group)
    this.hurricanes = new HurricanePool(this.stormLabels)
    this.scene.add(this.hurricanes.group)
    this.fires = new FirePool(this.stormLabels)
    this.scene.add(this.fires.group)
    this.scene.add(this.stormLabels.group)
    this.arcs = new SequenceArcs()
    this.scene.add(this.arcs.group)

    this.bindPinchZoom()
    this.renderer.domElement.addEventListener('pointermove', this.onPointerMove)
    this.renderer.domElement.addEventListener('pointerleave', this.onPointerLeave)
    window.addEventListener('resize', this.onResize)
  }

  setQuakes(events: QuakeEvent[]): void {
    this.quakeById.clear()
    for (let i = 0; i < events.length; i += 1) this.quakeById.set(events[i].id, events[i])
  }

  setHideAftershocks(hide: boolean): void {
    this.ripples.hideDependents = hide
    this.labels.hideDependents = hide
    if (!hide) return
    this.ripples.clearDependents()
    this.labels.clearDependents()
  }

  focusSequence(event: QuakeEvent | null): void {
    this.selectedId = event?.id ?? null
    this.hoverMainId = null
    this.drawSequence(mainIdOf(event))
  }

  spawn(event: QuakeEvent): void {
    if (!this.ripples.enabled) return
    this.ripples.spawn(event)
    this.labels.spawn(event)
  }

  spawnWeather(event: WeatherEvent): void {
    if (event.kind === 'tornado') this.tornadoes.spawn(event)
    else if (event.kind === 'hurricane') this.hurricanes.spawn(event)
    else this.fires.spawn(event)
  }

  syncLiveHurricanes(events: WeatherEvent[]): void {
    this.hurricanes.sync(events)
  }

  setShowEarthquakes(show: boolean): void {
    this.ripples.enabled = show
    if (!show) {
      this.ripples.clear()
      this.labels.clear()
    }
  }

  setShowMagLabels(show: boolean): void {
    this.labels.enabled = show
    if (!show) this.labels.clear()
  }

  setShowTornadoes(show: boolean): void {
    this.tornadoes.enabled = show
    if (!show) this.tornadoes.clear()
  }

  setShowTornadoLabels(show: boolean): void {
    this.stormLabels.setShow('tornado', show)
  }

  setShowHurricanes(show: boolean): void {
    this.hurricanes.enabled = show
    if (!show) this.hurricanes.clear()
  }

  setShowHurricaneLabels(show: boolean): void {
    this.stormLabels.setShow('hurricane', show)
  }

  setShowFires(show: boolean): void {
    this.fires.enabled = show
    if (!show) this.fires.clear()
  }

  setShowFireLabels(show: boolean): void {
    this.stormLabels.setShow('fire', show)
  }

  clearMarks(): void {
    this.ripples.clear()
    this.labels.clear()
    this.tornadoes.clear()
    this.hurricanes.clear()
    this.fires.clear()
    this.stormLabels.clear()
    this.arcs.clear()
    this.arcMainId = null
    this.selectedId = null
    this.hoverMainId = null
  }

  resetToPacific(): void {
    this.camera.position.copy(this.pacificPos)
    this.controls.target.set(0, 0, 0)
    this.controls.update()
  }

  lookAtLatLon(lat: number, lon: number): void {
    latLonToVector3(lat, lon, PLACE_CAMERA_DISTANCE, this.camera.position)
    this.controls.target.set(0, 0, 0)
    this.controls.update()
  }

  update(dtSec: number): void {
    this.ripples.update(dtSec)
    this.labels.update(dtSec)
    this.tornadoes.update(dtSec)
    this.hurricanes.update(dtSec)
    this.fires.update(dtSec)
    this.stormLabels.update(dtSec)
    this.controls.update()
  }

  render(): void {
    this.renderer.render(this.scene, this.camera)
  }

  dispose(): void {
    window.removeEventListener('resize', this.onResize)
    this.renderer.domElement.removeEventListener('pointermove', this.onPointerMove)
    this.renderer.domElement.removeEventListener('pointerleave', this.onPointerLeave)
    this.unbindPinchZoom()
    this.arcs.dispose()
    this.controls.dispose()
    this.renderer.dispose()
  }

  private drawSequence(mainId: string | null): void {
    if (mainId === this.arcMainId) return
    this.arcMainId = mainId
    if (mainId == null) {
      this.arcs.clear()
      return
    }
    const mainshock = this.quakeById.get(mainId)
    const ids = mainshock?.childIds
    if (!mainshock || !ids || ids.length === 0) {
      this.arcs.clear()
      this.arcMainId = null
      return
    }
    const children: QuakeEvent[] = []
    for (let i = 0; i < ids.length; i += 1) {
      const child = this.quakeById.get(ids[i])
      if (child) children.push(child)
    }
    this.arcs.set(mainshock, children)
  }

  private onPointerMove = (event: PointerEvent): void => {
    if (event.buttons !== 0) return
    const quake = this.pickQuake(event)
    const mainId = mainIdOf(quake)
    if (mainId === this.hoverMainId) return
    this.hoverMainId = mainId
    if (mainId != null) {
      this.drawSequence(mainId)
      return
    }
    this.drawSequence(mainIdOf(this.selectedId ? this.quakeById.get(this.selectedId) ?? null : null))
  }

  private onPointerLeave = (): void => {
    if (this.hoverMainId == null) return
    this.hoverMainId = null
    this.drawSequence(mainIdOf(this.selectedId ? this.quakeById.get(this.selectedId) ?? null : null))
  }

  private pickQuake(event: PointerEvent): QuakeEvent | null {
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
    this.raycaster.setFromCamera(this.pointer, this.camera)
    const hits = this.raycaster.intersectObjects(this.ripples.group.children, false)
    for (let i = 0; i < hits.length; i += 1) {
      const id = hits[i].object.userData.quakeId
      if (typeof id !== 'string' || id.length === 0) continue
      const quake = this.quakeById.get(id)
      if (quake) return quake
    }
    return null
  }

  private makeEarth(): THREE.Mesh {
    const geometry = new THREE.SphereGeometry(GLOBE_RADIUS, 96, 64)
    const material = new THREE.MeshBasicMaterial({ color: 0x1a3d5c })
    const earth = new THREE.Mesh(geometry, material)

    const loader = new THREE.TextureLoader()
    const url = `${import.meta.env.BASE_URL}textures/earth.jpg`
    loader.load(url, (texture) => {
      texture.colorSpace = THREE.SRGBColorSpace
      texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy()
      material.map = texture
      material.color.setHex(0xffffff)
      material.needsUpdate = true
    })

    return earth
  }

  private makeAtmosphere(): THREE.Mesh {
    return new THREE.Mesh(
      new THREE.SphereGeometry(GLOBE_RADIUS * 1.045, 64, 48),
      new THREE.MeshBasicMaterial({
        color: 0x4d7ea8,
        transparent: true,
        opacity: 0.16,
        side: THREE.BackSide,
        depthWrite: false,
      }),
    )
  }

  private bindPinchZoom(): void {
    window.addEventListener('touchstart', this.onPinchStart, { passive: true })
    window.addEventListener('touchmove', this.onPinchMove, { passive: false })
    window.addEventListener('touchend', this.onPinchEnd, { passive: true })
    window.addEventListener('touchcancel', this.onPinchEnd, { passive: true })
  }

  private unbindPinchZoom(): void {
    window.removeEventListener('touchstart', this.onPinchStart)
    window.removeEventListener('touchmove', this.onPinchMove)
    window.removeEventListener('touchend', this.onPinchEnd)
    window.removeEventListener('touchcancel', this.onPinchEnd)
  }

  private onPinchStart = (event: TouchEvent): void => {
    if (event.touches.length !== 2 || touchesOnRange(event)) {
      this.pinching = false
      this.controls.enableRotate = true
      return
    }
    this.pinching = true
    this.pinchStart = touchDistance(event.touches[0], event.touches[1])
    this.controls.enableRotate = false
  }

  private onPinchMove = (event: TouchEvent): void => {
    if (!this.pinching || event.touches.length !== 2) return
    event.preventDefault()
    const distance = touchDistance(event.touches[0], event.touches[1])
    if (this.pinchStart <= 0 || distance <= 0) return
    const ratio = distance / this.pinchStart
    this.pinchStart = distance
    this.controls.dollyOut(Math.pow(ratio, this.controls.zoomSpeed))
    this.controls.update()
  }

  private onPinchEnd = (event: TouchEvent): void => {
    if (event.touches.length >= 2) return
    this.pinching = false
    this.controls.enableRotate = true
  }

  private onResize = (): void => {
    const width = this.container.clientWidth
    const height = Math.max(1, this.container.clientHeight)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(width, height)
  }
}

function mainIdOf(event: QuakeEvent | null | undefined): string | null {
  if (!event) return null
  if (event.sequenceRole === 'mainshock') return event.id
  if (event.sequenceRole === 'aftershock' || event.sequenceRole === 'foreshock') return event.parentId ?? null
  return null
}

function touchDistance(a: Touch, b: Touch): number {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
}

function touchesOnRange(event: TouchEvent): boolean {
  for (let i = 0; i < event.touches.length; i += 1) {
    const target = event.touches[i].target
    if (target instanceof HTMLInputElement && target.type === 'range') return true
  }
  return false
}
