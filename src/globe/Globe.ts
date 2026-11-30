import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { QuakeEvent, WeatherEvent } from '../data/types.ts'
import { isSequenceDependent } from '../utils/earthquakeClustering.ts'
import {
  CAMERA_DISTANCE,
  GLOBE_RADIUS,
  MAP_HEIGHT,
  MAP_WIDTH,
  mapTextureOffsetX,
  PACIFIC_LAT,
  PACIFIC_LON,
  PLACE_CAMERA_DISTANCE,
  latLonToVector3,
  setSurfaceView,
  type SurfaceView,
} from './geo.ts'
import { FirePool } from './FirePool.ts'
import { HurricanePool } from './HurricanePool.ts'
import { MagLabelPool } from './MagLabels.ts'
import { RipplePool } from './RipplePool.ts'
import { SequenceArcs } from './SequenceArcs.ts'
import { StormLabelPool } from './StormLabels.ts'
import { TornadoPool } from './TornadoPool.ts'
import { WeekMarks } from './WeekMarks.ts'

const WEEK_LABEL_CAP = 48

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
  readonly weekMarks: WeekMarks
  private readonly scene = new THREE.Scene()
  private readonly pacificPos = new THREE.Vector3()
  private readonly earth: THREE.Mesh
  private readonly atmosphere: THREE.Mesh
  private readonly mapPlane: THREE.Mesh
  private surface: SurfaceView = 'globe'
  private readonly container: HTMLElement
  private readonly quakeById = new Map<string, QuakeEvent>()
  private readonly raycaster = new THREE.Raycaster()
  private readonly pointer = new THREE.Vector2()
  private weekEvents: QuakeEvent[] | null = null
  private selectedId: string | null = null
  private arcMainId: string | null = null
  private hoverMainId: string | null = null

  private readonly lookFrom = new THREE.Vector3()
  private readonly lookTo = new THREE.Vector3()
  private readonly sphFrom = new THREE.Spherical()
  private readonly sphTo = new THREE.Spherical()
  private readonly sphNow = new THREE.Spherical()
  private looking = false
  private mapPan = false
  private lookElapsed = 0
  private lookDuration = 1
  private userHolding = false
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
    this.controls.addEventListener('start', this.onControlStart)
    this.controls.addEventListener('end', this.onControlEnd)

    this.earth = this.makeEarth()
    this.atmosphere = this.makeAtmosphere()
    this.mapPlane = this.makeMap()
    this.scene.add(this.earth)
    this.scene.add(this.atmosphere)
    this.scene.add(this.mapPlane)
    this.loadEarthTexture()

    this.ripples = new RipplePool()
    this.scene.add(this.ripples.group)
    this.weekMarks = new WeekMarks()
    this.scene.add(this.weekMarks.group)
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
    if (hide) {
      this.ripples.clearDependents()
      this.labels.clearDependents()
    }
    this.weekMarks.set(this.weekEvents, hide)
    this.refreshWeekLabels()
  }

  /** Plot the whole week at once. Pass null when leaving that view. */
  setWeekQuakes(events: QuakeEvent[] | null): void {
    this.weekEvents = events
    this.weekMarks.set(events, this.ripples.hideDependents)
    this.weekMarks.setVisible(this.ripples.enabled)
    this.labels.paused = events != null
    this.refreshWeekLabels()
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
    this.weekMarks.setVisible(show)
    if (!show) {
      this.ripples.clear()
      this.labels.clear()
      return
    }
    this.refreshWeekLabels()
  }

  setShowMagLabels(show: boolean): void {
    this.labels.enabled = show
    if (!show) this.labels.clear()
    else this.refreshWeekLabels()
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
    this.weekEvents = null
    this.weekMarks.clear()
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
    this.frameHome()
  }

  setSurface(next: SurfaceView): void {
    if (this.surface === next) return
    this.surface = next
    setSurfaceView(next)
    this.earth.visible = next === 'globe'
    this.atmosphere.visible = next === 'globe'
    this.mapPlane.visible = next === 'map'
    this.looking = false
    this.mapPan = false
    if (next === 'map') {
      this.controls.enableRotate = false
      this.controls.enablePan = true
      this.controls.minDistance = 0.55
      this.controls.maxDistance = 6
      this.controls.mouseButtons.LEFT = THREE.MOUSE.PAN
      this.controls.touches.ONE = THREE.TOUCH.PAN
    } else {
      this.controls.enableRotate = true
      this.controls.enablePan = false
      this.controls.minDistance = 1.35
      this.controls.maxDistance = 6.5
      this.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE
      this.controls.touches.ONE = THREE.TOUCH.ROTATE
    }
    this.frameHome()
    this.reprojectMarks()
  }

  lookAtLatLon(lat: number, lon: number): void {
    this.cancelLook()
    if (this.surface === 'map') {
      latLonToVector3(lat, lon, GLOBE_RADIUS, this.lookTo)
      const distance = Math.min(6, Math.max(0.7, this.camera.position.z))
      this.camera.position.set(this.lookTo.x, this.lookTo.y, distance)
      this.controls.target.set(this.lookTo.x, this.lookTo.y, 0)
      this.controls.update()
      return
    }
    latLonToVector3(lat, lon, PLACE_CAMERA_DISTANCE, this.camera.position)
    this.controls.target.set(0, 0, 0)
    this.controls.update()
  }

  lookAt(lat: number, lon: number): void {
    if (this.userHolding) return
    if (this.surface === 'map') {
      latLonToVector3(lat, lon, GLOBE_RADIUS, this.lookTo)
      this.lookFrom.set(this.controls.target.x, this.controls.target.y, 0)
      const dx = this.lookTo.x - this.lookFrom.x
      const dy = this.lookTo.y - this.lookFrom.y
      if (Math.hypot(dx, dy) < 0.08) return
      this.lookTo.set(this.lookTo.x, this.lookTo.y, 0)
      this.lookElapsed = 0
      this.lookDuration = 0.55
      this.mapPan = true
      this.looking = true
      return
    }
    this.mapPan = false
    this.lookFrom.copy(this.camera.position)
    const radius = this.lookFrom.length()
    if (radius < 0.01) return
    latLonToVector3(lat, lon, radius, this.lookTo)
    const cos = THREE.MathUtils.clamp(this.lookFrom.dot(this.lookTo) / (radius * radius), -1, 1)
    const deg = Math.acos(cos) * (180 / Math.PI)
    if (deg < 2) return
    this.lookElapsed = 0
    this.lookDuration = 0.45 + 1.6 * Math.min(1, deg / 160)
    this.looking = true
  }

  cancelLook(): void {
    this.looking = false
    this.mapPan = false
  }

  private refreshWeekLabels(): void {
    if (this.weekEvents == null) return
    this.labels.clear()
    if (!this.labels.enabled) return
    const hide = this.ripples.hideDependents
    const ranked: QuakeEvent[] = []
    for (let i = 0; i < this.weekEvents.length; i += 1) {
      const event = this.weekEvents[i]
      if (event.mag == null) continue
      if (hide && isSequenceDependent(event)) continue
      ranked.push(event)
    }
    ranked.sort((a, b) => (b.mag ?? 0) - (a.mag ?? 0))
    const limit = Math.min(WEEK_LABEL_CAP, ranked.length)
    for (let i = limit - 1; i >= 0; i -= 1) this.labels.spawn(ranked[i])
  }

  update(dtSec: number, quakesPaused = false): void {
    if (this.looking) this.advanceLook(dtSec)
    this.ripples.paused = quakesPaused
    this.labels.paused = quakesPaused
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
    this.controls.removeEventListener('start', this.onControlStart)
    this.controls.removeEventListener('end', this.onControlEnd)
    this.arcs.dispose()
    this.controls.dispose()
    this.renderer.dispose()
  }

  private advanceLook(dtSec: number): void {
    this.lookElapsed += dtSec
    const t = Math.min(1, this.lookElapsed / this.lookDuration)
    const eased = t * t * (3 - 2 * t)
    if (this.mapPan) {
      const x = this.lookFrom.x + (this.lookTo.x - this.lookFrom.x) * eased
      const y = this.lookFrom.y + (this.lookTo.y - this.lookFrom.y) * eased
      const z = this.camera.position.z
      this.camera.position.set(x, y, z)
      this.controls.target.set(x, y, 0)
      if (t >= 1) this.looking = false
      return
    }
    this.sphFrom.setFromVector3(this.lookFrom)
    this.sphTo.setFromVector3(this.lookTo)
    let dTheta = this.sphTo.theta - this.sphFrom.theta
    if (dTheta > Math.PI) dTheta -= Math.PI * 2
    if (dTheta < -Math.PI) dTheta += Math.PI * 2
    this.sphNow.radius = this.sphFrom.radius + (this.sphTo.radius - this.sphFrom.radius) * eased
    this.sphNow.phi = this.sphFrom.phi + (this.sphTo.phi - this.sphFrom.phi) * eased
    this.sphNow.theta = this.sphFrom.theta + dTheta * eased
    this.camera.position.setFromSpherical(this.sphNow)
    if (t >= 1) this.looking = false
  }

  private onControlStart = (): void => {
    this.looking = false
    this.userHolding = true
  }

  private onControlEnd = (): void => {
    this.userHolding = false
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
    return new THREE.Mesh(
      new THREE.SphereGeometry(GLOBE_RADIUS, 96, 64),
      new THREE.MeshBasicMaterial({ color: 0x1a3d5c }),
    )
  }

  private makeMap(): THREE.Mesh {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(MAP_WIDTH, MAP_HEIGHT),
      new THREE.MeshBasicMaterial({ color: 0x1a3d5c }),
    )
    mesh.visible = false
    return mesh
  }

  private loadEarthTexture(): void {
    const materials: THREE.MeshBasicMaterial[] = []
    if (this.earth.material instanceof THREE.MeshBasicMaterial) materials.push(this.earth.material)
    if (this.mapPlane.material instanceof THREE.MeshBasicMaterial) materials.push(this.mapPlane.material)
    const loader = new THREE.TextureLoader()
    const url = `${import.meta.env.BASE_URL}textures/earth.jpg`
    loader.load(url, (texture) => {
      texture.colorSpace = THREE.SRGBColorSpace
      texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy()
      const mapTexture = texture.clone()
      mapTexture.wrapS = THREE.RepeatWrapping
      mapTexture.offset.x = mapTextureOffsetX()
      mapTexture.needsUpdate = true
      for (let i = 0; i < materials.length; i += 1) {
        const material = materials[i]
        material.map = material === this.mapPlane.material ? mapTexture : texture
        material.color.setHex(0xffffff)
        material.needsUpdate = true
      }
    })
  }

  private frameHome(): void {
    this.cancelLook()
    if (this.surface === 'map') {
      latLonToVector3(PACIFIC_LAT, PACIFIC_LON, GLOBE_RADIUS, this.lookTo)
      this.camera.position.set(this.lookTo.x, this.lookTo.y, 2.4)
      this.controls.target.set(this.lookTo.x, this.lookTo.y, 0)
      this.controls.update()
      return
    }
    this.camera.position.copy(this.pacificPos)
    this.controls.target.set(0, 0, 0)
    this.controls.update()
  }

  private reprojectMarks(): void {
    this.ripples.reproject()
    this.stormLabels.reproject()
    this.tornadoes.reproject()
    this.hurricanes.reproject()
    this.fires.reproject()
    this.arcs.reproject()
    if (this.weekEvents) {
      this.weekMarks.set(this.weekEvents, this.ripples.hideDependents)
      this.refreshWeekLabels()
      return
    }
    this.labels.reproject()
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
    this.looking = false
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
    this.controls.enableRotate = this.surface === 'globe'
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
