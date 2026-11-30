import type { SurfaceView } from '../globe/geo.ts'

export type SharedView = {
  mode: 'live' | 'week' | 'history'
  surface: SurfaceView
  minMag: number
  speed: number
  layers: LayerFlags
  labels: LayerFlags
  hideAftershocks: boolean
  theme: 'hud' | 'neobrutal'
  follow: boolean
  muted: boolean
  volume: number
  timeZone: string
}

const LAYER_IDS = ['earthquakes', 'tornadoes', 'hurricanes', 'fires'] as const
const ZONE_IDS = [
  'UTC',
  'America/Los_Angeles',
  'America/Denver',
  'America/Chicago',
  'America/New_York',
  'America/Anchorage',
  'Pacific/Honolulu',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Tokyo',
  'local',
] as const

type LayerId = (typeof LAYER_IDS)[number]
type LayerFlags = Record<LayerId, boolean>

const MAG_MIN = 2.5
const MAG_MAX = 9
const SPEED_MIN = 0.25
const SPEED_MAX = 60
const THEME_KEY = 'world-disasters-theme'
const FOLLOW_KEY = 'world-disasters-follow'
const TIME_ZONE_KEY = 'world-disasters-timezone'
const VIEW_KEYS = [
  'mode',
  'view',
  'mag',
  'speed',
  'layers',
  'labels',
  'aftershocks',
  'theme',
  'follow',
  'sound',
  'volume',
  'tz',
] as const

function allOn(): LayerFlags {
  return { earthquakes: true, tornadoes: true, hurricanes: true, fires: true }
}

function allOff(): LayerFlags {
  return { earthquakes: false, tornadoes: false, hurricanes: false, fires: false }
}

function isLayerId(value: string): value is LayerId {
  return (LAYER_IDS as readonly string[]).includes(value)
}

function isZoneId(value: string): boolean {
  return (ZONE_IDS as readonly string[]).includes(value)
}

function parseFlags(raw: string | null): LayerFlags {
  if (raw == null) return allOn()
  if (raw === '' || raw === 'none') return allOff()
  const flags = allOff()
  const tokens = raw.split(',')
  for (let i = 0; i < tokens.length; i += 1) {
    const id = tokens[i].trim()
    if (isLayerId(id)) flags[id] = true
  }
  return flags
}

function parseMag(raw: string | null): number {
  if (raw == null || raw === '') return MAG_MIN
  const value = Number(raw)
  if (!Number.isFinite(value)) return MAG_MIN
  const clamped = Math.min(MAG_MAX, Math.max(MAG_MIN, value))
  return Math.round(clamped * 10) / 10
}

function parseSpeed(raw: string | null): number {
  if (raw == null || raw === '') return 1
  const value = Number(raw)
  if (!Number.isFinite(value)) return 1
  const clamped = Math.min(SPEED_MAX, Math.max(SPEED_MIN, value))
  if (clamped >= 10) return Math.round(clamped)
  return Math.round(clamped * 100) / 100
}

function parseVolume(raw: string | null): number {
  if (raw == null || raw === '') return 0.8
  const value = Number(raw)
  if (!Number.isFinite(value)) return 0.8
  return Math.min(100, Math.max(0, Math.round(value))) / 100
}

function storedTheme(): SharedView['theme'] {
  try {
    return localStorage.getItem(THEME_KEY) === 'neobrutal' ? 'neobrutal' : 'hud'
  } catch {
    return 'hud'
  }
}

function storedFollow(): boolean {
  try {
    return localStorage.getItem(FOLLOW_KEY) === '1'
  } catch {
    return false
  }
}

function storedTimeZone(): string {
  try {
    const stored = localStorage.getItem(TIME_ZONE_KEY)
    if (stored && isZoneId(stored)) return stored
  } catch {
    /* private mode */
  }
  return 'UTC'
}

function encodeFlags(flags: LayerFlags): string {
  const on: LayerId[] = []
  for (let i = 0; i < LAYER_IDS.length; i += 1) {
    if (flags[LAYER_IDS[i]]) on.push(LAYER_IDS[i])
  }
  if (on.length === 0) return 'none'
  return on.join(',')
}

function formatSpeedParam(speed: number): string {
  if (speed >= 10) return String(Math.round(speed))
  return String(Math.round(speed * 100) / 100)
}

export function readSharedView(search: string = location.search): SharedView {
  const params = new URLSearchParams(search)
  const modeParam = params.get('mode')
  const themeParam = params.get('theme')
  const zoneParam = params.get('tz')
  return {
    mode: modeParam === 'live' || modeParam === 'week' ? modeParam : 'history',
    surface: params.get('view') === 'map' ? 'map' : 'globe',
    minMag: parseMag(params.get('mag')),
    speed: parseSpeed(params.get('speed')),
    layers: parseFlags(params.get('layers')),
    labels: parseFlags(params.get('labels')),
    hideAftershocks: params.get('aftershocks') === 'hide',
    theme: themeParam === 'neobrutal' || themeParam === 'hud' ? themeParam : storedTheme(),
    follow: params.has('follow') ? params.get('follow') === '1' : storedFollow(),
    muted: params.get('sound') === 'off',
    volume: parseVolume(params.get('volume')),
    timeZone: zoneParam && isZoneId(zoneParam) ? zoneParam : storedTimeZone(),
  }
}

/** Absolute URL for this view. Every setting is written, including defaults. */
export function shareUrl(view: SharedView): string {
  const url = new URL(location.href)
  for (let i = 0; i < VIEW_KEYS.length; i += 1) url.searchParams.delete(VIEW_KEYS[i])
  url.searchParams.set('mode', view.mode)
  url.searchParams.set('view', view.surface)
  url.searchParams.set('mag', view.minMag.toFixed(1))
  url.searchParams.set('speed', formatSpeedParam(view.speed))
  url.searchParams.set('layers', encodeFlags(view.layers))
  url.searchParams.set('labels', encodeFlags(view.labels))
  url.searchParams.set('aftershocks', view.hideAftershocks ? 'hide' : 'show')
  url.searchParams.set('theme', view.theme)
  url.searchParams.set('follow', view.follow ? '1' : '0')
  url.searchParams.set('sound', view.muted ? 'off' : 'on')
  url.searchParams.set('volume', String(Math.round(view.volume * 100)))
  url.searchParams.set('tz', view.timeZone)
  return url.toString()
}

/** Keep the address bar on the shareable URL for the current settings. */
export function applyViewToLocation(view: SharedView): string {
  const href = shareUrl(view)
  const next = new URL(href)
  const target = `${next.pathname}${next.search}${next.hash}`
  const current = `${location.pathname}${location.search}${location.hash}`
  if (target !== current) history.replaceState(null, '', target)
  return href
}
