import * as THREE from 'three'
import type { QuakeEvent } from '../data/types.ts'
import { isSequenceDependent } from '../utils/earthquakeClustering.ts'
import { GLOBE_RADIUS, depthToColor, faceOutward, latLonToVector3, magToRadius, sequenceJitter } from './geo.ts'

const SURFACE_LIFT = 1.008
const MAX_MARKS = 8_000

/** Every earthquake in the week, held in place instead of played through. */
export class WeekMarks {
  readonly group = new THREE.Group()
  private mesh: THREE.InstancedMesh | null = null
  private readonly dummy = new THREE.Object3D()
  private readonly color = new THREE.Color()
  private readonly pos = new THREE.Vector3()

  set(events: QuakeEvent[] | null, hideDependents: boolean): void {
    this.disposeMesh()
    if (events == null || events.length === 0) return
    const visible: QuakeEvent[] = []
    const start = Math.max(0, events.length - MAX_MARKS)
    for (let i = start; i < events.length; i += 1) {
      const event = events[i]
      if (hideDependents && isSequenceDependent(event)) continue
      visible.push(event)
    }
    if (visible.length === 0) return

    const geometry = new THREE.CircleGeometry(1, 24)
    const material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
    const mesh = new THREE.InstancedMesh(geometry, material, visible.length)
    mesh.frustumCulled = false
    mesh.renderOrder = 1
    for (let i = 0; i < visible.length; i += 1) {
      const event = visible[i]
      const dependent = isSequenceDependent(event)
      const jitter = dependent ? sequenceJitter(event.id) : null
      latLonToVector3(
        event.lat + (jitter?.lat ?? 0),
        event.lon + (jitter?.lon ?? 0),
        GLOBE_RADIUS * SURFACE_LIFT,
        this.pos,
      )
      this.dummy.position.copy(this.pos)
      faceOutward(this.dummy, this.pos)
      const radius = magToRadius(event.mag ?? 4) * (dependent ? 0.65 : 1)
      this.dummy.scale.setScalar(radius)
      this.dummy.updateMatrix()
      mesh.setMatrixAt(i, this.dummy.matrix)
      depthToColor(event.depthKm, this.color)
      if (dependent) this.color.multiplyScalar(0.72)
      mesh.setColorAt(i, this.color)
    }
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    mesh.computeBoundingSphere()
    this.group.add(mesh)
    this.mesh = mesh
  }

  setVisible(visible: boolean): void {
    this.group.visible = visible
  }

  clear(): void {
    this.disposeMesh()
  }

  private disposeMesh(): void {
    if (!this.mesh) return
    this.group.remove(this.mesh)
    this.mesh.geometry.dispose()
    const material = this.mesh.material
    if (!Array.isArray(material)) material.dispose()
    this.mesh = null
  }
}
