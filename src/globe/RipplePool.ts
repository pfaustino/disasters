import * as THREE from 'three'
import type { QuakeEvent } from '../data/types.ts'
import { isSequenceDependent } from '../utils/earthquakeClustering.ts'
import {
  GLOBE_RADIUS,
  depthToColor,
  depthToOpacity,
  faceOutward,
  latLonToVector3,
  magToLifetime,
  magToRadius,
  sequenceJitter,
} from './geo.ts'

type RippleKind = 'blip' | 'deaths' | 'tsunami'

type Slot = {
  mesh: THREE.Mesh
  material: THREE.MeshBasicMaterial
  active: boolean
  dependent: boolean
  expand: boolean
  age: number
  lifetime: number
  maxScale: number
  startOpacity: number
  lat: number
  lon: number
}

const POOL_BLIPS = 96
const POOL_RINGS = 48
const SURFACE_LIFT = 1.006

export class RipplePool {
  readonly group = new THREE.Group()
  enabled = true
  hideDependents = false
  /** While playback is paused, markers hold their current pose and stay visible. */
  paused = false
  private readonly blips: Slot[]
  private readonly rings: Slot[]
  private readonly tmpPos = new THREE.Vector3()
  private readonly tmpColor = new THREE.Color()
  private blipCursor = 0
  private ringCursor = 0

  constructor() {
    this.blips = this.makePool(POOL_BLIPS, new THREE.CircleGeometry(1, 32), 0)
    this.rings = this.makePool(
      POOL_RINGS,
      new THREE.RingGeometry(0.72, 1, 48),
      0.02,
    )
  }

  spawn(event: QuakeEvent): void {
    if (!this.enabled) return
    const dependent = isSequenceDependent(event)
    if (dependent && this.hideDependents) return
    const mag = event.mag ?? 4
    const radius = magToRadius(mag) * (dependent ? 0.65 : 1)
    this.spawnSlot(this.blips, 'blip', event, radius, magToLifetime(mag), dependent)
    if (dependent) return
    if (event.deaths != null && event.deaths > 0) {
      this.spawnSlot(
        this.rings,
        'deaths',
        event,
        magToRadius(mag) * 1.45,
        magToLifetime(mag) * 1.7,
        false,
      )
    }
    if (event.tsunami) {
      this.spawnSlot(
        this.rings,
        'tsunami',
        event,
        magToRadius(mag) * 1.2,
        magToLifetime(mag) * 1.35,
        false,
      )
    }
  }

  clearDependents(): void {
    this.dropDependents(this.blips)
    this.dropDependents(this.rings)
  }

  update(dtSec: number): void {
    this.advance(this.blips, dtSec)
    this.advance(this.rings, dtSec)
  }

  clear(): void {
    for (const slot of this.blips) this.deactivate(slot)
    for (const slot of this.rings) this.deactivate(slot)
  }

  reproject(): void {
    this.reprojectPool(this.blips)
    this.reprojectPool(this.rings)
  }

  private makePool(count: number, geometry: THREE.BufferGeometry, renderOrder: number): Slot[] {
    const slots: Slot[] = []
    for (let i = 0; i < count; i += 1) {
      const material = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      })
      const mesh = new THREE.Mesh(geometry, material)
      mesh.visible = false
      mesh.renderOrder = renderOrder
      mesh.frustumCulled = false
      this.group.add(mesh)
      slots.push({
        mesh,
        material,
        active: false,
        dependent: false,
        expand: true,
        age: 0,
        lifetime: 1,
        maxScale: 0.05,
        startOpacity: 0.8,
        lat: 0,
        lon: 0,
      })
    }
    return slots
  }

  private spawnSlot(
    pool: Slot[],
    kind: RippleKind,
    event: QuakeEvent,
    maxScale: number,
    lifetime: number,
    dependent: boolean,
  ): void {
    const slot = this.nextSlot(pool, kind)
    const jitter = dependent ? sequenceJitter(event.id) : null
    const lat = event.lat + (jitter?.lat ?? 0)
    const lon = event.lon + (jitter?.lon ?? 0)
    latLonToVector3(lat, lon, GLOBE_RADIUS * SURFACE_LIFT, this.tmpPos)
    slot.lat = lat
    slot.lon = lon
    slot.mesh.position.copy(this.tmpPos)
    faceOutward(slot.mesh, this.tmpPos)
    slot.mesh.userData.quakeId = event.id
    slot.expand = !dependent
    slot.dependent = dependent
    slot.mesh.scale.setScalar(dependent ? Math.max(0.004, maxScale) : 0.004)
    slot.mesh.visible = true
    slot.active = true
    slot.age = 0
    slot.lifetime = lifetime
    slot.maxScale = maxScale

    if (kind === 'deaths') {
      slot.material.color.setHex(0xff3b3b)
      slot.startOpacity = 0.85
    } else if (kind === 'tsunami') {
      slot.material.color.setHex(0x5ec8ff)
      slot.startOpacity = 0.7
    } else {
      depthToColor(event.depthKm, this.tmpColor)
      slot.material.color.copy(this.tmpColor)
      slot.startOpacity = dependent ? 0.55 : depthToOpacity(event.depthKm)
    }
    slot.material.opacity = slot.startOpacity
    if (!this.paused) return
    const held = 0.42
    slot.age = lifetime * held
    slot.material.opacity = slot.startOpacity * (1 - held)
    if (!slot.expand) return
    const eased = 1 - (1 - held) * (1 - held)
    slot.mesh.scale.setScalar(0.004 + maxScale * eased)
  }

  private nextSlot(pool: Slot[], kind: RippleKind): Slot {
    const cursor = kind === 'blip' ? this.blipCursor : this.ringCursor
    const slot = pool[cursor % pool.length]
    if (kind === 'blip') this.blipCursor = (cursor + 1) % pool.length
    else this.ringCursor = (cursor + 1) % pool.length
    return slot
  }

  private advance(pool: Slot[], dtSec: number): void {
    for (let i = 0; i < pool.length; i += 1) {
      const slot = pool[i]
      if (!slot.active || this.paused) continue
      slot.age += dtSec
      const t = slot.age / slot.lifetime
      if (t >= 1) {
        this.deactivate(slot)
        continue
      }
      const fade = slot.startOpacity * (1 - t)
      slot.material.opacity = fade
      if (!slot.expand) continue
      const eased = 1 - (1 - t) * (1 - t)
      slot.mesh.scale.setScalar(0.004 + slot.maxScale * eased)
    }
  }

  private dropDependents(pool: Slot[]): void {
    for (let i = 0; i < pool.length; i += 1) {
      if (pool[i].active && pool[i].dependent) this.deactivate(pool[i])
    }
  }

  private reprojectPool(pool: Slot[]): void {
    for (let i = 0; i < pool.length; i += 1) {
      const slot = pool[i]
      if (!slot.active) continue
      latLonToVector3(slot.lat, slot.lon, GLOBE_RADIUS * SURFACE_LIFT, this.tmpPos)
      slot.mesh.position.copy(this.tmpPos)
      faceOutward(slot.mesh, this.tmpPos)
    }
  }

  private deactivate(slot: Slot): void {
    slot.active = false
    slot.dependent = false
    slot.expand = true
    slot.mesh.visible = false
    slot.mesh.userData.quakeId = ''
    slot.material.opacity = 0
  }
}
