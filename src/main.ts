import './style.css'
import { loadNoaaEvents } from './data/noaa.ts'
import { loadUsgsEvents } from './data/usgs.ts'
import {
  clampWeatherTimes,
  loadHistoryWeather,
  loadLiveWeather,
  weatherActiveAt,
  weatherInWindow,
} from './data/weather.ts'
import type { PlaceHit } from './data/geocode.ts'
import { matchPlaceEvents, samePlaceMatch, type PlaceMatch } from './data/placeMatch.ts'
import type { QuakeEvent, WeatherEvent } from './data/types.ts'
import { QuakeSounds } from './audio/QuakeSounds.ts'
import { Globe } from './globe/Globe.ts'
import { Playback } from './timeline/Playback.ts'
import { WeatherPlayback } from './timeline/WeatherPlayback.ts'
import { Hud, type Mode } from './ui/Hud.ts'
import { readSharedView } from './ui/viewLink.ts'
import { clearSequenceFields, clusterEarthquakes, isSequenceDependent } from './utils/earthquakeClustering.ts'

const LIVE_DURATION_MS = 60_000
const HISTORY_DURATION_MS = 120_000
// History catalog stays 1900+; playhead starts when Atlantic storms got given names (1953).
const HISTORY_PLAYHEAD_START_MS = Date.UTC(1953, 0, 1)

const globeRoot = document.querySelector<HTMLElement>('#globe')
const hudRoot = document.querySelector<HTMLElement>('#hud')
if (!globeRoot || !hudRoot) {
  throw new Error('Missing #globe or #hud')
}

const globe = new Globe(globeRoot)
const playback = new Playback()
const weatherPlay = new WeatherPlayback()
const sounds = new QuakeSounds()

const sharedView = readSharedView()

let mode: Mode = sharedView.mode
let minMag = sharedView.minMag
let showingWeek = false
let liveEvents: QuakeEvent[] = []
let historyEvents: QuakeEvent[] = []
let liveWeather: WeatherEvent[] = []
let historyWeather: WeatherEvent[] = []
let weatherNotice: string | null = null
let eventsShown = 0
let maxMag = Number.NEGATIVE_INFINITY
let deathsShown = 0
let showQuakes = sharedView.layers.earthquakes
let hideAftershocks = sharedView.hideAftershocks
let followEvents = sharedView.follow
let followUntil = 0
let showTornadoes = sharedView.layers.tornadoes
let showHurricanes = sharedView.layers.hurricanes
let showFires = sharedView.layers.fires
let placeHit: PlaceHit | null = null
let placeMatches: PlaceMatch[] = []
let placeCursor = -1
let placeWaitingForMatches = false
let quakeById = new Map<string, QuakeEvent>()

type StepItem = {
  time: number
  quake: QuakeEvent | null
  weather: WeatherEvent | null
}

let stepItems: StepItem[] = []
let stepCursor = -1
let stepCursorPlayhead = Number.NaN

const hud = new Hud(hudRoot, {
  onMode: (next) => {
    mode = next
    applyCatalog()
  },
  onMinMag: (next) => {
    minMag = next
    applyCatalog()
  },
  onSpeed: (speed) => {
    playback.speed = speed
  },
  onPlayToggle: () => {
    if (mode === 'week') return
    playback.playing = !playback.playing
    hud.setPlaying(playback.playing)
  },
  onStep: (direction) => {
    if (placeHit) stepPlaceEvent(direction)
    else stepEvent(direction)
  },
  onSeek: (fraction) => {
    playback.seekFraction(fraction)
    weatherPlay.seekTo(playback.playhead)
    globe.clearMarks()
    syncLiveStorms()
    hud.setClock(playback.playhead)
    stepCursorPlayhead = Number.NaN
    if (placeHit) {
      placeCursor = -1
      placeWaitingForMatches = false
    }
  },
  onResetView: () => globe.resetToPacific(),
  onSurface: (surface) => globe.setSurface(surface),
  onMute: (muted) => {
    void sounds.setMuted(muted).then(() => hud.setMuted(sounds.isMuted()))
  },
  onVolume: (volume) => {
    void sounds.setVolume(volume).then(() => hud.setMuted(sounds.isMuted()))
  },
  onShowEarthquakes: (show) => {
    showQuakes = show
    globe.setShowEarthquakes(show)
    rematchPlaceFilter()
  },
  onShowMagLabels: (show) => globe.setShowMagLabels(show),
  onHideAftershocks: (hide) => {
    hideAftershocks = hide
    globe.setHideAftershocks(hide)
    if (mode === 'week') countVisibleQuakes(playback.events)
  },
  onFollowEvents: (follow) => {
    followEvents = follow
    followUntil = 0
    if (!follow) globe.cancelLook()
  },
  onFocusQuake: (id) => focusQuake(id),
  onShowTornadoes: (show) => {
    showTornadoes = show
    globe.setShowTornadoes(show)
    rematchPlaceFilter()
  },
  onShowTornadoLabels: (show) => globe.setShowTornadoLabels(show),
  onShowHurricanes: (show) => {
    showHurricanes = show
    globe.setShowHurricanes(show)
    rematchPlaceFilter()
  },
  onShowHurricaneLabels: (show) => globe.setShowHurricaneLabels(show),
  onShowFires: (show) => {
    showFires = show
    globe.setShowFires(show)
    rematchPlaceFilter()
  },
  onShowFireLabels: (show) => globe.setShowFireLabels(show),
  onChoosePlace: (hit) => applyPlaceFilter(hit),
  onClearPlace: () => clearPlaceFilter(),
}, sharedView)

hud.setShowDeaths(false)
playback.speed = sharedView.speed
void sounds.setVolume(sharedView.volume).then(async () => {
  if (sharedView.muted) await sounds.setMuted(true)
  hud.setMuted(sounds.isMuted())
})
globe.setShowEarthquakes(showQuakes)
globe.setShowMagLabels(sharedView.labels.earthquakes)
globe.setHideAftershocks(hideAftershocks)
globe.setShowTornadoes(showTornadoes)
globe.setShowTornadoLabels(sharedView.labels.tornadoes)
globe.setShowHurricanes(showHurricanes)
globe.setShowHurricaneLabels(sharedView.labels.hurricanes)
globe.setShowFires(showFires)
globe.setShowFireLabels(sharedView.labels.fires)
if (sharedView.surface === 'map') globe.setSurface('map')

function unlockAudioOnGesture(): void {
  window.removeEventListener('pointerdown', unlockAudioOnGesture)
  window.removeEventListener('keydown', unlockAudioOnGesture)
  if (sharedView.muted) return
  void sounds.setMuted(false).then(() => hud.setMuted(sounds.isMuted()))
}
window.addEventListener('pointerdown', unlockAudioOnGesture)
window.addEventListener('keydown', unlockAudioOnGesture)

function resetStats(): void {
  eventsShown = 0
  maxMag = Number.NEGATIVE_INFINITY
  deathsShown = 0
  hud.setStats(0, Number.NaN, 0)
}

function countVisibleQuakes(events: QuakeEvent[]): void {
  let count = 0
  let max = Number.NEGATIVE_INFINITY
  let deaths = 0
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]
    if (hideAftershocks && isSequenceDependent(event)) continue
    count += 1
    if (event.mag != null) max = Math.max(max, event.mag)
    if (event.deaths != null) deaths += event.deaths
  }
  eventsShown = count
  maxMag = max
  deathsShown = deaths
  hud.setStats(count, max, deaths)
}

function showEntireWeek(events: QuakeEvent[]): void {
  playback.playing = false
  hud.setPlaying(false)
  hud.setTransportEnabled(false)
  if (playback.events.length > 0) playback.seekFraction(1)
  weatherPlay.seekTo(playback.playhead)
  globe.setWeekQuakes(events)
  countVisibleQuakes(events)
  if (events.length > 0) hud.showEvent(events[events.length - 1])
  hud.setClock(playback.events.length > 0 ? playback.playhead : Number.NaN)
  hud.setFraction(playback.fraction())
  syncLiveStorms()
}

function catalogLabel(): string {
  if (mode === 'week') return 'USGS past 7 days, entire week'
  return mode === 'live' ? 'USGS past 7 days' : 'NOAA significant 1900–present'
}

function setCatalogStatus(quakeCount: number): void {
  const weather = weatherPlay.events
  let tornadoes = 0
  let hurricanes = 0
  let fires = 0
  for (let i = 0; i < weather.length; i += 1) {
    if (weather[i].kind === 'tornado') tornadoes += 1
    else if (weather[i].kind === 'hurricane') hurricanes += 1
    else fires += 1
  }
  const parts = [`${catalogLabel()}: ${quakeCount.toLocaleString('en-US')} events at M ≥ ${minMag.toFixed(1)}`]
  parts.push(`${tornadoes.toLocaleString('en-US')} tornadoes`)
  parts.push(`${hurricanes.toLocaleString('en-US')} hurricanes/typhoons`)
  parts.push(`${fires.toLocaleString('en-US')} fires`)
  if (weatherNotice) parts.push(weatherNotice)
  hud.setStatus(parts.join(' · '))
}

function applyCatalog(): void {
  const week = mode === 'week'
  const source = mode === 'history' ? historyEvents : liveEvents
  for (let i = 0; i < source.length; i += 1) clearSequenceFields(source[i])
  const filtered = source.filter((event) => (event.mag ?? 0) >= minMag)
  clusterEarthquakes(filtered)
  quakeById = new Map(filtered.map((event) => [event.id, event]))
  hud.setQuakes(filtered)
  globe.setQuakes(filtered)
  playback.setEvents(
    filtered,
    mode === 'history' ? HISTORY_DURATION_MS : LIVE_DURATION_MS,
    mode === 'history',
  )
  if (mode === 'history' && playback.events.length > 0) {
    const span = playback.sourceEnd - playback.sourceStart
    const t = (HISTORY_PLAYHEAD_START_MS - playback.sourceStart) / span
    playback.seekFraction(Math.min(1, Math.max(0, t)))
  }
  const weatherSource = mode === 'history' ? historyWeather : liveWeather
  if (playback.events.length === 0) {
    weatherPlay.setEvents([])
  } else if (mode === 'history') {
    weatherPlay.setEvents(weatherInWindow(weatherSource, playback.sourceStart, playback.sourceEnd))
    weatherPlay.seekTo(playback.playhead)
  } else {
    weatherPlay.setEvents(clampWeatherTimes(weatherSource, playback.sourceStart, playback.sourceEnd))
  }
  globe.clearMarks()
  resetStats()
  hud.setShowDeaths(mode === 'history')
  hud.setClock(playback.events.length > 0 ? playback.playhead : Number.NaN)
  hud.setFraction(playback.fraction())
  hud.setDensity(
    playback.events.length === 0
      ? null
      : {
          start: playback.sourceStart,
          end: playback.sourceEnd,
          quakes: filtered,
          weather: weatherPlay.events,
        },
  )
  rebuildStepItems(filtered, weatherPlay.events)
  rematchPlaceFilter()
  setCatalogStatus(filtered.length)
  if (week) {
    showEntireWeek(filtered)
  } else {
    hud.setTransportEnabled(true)
    if (showingWeek) {
      playback.playing = true
      hud.setPlaying(true)
    }
  }
  showingWeek = week
}

function rebuildStepItems(quakes: QuakeEvent[], weather: WeatherEvent[]): void {
  const items: StepItem[] = []
  const quakeCap = Math.min(quakes.length, 50_000)
  for (let i = 0; i < quakeCap; i += 1) {
    items.push({ time: quakes[i].time, quake: quakes[i], weather: null })
  }
  const weatherCap = Math.min(weather.length, 50_000)
  for (let i = 0; i < weatherCap; i += 1) {
    items.push({ time: weather[i].time, quake: null, weather: weather[i] })
  }
  items.sort((a, b) => a.time - b.time)
  stepItems = items
  stepCursor = -1
  stepCursorPlayhead = Number.NaN
}

function lastStepIndexAtOrBefore(time: number): number {
  let lo = 0
  let hi = stepItems.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (stepItems[mid].time <= time) {
      found = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return found
}

function layerFlags(): { earthquakes: boolean; tornadoes: boolean; hurricanes: boolean; fires: boolean } {
  return {
    earthquakes: showQuakes,
    tornadoes: showTornadoes,
    hurricanes: showHurricanes,
    fires: showFires,
  }
}

function applyPlaceFilter(hit: PlaceHit): void {
  placeHit = hit
  placeMatches = matchPlaceEvents(hit, playback.events, weatherPlay.events, layerFlags())
  placeCursor = -1
  placeWaitingForMatches = placeMatches.length === 0
  hud.setPlaceFilter(hit.name, placeMatches.length)
  if (placeMatches.length === 0) {
    globe.lookAtLatLon(hit.lat, hit.lon)
    return
  }
  showPlaceMatch(0)
}

function rematchPlaceFilter(): void {
  if (!placeHit) return
  const prev = placeCursor >= 0 ? placeMatches[placeCursor] : null
  placeMatches = matchPlaceEvents(placeHit, playback.events, weatherPlay.events, layerFlags())
  hud.setPlaceFilter(placeHit.name, placeMatches.length)
  if (placeMatches.length === 0) {
    placeCursor = -1
    return
  }
  if (prev) {
    const idx = placeMatches.findIndex((match) => samePlaceMatch(match, prev))
    if (idx >= 0) {
      showPlaceMatch(idx)
      return
    }
  }
  if (placeWaitingForMatches) {
    placeWaitingForMatches = false
    showPlaceMatch(0)
  }
}

function clearPlaceFilter(): void {
  if (!placeHit) return
  placeHit = null
  placeMatches = []
  placeCursor = -1
  placeWaitingForMatches = false
  hud.setPlaceFilter(null, 0)
}

function firstPlaceIndexAfter(time: number): number {
  let lo = 0
  let hi = placeMatches.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (placeMatches[mid].time <= time) lo = mid + 1
    else hi = mid
  }
  return lo < placeMatches.length ? lo : -1
}

function lastPlaceIndexBefore(time: number): number {
  let lo = 0
  let hi = placeMatches.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (placeMatches[mid].time < time) {
      found = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return found
}

function stepPlaceEvent(direction: -1 | 1): void {
  if (placeMatches.length === 0) return
  const next =
    direction > 0 ? firstPlaceIndexAfter(playback.playhead) : lastPlaceIndexBefore(playback.playhead)
  if (next < 0) {
    hud.setPlaceBoundHint(direction)
    return
  }
  showPlaceMatch(next, true)
}

function showPlaceMatch(index: number, pan = false): void {
  const match = placeMatches[index]
  if (!match) return
  placeCursor = index
  playback.playing = false
  hud.setPlaying(false)
  playback.seekToTime(match.time)
  if (match.quake) {
    const quakeIndex = playback.events.indexOf(match.quake)
    if (quakeIndex >= 0) playback.index = quakeIndex + 1
  }
  weatherPlay.seekTo(match.time)
  if (match.weather) {
    const weatherIndex = weatherPlay.events.indexOf(match.weather)
    if (weatherIndex >= 0) weatherPlay.index = weatherIndex + 1
  }
  stepCursorPlayhead = playback.playhead
  globe.clearMarks()
  if (match.quake) {
    presentQuake(match.quake, true)
  } else if (match.weather) {
    onWeather(match.weather)
  }
  if (pan) globe.lookAt(match.lat, match.lon)
  else globe.lookAtLatLon(match.lat, match.lon)
  hud.setClock(playback.playhead)
  hud.setFraction(playback.fraction())
  if (placeHit) hud.setPlaceFilter(placeHit.name, placeMatches.length)
}

function stepEvent(direction: -1 | 1): void {
  if (playback.playing || stepItems.length === 0) return
  if (stepCursorPlayhead !== playback.playhead) {
    stepCursor = lastStepIndexAtOrBefore(playback.playhead)
    stepCursorPlayhead = playback.playhead
  }
  const next = stepCursor + direction
  if (next < 0 || next >= stepItems.length) return
  const item = stepItems[next]
  stepCursor = next
  playback.seekToTime(item.time)
  if (item.quake) {
    const quakeIndex = playback.events.indexOf(item.quake)
    if (quakeIndex >= 0) playback.index = quakeIndex + 1
  }
  weatherPlay.seekTo(item.time)
  if (item.weather) {
    const weatherIndex = weatherPlay.events.indexOf(item.weather)
    if (weatherIndex >= 0) weatherPlay.index = weatherIndex + 1
  }
  stepCursorPlayhead = playback.playhead
  globe.clearMarks()
  if (item.quake) {
    presentQuake(item.quake, true)
    globe.lookAt(item.quake.lat, item.quake.lon)
  } else if (item.weather) {
    onWeather(item.weather)
    globe.lookAt(item.weather.lat, item.weather.lon)
  }
  hud.setClock(playback.playhead)
  hud.setFraction(playback.fraction())
}

const FOLLOW_HOLD_MS = 780

type FollowTarget = { lat: number; lon: number; score: number }

let pendingFollow: FollowTarget | null = null

function considerFollow(lat: number, lon: number, score: number): void {
  if (!followEvents || score < 0) return
  if (!pendingFollow || score > pendingFollow.score) pendingFollow = { lat, lon, score }
}

function flushFollow(): void {
  const next = pendingFollow
  pendingFollow = null
  if (!next || !followEvents || !playback.playing) return
  const now = performance.now()
  if (next.score < 8 && now < followUntil) return
  globe.lookAt(next.lat, next.lon)
  followUntil = now + FOLLOW_HOLD_MS
}

function presentQuake(event: QuakeEvent, playSound: boolean): void {
  if (!(hideAftershocks && isSequenceDependent(event))) globe.spawn(event)
  if (playSound) sounds.play(event, playback.speed)
  hud.showEvent(event)
  globe.focusSequence(event)
}

function focusQuake(id: string): void {
  const event = quakeById.get(id)
  if (!event) return
  playback.playing = false
  hud.setPlaying(false)
  playback.seekToTime(event.time)
  const quakeIndex = playback.events.indexOf(event)
  if (quakeIndex >= 0) playback.index = quakeIndex + 1
  weatherPlay.seekTo(event.time)
  stepCursorPlayhead = playback.playhead
  globe.clearMarks()
  presentQuake(event, false)
  globe.lookAtLatLon(event.lat, event.lon)
  hud.setClock(playback.playhead)
  hud.setFraction(playback.fraction())
}

function onEvent(event: QuakeEvent): void {
  presentQuake(event, true)
  if (!(hideAftershocks && isSequenceDependent(event))) {
    let score = event.mag ?? 0
    if (event.deaths != null && event.deaths > 0) score += 4
    if ((event.mag ?? 0) >= 7) score += 3
    considerFollow(event.lat, event.lon, score)
  }
  eventsShown += 1
  if (event.mag != null) maxMag = Math.max(maxMag, event.mag)
  if (event.deaths != null) deathsShown += event.deaths
  hud.setStats(eventsShown, maxMag, deathsShown)
}

function onWeather(event: WeatherEvent): void {
  globe.spawnWeather(event)
  hud.showEvent(event)
  globe.focusSequence(null)
  considerFollow(event.lat, event.lon, 6.2)
}

function syncLiveStorms(): void {
  if (mode === 'history') return
  globe.syncLiveHurricanes(
    weatherActiveAt(weatherPlay.events, playback.playhead).filter((event) => event.kind === 'hurricane'),
  )
}

let last = performance.now()
function frame(now: number): void {
  const dt = Math.min(100, now - last)
  last = now
  let looped = false
  if (mode !== 'week') {
    looped = playback.tick(dt, onEvent)
    if (looped) {
      resetStats()
      weatherPlay.seekTo(playback.playhead)
    }
    weatherPlay.emitUpTo(playback.playhead, (event) => {
      if (mode !== 'history' && event.kind === 'hurricane') return
      onWeather(event)
    })
  }
  syncLiveStorms()
  flushFollow()
  globe.update(dt / 1000, !playback.playing)
  globe.render()
  hud.setClock(playback.events.length > 0 ? playback.playhead : Number.NaN)
  hud.setFraction(playback.fraction())
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)

hud.setStatus('Loading NOAA history…')
loadUsgsEvents()
  .then((events) => {
    liveEvents = events
    if (mode === 'live' || mode === 'week') applyCatalog()
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'USGS load failed'
    hud.setStatus(message)
  })

loadNoaaEvents()
  .then((events) => {
    historyEvents = events
    if (mode === 'history') applyCatalog()
    else if (liveEvents.length === 0) {
      hud.setStatus(`NOAA history ready (${events.length.toLocaleString('en-US')} events). Loading USGS…`)
    }
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'NOAA load failed'
    if (mode === 'history') hud.setStatus(message)
  })

loadLiveWeather()
  .then((result) => {
    liveWeather = result.events
    if (mode === 'live' || mode === 'week') {
      weatherNotice = result.notice
      applyCatalog()
    }
  })
  .catch((error: unknown) => {
    weatherNotice = error instanceof Error ? error.message : 'Weather live load failed'
    if (mode === 'live' || mode === 'week') setCatalogStatus(playback.events.length)
  })

loadHistoryWeather()
  .then((result) => {
    historyWeather = result.events
    if (mode === 'history') {
      weatherNotice = result.notice
      applyCatalog()
    }
  })
  .catch((error: unknown) => {
    if (mode === 'history') {
      weatherNotice = error instanceof Error ? error.message : 'Weather history load failed'
      setCatalogStatus(playback.events.length)
    }
  })
