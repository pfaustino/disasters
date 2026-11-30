import * as THREE from 'three'

export const GLOBE_RADIUS = 1
// Default view: 200 statute miles due west of Punta Eugenia (Baja California's
// western tip, ~27.846°N, 115.085°W). At this latitude, 1° lon ≈ 61.17 mi,
// so 200 mi ≈ 3.27° → 27.85°N, 118.36°W.
export const PACIFIC_LAT = 27.85
export const PACIFIC_LON = -118.36
export const CAMERA_DISTANCE = 4.6
// Slightly closer than the Baja default so a searched city fills more of the view.
export const PLACE_CAMERA_DISTANCE = 3.4

const DEG = Math.PI / 180

export function lerpLongitude(a: number, b: number, t: number): number {
  let delta = b - a
  if (delta > 180) delta -= 360
  if (delta < -180) delta += 360
  let lon = a + delta * t
  if (lon > 180) lon -= 360
  if (lon < -180) lon += 360
  return lon
}

export type SurfaceView = 'globe' | 'map'

/** Equirectangular plane, 2:1, wide enough to read next to the globe. */
export const MAP_WIDTH = 4
export const MAP_HEIGHT = 2
/**
 * Central meridian of the flat map. 155°E puts the Pacific in the middle, so
 * the Ring of Fire is one loop, and leaves the cut in the mid-Atlantic.
 */
export const MAP_CENTER_LON = 155

/** Horizontal shift that makes the earth texture match {@link MAP_CENTER_LON}. */
export function mapTextureOffsetX(): number {
  const turns = (MAP_CENTER_LON + 180) / 360 - 0.5
  return turns - Math.floor(turns)
}

function mapLongitude(lon: number): number {
  const shifted = lon - MAP_CENTER_LON
  return ((shifted + 180) % 360 + 360) % 360 - 180
}

let surfaceView: SurfaceView = 'globe'

export function surfaceViewMode(): SurfaceView {
  return surfaceView
}

export function setSurfaceView(next: SurfaceView): void {
  surfaceView = next
}

const WORLD_Y = new THREE.Vector3(0, 1, 0)
const WORLD_Z = new THREE.Vector3(0, 0, 1)
const tmpUp = new THREE.Vector3()

export function latLonToVector3(
  lat: number,
  lon: number,
  radius: number,
  target = new THREE.Vector3(),
): THREE.Vector3 {
  if (surfaceView === 'map') {
    const lift = Math.max(0.012, (radius - GLOBE_RADIUS) * 3)
    return target.set((mapLongitude(lon) / 180) * (MAP_WIDTH / 2), (lat / 90) * (MAP_HEIGHT / 2), lift)
  }
  const phi = (90 - lat) * DEG
  const theta = (lon + 180) * DEG
  const sinPhi = Math.sin(phi)
  return target.set(
    -radius * sinPhi * Math.cos(theta),
    radius * Math.cos(phi),
    radius * sinPhi * Math.sin(theta),
  )
}

/** Discs face away from the globe, or toward the camera on the map. */
export function faceOutward(object: THREE.Object3D, at: THREE.Vector3): void {
  if (surfaceView === 'map') {
    object.lookAt(at.x, at.y, at.z + 1)
    return
  }
  object.lookAt(0, 0, 0)
}

/** Stand a marker on the local surface normal. */
export function alignUp(object: THREE.Object3D, at: THREE.Vector3): void {
  if (surfaceView === 'map') {
    object.quaternion.setFromUnitVectors(WORLD_Y, WORLD_Z)
    return
  }
  tmpUp.copy(at).normalize()
  object.quaternion.setFromUnitVectors(WORLD_Y, tmpUp)
}

export function magToRadius(mag: number): number {
  const m = Math.max(0, mag)
  const radius = 0.014 * 10 ** (m / 8)
  return Math.min(0.22, Math.max(0.016, radius))
}

export function magToLifetime(mag: number): number {
  return 0.35 + Math.max(0, mag) * 0.28
}

export function depthToColor(depthKm: number | null, target: THREE.Color): THREE.Color {
  const d = depthKm ?? 10
  if (d <= 70) {
    const t = d / 70
    return target.setRGB(1, 0.38 + 0.42 * t, 0.12 + 0.18 * t)
  }
  const t = Math.min(1, (d - 70) / 430)
  return target.setRGB(1 - 0.72 * t, 0.8 - 0.38 * t, 0.3 + 0.68 * t)
}

export function depthToOpacity(depthKm: number | null): number {
  const d = depthKm ?? 10
  return 0.92 - 0.5 * Math.min(1, d / 300)
}

/** Stable ±0.015° offset so stacked aftershocks do not share one rounded coordinate. */
export function sequenceJitter(id: string): { lat: number; lon: number } {
  let hash = 2166136261
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  const bits = hash >>> 0
  const angle = ((bits & 0xffff) / 0xffff) * Math.PI * 2
  const radius = (((bits >>> 16) & 0xffff) / 0xffff) * 0.015
  return { lat: Math.cos(angle) * radius, lon: Math.sin(angle) * radius }
}
