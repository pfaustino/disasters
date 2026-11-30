import * as THREE from 'three'
import type { QuakeEvent } from '../data/types.ts'
import { GLOBE_RADIUS, MAP_WIDTH, latLonToVector3, surfaceViewMode } from './geo.ts'

const SURFACE = GLOBE_RADIUS * 1.012
const BULGE = GLOBE_RADIUS * 0.045
const MAX_ARCS = 240
const SAMPLES = 24

export class SequenceArcs {
  readonly group = new THREE.Group()
  private readonly material = new THREE.LineBasicMaterial({
    color: 0xe8a87c,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
  })
  private readonly lines: THREE.Line[] = []
  private readonly start = new THREE.Vector3()
  private readonly end = new THREE.Vector3()
  private readonly control = new THREE.Vector3()
  private mainshock: QuakeEvent | null = null
  private children: QuakeEvent[] = []

  set(mainshock: QuakeEvent, children: QuakeEvent[]): void {
    this.dropLines()
    this.mainshock = mainshock
    this.children = children
    const cap = Math.min(children.length, MAX_ARCS)
    latLonToVector3(mainshock.lat, mainshock.lon, SURFACE, this.start)
    for (let i = 0; i < cap; i += 1) {
      const child = children[i]
      latLonToVector3(child.lat, child.lon, SURFACE, this.end)
      if (this.start.distanceToSquared(this.end) < 1e-8) continue
      if (surfaceViewMode() === 'map' && Math.abs(this.start.x - this.end.x) > MAP_WIDTH * 0.5) continue
      if (surfaceViewMode() === 'map') {
        this.control.set((this.start.x + this.end.x) / 2, (this.start.y + this.end.y) / 2, 0.08)
      } else {
        this.control.copy(this.start).add(this.end).normalize().multiplyScalar(SURFACE + BULGE)
      }
      const curve = new THREE.QuadraticBezierCurve3(this.start.clone(), this.control.clone(), this.end.clone())
      const geometry = new THREE.BufferGeometry().setFromPoints(curve.getPoints(SAMPLES))
      const line = new THREE.Line(geometry, this.material)
      line.frustumCulled = false
      line.renderOrder = 3
      this.group.add(line)
      this.lines.push(line)
    }
  }

  reproject(): void {
    if (!this.mainshock) return
    this.set(this.mainshock, this.children)
  }

  clear(): void {
    this.dropLines()
    this.mainshock = null
    this.children = []
  }

  private dropLines(): void {
    for (let i = 0; i < this.lines.length; i += 1) {
      const line = this.lines[i]
      this.group.remove(line)
      line.geometry.dispose()
    }
    this.lines.length = 0
  }

  dispose(): void {
    this.clear()
    this.material.dispose()
  }
}
