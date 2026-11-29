import type { QuakeEvent, SequenceRole } from '../data/types.ts'

/** Project earthquake record. Sequence fields are written onto each event. */
export type EarthquakeEvent = QuakeEvent

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const LIVE_BEFORE_MS = 24 * HOUR_MS
const LIVE_AFTER_MS = 72 * HOUR_MS
const HISTORY_CAP_MS = 30 * DAY_MS
const EARTH_RADIUS_KM = 6371
const MIN_WINDOW_KM = 15

const scratchChildren: number[] = []

export function isSequenceDependent(event: Pick<QuakeEvent, 'sequenceRole'>): boolean {
  return event.sequenceRole === 'aftershock' || event.sequenceRole === 'foreshock'
}

export function clearSequenceFields(event: QuakeEvent): void {
  delete event.sequenceRole
  delete event.parentId
  delete event.childIds
  delete event.maxAftershockMag
}

/**
 * Group events into seismic sequences with a simplified Gardner-Knopoff window.
 * Largest ungrouped event is the mainshock. Smaller events inside its space-time
 * window become foreshocks or aftershocks. Events with no links stay isolated.
 * Live catalogs use 24h before and 72h after. Historical catalogs grow those
 * windows with magnitude, reaching 30 days at M9.
 */
export function clusterEarthquakes(events: EarthquakeEvent[]): EarthquakeEvent[] {
  const count = events.length
  for (let i = 0; i < count; i += 1) clearSequenceFields(events[i])

  const order = new Array<number>(count)
  for (let i = 0; i < count; i += 1) order[i] = i
  order.sort((a, b) => compareMainshock(events[a], events[b]))

  const grouped = new Uint8Array(count)
  for (let n = 0; n < count; n += 1) {
    const index = order[n]
    if (grouped[index] === 1) continue
    const mainshock = events[index]
    grouped[index] = 1
    if (mainshock.mag == null) {
      mainshock.sequenceRole = 'isolated'
      continue
    }
    claimChildren(events, grouped, index)
  }
  return events
}

function compareMainshock(a: QuakeEvent, b: QuakeEvent): number {
  const magA = a.mag ?? Number.NEGATIVE_INFINITY
  const magB = b.mag ?? Number.NEGATIVE_INFINITY
  if (magB !== magA) return magB - magA
  if (a.time !== b.time) return a.time - b.time
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

function claimChildren(events: QuakeEvent[], grouped: Uint8Array, mainIndex: number): void {
  const mainshock = events[mainIndex]
  const mag = mainshock.mag ?? 0
  const reachKm = windowKm(mag)
  const { before, after } = timeWindow(mainshock)
  const latPad = reachKm / 111
  const lonScale = Math.max(0.2, Math.cos((mainshock.lat * Math.PI) / 180))
  const lonPad = reachKm / (111 * lonScale)

  scratchChildren.length = 0
  const count = events.length
  for (let i = 0; i < count; i += 1) {
    if (i === mainIndex || grouped[i] === 1) continue
    const child = events[i]
    const childMag = child.mag ?? Number.NEGATIVE_INFINITY
    if (!(childMag < mag)) continue
    const dt = child.time - mainshock.time
    if (dt > after || dt < -before) continue
    if (Math.abs(child.lat - mainshock.lat) > latPad) continue
    if (lonDelta(child.lon, mainshock.lon) > lonPad) continue
    if (haversineKm(mainshock.lat, mainshock.lon, child.lat, child.lon) > reachKm) continue
    scratchChildren.push(i)
  }

  if (scratchChildren.length === 0) {
    mainshock.sequenceRole = 'isolated'
    return
  }

  scratchChildren.sort((a, b) => events[a].time - events[b].time)
  const childIds: string[] = []
  let maxAfter = Number.NEGATIVE_INFINITY
  let aftershockCount = 0
  for (let n = 0; n < scratchChildren.length; n += 1) {
    const child = events[scratchChildren[n]]
    const role: SequenceRole = child.time < mainshock.time ? 'foreshock' : 'aftershock'
    child.sequenceRole = role
    child.parentId = mainshock.id
    grouped[scratchChildren[n]] = 1
    childIds.push(child.id)
    if (role === 'aftershock' && child.mag != null) {
      aftershockCount += 1
      if (child.mag > maxAfter) maxAfter = child.mag
    }
  }
  mainshock.sequenceRole = 'mainshock'
  mainshock.childIds = childIds
  if (aftershockCount > 0 && Number.isFinite(maxAfter)) mainshock.maxAftershockMag = maxAfter
}

function windowKm(mag: number): number {
  return Math.max(MIN_WINDOW_KM, 10 ** (0.4 * mag - 0.4))
}

function timeWindow(event: QuakeEvent): { before: number; after: number } {
  if (event.source !== 'noaa') return { before: LIVE_BEFORE_MS, after: LIVE_AFTER_MS }
  const mag = event.mag ?? 0
  const t = Math.min(1, Math.max(0, (mag - 5) / 4))
  return {
    before: LIVE_BEFORE_MS + (HISTORY_CAP_MS - LIVE_BEFORE_MS) * t,
    after: LIVE_AFTER_MS + (HISTORY_CAP_MS - LIVE_AFTER_MS) * t,
  }
}

function lonDelta(a: number, b: number): number {
  let delta = Math.abs(a - b)
  if (delta > 180) delta = 360 - delta
  return delta
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const phi1 = (lat1 * Math.PI) / 180
  const phi2 = (lat2 * Math.PI) / 180
  const dPhi = ((lat2 - lat1) * Math.PI) / 180
  const dLon = ((lon2 - lon1) * Math.PI) / 180
  const a =
    Math.sin(dPhi / 2) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)))
}
