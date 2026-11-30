import type { SurfaceView } from '../globe/geo.ts'

export type SharedView = {
  mode: 'live' | 'week' | 'history'
  surface: SurfaceView
  minMag: number
  layers: LayerFlags
  labels: LayerFlags
  hideAftershocks: boolean
}

const LAYER_IDS = ['earthquakes', 'tornadoes', 'hurricanes', 'fires'] as const

type LayerId = (typeof LAYER_IDS)[number]
type LayerFlags = Record<LayerId, boolean>

const MAG_MIN = 2.5
const MAG_MAX = 9
const VIEW_KEYS = ['mode', 'view', 'mag', 'layers', 'labels', 'aftershocks'] as const

function allOn(): LayerFlags {
  return { earthquakes: true, tornadoes: true, hurricanes: true, fires: true }
}

function allOff(): LayerFlags {
  return { earthquakes: false, tornadoes: false, hurricanes: false, fires: false }
}

function isLayerId(value: string): value is LayerId {
  return (LAYER_IDS as readonly string[]).includes(value)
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

function encodeFlags(flags: LayerFlags): string | null {
  const on: LayerId[] = []
  for (let i = 0; i < LAYER_IDS.length; i += 1) {
    if (flags[LAYER_IDS[i]]) on.push(LAYER_IDS[i])
  }
  if (on.length === LAYER_IDS.length) return null
  if (on.length === 0) return 'none'
  return on.join(',')
}

export function readSharedView(search: string = location.search): SharedView {
  const params = new URLSearchParams(search)
  const modeParam = params.get('mode')
  return {
    mode: modeParam === 'live' || modeParam === 'week' ? modeParam : 'history',
    surface: params.get('view') === 'map' ? 'map' : 'globe',
    minMag: parseMag(params.get('mag')),
    layers: parseFlags(params.get('layers')),
    labels: parseFlags(params.get('labels')),
    hideAftershocks: params.get('aftershocks') === 'hide',
  }
}

/** Absolute URL for this view. Only non-default filters are written. */
export function shareUrl(view: SharedView): string {
  const url = new URL(location.href)
  for (let i = 0; i < VIEW_KEYS.length; i += 1) url.searchParams.delete(VIEW_KEYS[i])
  if (view.mode !== 'history') url.searchParams.set('mode', view.mode)
  if (view.surface === 'map') url.searchParams.set('view', 'map')
  if (Math.abs(view.minMag - MAG_MIN) > 0.001) url.searchParams.set('mag', view.minMag.toFixed(1))
  const layers = encodeFlags(view.layers)
  if (layers != null) url.searchParams.set('layers', layers)
  const labels = encodeFlags(view.labels)
  if (labels != null) url.searchParams.set('labels', labels)
  if (view.hideAftershocks) url.searchParams.set('aftershocks', 'hide')
  return url.toString()
}

/** Keep the address bar on the shareable URL for the current filters. */
export function applyViewToLocation(view: SharedView): string {
  const href = shareUrl(view)
  const next = new URL(href)
  const target = `${next.pathname}${next.search}${next.hash}`
  const current = `${location.pathname}${location.search}${location.hash}`
  if (target !== current) history.replaceState(null, '', target)
  return href
}
