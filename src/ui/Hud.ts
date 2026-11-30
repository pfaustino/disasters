import { PlaceSearcher, type PlaceHit } from '../data/geocode.ts'
import type { QuakeEvent, WeatherEvent } from '../data/types.ts'
import { cycloneWord } from '../data/weatherParse.ts'
import { TimelineDensity, type DensityMarks } from './TimelineDensity.ts'
import { applyViewToLocation, type SharedView } from './viewLink.ts'
import type { SurfaceView } from '../globe/geo.ts'

export type Mode = 'live' | 'week' | 'history'

export type HudHandlers = {
  onMode: (mode: Mode) => void
  onMinMag: (minMag: number) => void
  onSpeed: (speed: number) => void
  onPlayToggle: () => void
  onStep: (direction: -1 | 1) => void
  onSeek: (fraction: number) => void
  onResetView: () => void
  onSurface: (surface: SurfaceView) => void
  onMute: (muted: boolean) => void
  onVolume: (volume: number) => void
  onShowEarthquakes: (show: boolean) => void
  onShowMagLabels: (show: boolean) => void
  onShowTornadoes: (show: boolean) => void
  onShowTornadoLabels: (show: boolean) => void
  onShowHurricanes: (show: boolean) => void
  onShowHurricaneLabels: (show: boolean) => void
  onShowFires: (show: boolean) => void
  onShowFireLabels: (show: boolean) => void
  onHideAftershocks: (hide: boolean) => void
  onFollowEvents: (follow: boolean) => void
  onFocusQuake: (id: string) => void
  onChoosePlace: (hit: PlaceHit) => void
  onClearPlace: () => void
}

function formatMag(event: QuakeEvent): string {
  if (event.mag == null) return 'Magnitude —'
  const type = event.magType ? ` ${event.magType.toUpperCase()}` : ''
  return `Magnitude ${event.mag.toFixed(1)}${type}`
}

const TIME_ZONE_KEY = 'world-disasters-timezone'
const FOLLOW_KEY = 'world-disasters-follow'

const TIME_ZONES = [
  { id: 'UTC', label: 'UTC' },
  { id: 'America/Los_Angeles', label: 'Pacific' },
  { id: 'America/Denver', label: 'Mountain' },
  { id: 'America/Chicago', label: 'Central' },
  { id: 'America/New_York', label: 'Eastern' },
  { id: 'America/Anchorage', label: 'Alaska' },
  { id: 'Pacific/Honolulu', label: 'Hawaii' },
  { id: 'Europe/London', label: 'London' },
  { id: 'Europe/Berlin', label: 'Central Europe' },
  { id: 'Asia/Tokyo', label: 'Japan' },
  { id: 'local', label: 'Local' },
] as const

type TimeZoneChoice = (typeof TIME_ZONES)[number]['id']

function readStoredTimeZone(): TimeZoneChoice {
  try {
    const stored = localStorage.getItem(TIME_ZONE_KEY)
    if (isTimeZoneChoice(stored)) return stored
  } catch {
    /* private mode */
  }
  return 'UTC'
}

function isTimeZoneChoice(value: string | null): value is TimeZoneChoice {
  return value != null && TIME_ZONES.some((zone) => zone.id === value)
}

function volumeFraction(raw: string | undefined): number {
  const value = Number(raw)
  if (!Number.isFinite(value)) return 0.8
  return Math.min(100, Math.max(0, Math.round(value))) / 100
}

function writeStoredFollow(follow: boolean): void {
  try {
    localStorage.setItem(FOLLOW_KEY, follow ? '1' : '0')
  } catch {
    /* private mode / quota */
  }
}

function writeStoredTimeZone(id: TimeZoneChoice): void {
  try {
    localStorage.setItem(TIME_ZONE_KEY, id)
  } catch {
    /* private mode / quota */
  }
}

function resolveTimeZone(id: TimeZoneChoice): string {
  if (id !== 'local') return id
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

let clockFormatter: Intl.DateTimeFormat | null = null
let clockFormatterZone = ''

function formatTime(ms: number, timeZone: string): string {
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return '—'
  if (!clockFormatter || clockFormatterZone !== timeZone) {
    clockFormatterZone = timeZone
    clockFormatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    })
  }
  const parts = clockFormatter.formatToParts(date)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? ''
  let hour = part('hour')
  if (hour === '24') hour = '00'
  const zoneName = part('timeZoneName') || timeZone
  return `${part('year')}-${part('month')}-${part('day')} ${hour}:${part('minute')}:${part('second')} ${zoneName}`
}

function formatNumber(value: number | null, fallback: string): string {
  if (value == null) return fallback
  return value.toLocaleString('en-US')
}

const MAG_SLIDER_MIN = 25
const MAG_SLIDER_MAX = 90
const SPEED_MIN = 0.25
const SPEED_MAX = 60
const SPEED_SLIDER_MAX = 1000

function magFromSlider(value: number): number {
  const tenths = Math.min(MAG_SLIDER_MAX, Math.max(MAG_SLIDER_MIN, Math.round(value)))
  return tenths / 10
}

function formatMagThreshold(mag: number): string {
  return `M ≥ ${mag.toFixed(1)}`
}

function speedFromSlider(value: number): number {
  const unit = Math.min(SPEED_SLIDER_MAX, Math.max(0, value)) / SPEED_SLIDER_MAX
  if (unit <= 0) return SPEED_MIN
  if (unit >= 1) return SPEED_MAX
  const speed = SPEED_MIN * Math.pow(SPEED_MAX / SPEED_MIN, unit)
  if (speed >= 10) return Math.round(speed)
  return Math.round(speed * 100) / 100
}

function sliderFromSpeed(speed: number): number {
  const clamped = Math.min(SPEED_MAX, Math.max(SPEED_MIN, speed))
  const unit = Math.log(clamped / SPEED_MIN) / Math.log(SPEED_MAX / SPEED_MIN)
  return Math.round(unit * SPEED_SLIDER_MAX)
}

function formatSpeed(speed: number): string {
  if (speed >= 10) return `${Math.round(speed)}×`
  const rounded = Math.round(speed * 100) / 100
  return `${rounded}×`
}

function checkedAttr(on: boolean): string {
  return on ? ' checked' : ''
}

export class Hud {
  private readonly clockEl: HTMLElement
  private readonly statusEl: HTMLElement
  private readonly cardEl: HTMLElement
  private readonly eventsEl: HTMLElement
  private readonly maxMagEl: HTMLElement
  private readonly deathsEl: HTMLElement
  private readonly deathsRow: HTMLElement
  private readonly scrubber: HTMLInputElement
  private readonly playBtn: HTMLButtonElement
  private readonly muteBtn: HTMLButtonElement
  private readonly cardTitleEl: HTMLElement
  private readonly density: TimelineDensity
  private seeking = false
  private muted = false
  private playing = true
  private readonly root: HTMLElement
  private showQuakes = true
  private showTornadoes = true
  private showHurricanes = true
  private showFires = true
  private shareTimer = 0
  private readonly placeInput: HTMLInputElement
  private readonly placeResults: HTMLElement
  private readonly placeCountEl: HTMLElement
  private readonly placePrevBtn: HTMLButtonElement
  private readonly placeNextBtn: HTMLButtonElement
  private readonly shareStatusEl: HTMLElement
  private readonly placeSearcher: PlaceSearcher
  private placeHits: PlaceHit[] = []
  private placeFilterActive = false
  private placeName: string | null = null
  private timeZoneId = readStoredTimeZone()
  private clockMs = Number.NaN
  private clockSecond = Number.NaN
  private clockZone = ''
  private shownEvent: QuakeEvent | WeatherEvent | null = null
  private readonly quakeById = new Map<string, QuakeEvent>()

  constructor(root: HTMLElement, handlers: HudHandlers, initialView: SharedView) {
    this.root = root
    this.timeZoneId = isTimeZoneChoice(initialView.timeZone) ? initialView.timeZone : readStoredTimeZone()
    this.muted = initialView.muted
    this.showQuakes = initialView.layers.earthquakes
    this.showTornadoes = initialView.layers.tornadoes
    this.showHurricanes = initialView.layers.hurricanes
    this.showFires = initialView.layers.fires
    const zoneOptions = TIME_ZONES.map(
      (zone) => `<option value="${zone.id}">${zone.label}</option>`,
    ).join('')
    root.innerHTML = `
      <div class="hud-top">
        <section class="panel controls">
          <header class="panel-head">
            <div class="panel-head-row">
              <h1>World Disasters</h1>
              <button type="button" class="panel-toggle" aria-expanded="true">Collapse</button>
            </div>
            <div class="place-search">
              <div class="place-search-row">
                <div class="place-search-field">
                  <input id="place-search" type="search" placeholder="Search a place…" autocomplete="off" spellcheck="false" aria-label="Search a place" aria-controls="place-results" aria-autocomplete="list" aria-expanded="false" />
                  <ul id="place-results" class="place-results" hidden role="listbox"></ul>
                </div>
                <button type="button" id="place-prev" class="place-step" title="Previous event here" aria-label="Previous event here" disabled>◀</button>
                <button type="button" id="place-next" class="place-step" title="Next event here" aria-label="Next event here" disabled>▶</button>
              </div>
              <p class="place-hint">Jumps to events here. ← → next/previous.</p>
              <p class="place-count" id="place-count" hidden></p>
            </div>
          </header>
          <div class="panel-body">
            <p class="lede">Worldwide earthquakes, storms, and fires. Expanding blips scale with magnitude. Deaths appear only when a catalog recorded them.</p>
            <div class="row" role="group" aria-label="Catalog">
              <button type="button" data-mode="live"${initialView.mode === 'live' ? ' class="active"' : ''}>Live week</button>
              <button type="button" data-mode="week"${initialView.mode === 'week' ? ' class="active"' : ''}>Entire week</button>
              <button type="button" data-mode="history"${initialView.mode === 'history' ? ' class="active"' : ''}>History 1900+</button>
            </div>
            <label class="slider-row">
              <span id="mag-readout">${formatMagThreshold(initialView.minMag)}</span>
              <input id="min-mag" type="range" min="25" max="90" step="1" value="${Math.round(initialView.minMag * 10)}" aria-label="Minimum magnitude" />
            </label>
            <label class="slider-row">
              <span id="speed-readout">${formatSpeed(initialView.speed)}</span>
              <input id="speed" type="range" min="0" max="1000" step="1" value="${sliderFromSpeed(initialView.speed)}" aria-label="Playback speed" />
            </label>
            <div class="row">
              <button type="button" id="play-toggle" title="Space" aria-keyshortcuts="Space">Pause</button>
              <button type="button" id="reset-view">Pacific view</button>
              <button type="button" data-surface="globe"${initialView.surface === 'globe' ? ' class="active"' : ''}>Globe</button>
              <button type="button" data-surface="map"${initialView.surface === 'map' ? ' class="active"' : ''}>Map</button>
            </div>
            <div class="row" role="group" aria-label="Design style">
              <button type="button" data-theme-choice="hud"${initialView.theme === 'hud' ? ' class="active"' : ''}>Dark HUD</button>
              <button type="button" data-theme-choice="neobrutal"${initialView.theme === 'neobrutal' ? ' class="active"' : ''}>Neo-brutalism</button>
            </div>
            <label class="check">
              <input id="follow-events" type="checkbox"${checkedAttr(initialView.follow)} />
              Follow events
            </label>
            <p class="note keys">Space pause/play. While paused, ← → previous/next event. Follow events turns the globe toward each new one.</p>
            <div class="row sound-row">
              <button type="button" id="mute-toggle" class="${initialView.muted ? '' : 'active'}" aria-pressed="${initialView.muted ? 'true' : 'false'}">${initialView.muted ? 'Sound off' : 'Sound on'}</button>
              <label class="volume">
                Volume
                <input id="volume" type="range" min="0" max="100" value="${Math.round(initialView.volume * 100)}" />
              </label>
            </div>
            <div class="layer-grid" role="group" aria-label="Disaster layers">
              <span class="layer-head">Disasters</span>
              <span class="layer-head">Labels</span>
              <label class="check">
                <input id="show-quakes" type="checkbox"${checkedAttr(initialView.layers.earthquakes)} />
                Earthquakes
              </label>
              <label class="check">
                <input id="show-quake-labels" type="checkbox"${checkedAttr(initialView.labels.earthquakes)} />
                <span class="vh">Earthquakes labels</span>
              </label>
              <label class="check span-row">
                <input id="hide-aftershocks" type="checkbox"${checkedAttr(initialView.hideAftershocks)} />
                Hide aftershocks
              </label>
              <label class="check">
                <input id="show-tornadoes" type="checkbox"${checkedAttr(initialView.layers.tornadoes)} />
                Tornadoes
              </label>
              <label class="check">
                <input id="show-tornado-labels" type="checkbox"${checkedAttr(initialView.labels.tornadoes)} />
                <span class="vh">Tornado labels</span>
              </label>
              <label class="check">
                <input id="show-hurricanes" type="checkbox"${checkedAttr(initialView.layers.hurricanes)} />
                Hurricanes/Typhoons
              </label>
              <label class="check">
                <input id="show-hurricane-labels" type="checkbox"${checkedAttr(initialView.labels.hurricanes)} />
                <span class="vh">Hurricane labels</span>
              </label>
              <label class="check">
                <input id="show-fires" type="checkbox"${checkedAttr(initialView.layers.fires)} />
                Fires
              </label>
              <label class="check">
                <input id="show-fire-labels" type="checkbox"${checkedAttr(initialView.labels.fires)} />
                <span class="vh">Fire labels</span>
              </label>
            </div>
            <div class="row share-row">
              <button type="button" id="share-view" title="Copy a link to these filters">Share</button>
              <p id="share-status" class="share-status" role="status" aria-live="polite"></p>
            </div>
            <p class="note">Magnitude uses the reported scale (Mw, ML, mb, …). ML is the original Richter scale; large events are usually Mw. History weather: U.S. EF2+ tornadoes (1950+); Cat 1+ Atlantic &amp; East/Central Pacific (HURDAT2) plus western Pacific typhoons and other-basin cyclones (IBTrACS); U.S. 10,000+ acre wildfires (NIFC) plus named/large EONET fires.</p>
          </div>
        </section>
        <section class="panel card">
          <header class="panel-head">
            <h2 id="card-title">Event</h2>
            <button type="button" class="panel-toggle" aria-expanded="true">Collapse</button>
          </header>
          <div class="panel-body" id="event-card">
            <p class="muted">Waiting for an event</p>
          </div>
        </section>
      </div>
      <div class="hud-bottom">
        <div class="panel timeline">
          <header class="panel-head">
            <div id="clock">—</div>
            <label class="tz">
              Time zone
              <select id="timezone">${zoneOptions}</select>
            </label>
            <button type="button" class="panel-toggle" aria-expanded="true">Collapse</button>
          </header>
          <div class="panel-body">
            <div class="clock-row">
              <div class="stats">
                <span>Events <strong id="stat-events">0</strong></span>
                <span>Max mag <strong id="stat-maxmag">—</strong></span>
                <span id="deaths-stat">Deaths <strong id="stat-deaths">0</strong></span>
              </div>
            </div>
            <div class="density-legend" aria-hidden="true">
              <span class="quake">Earthquakes</span>
              <span class="tornado">Tornadoes</span>
              <span class="storm">Hurricanes/Typhoons</span>
              <span class="fire">Fires</span>
            </div>
            <canvas id="timeline-density" class="density" width="800" height="48" aria-hidden="true"></canvas>
            <input id="scrubber" type="range" min="0" max="1000" value="0" />
            <p class="status" id="status">Loading catalogs…</p>
            <p class="attr">Live: USGS earthquakes, NWS/IEM tornadoes, NHC hurricanes, JMA typhoons, NASA EONET/NIFC fires. History: NOAA NCEI quakes, SPC EF2+ tornadoes, HURDAT2/IBTrACS tropical cyclones, NIFC 10k+ acre wildfires and EONET fires. Globe: NASA Blue Marble.</p>
          </div>
        </div>
      </div>
    `

    this.clockEl = root.querySelector('#clock') as HTMLElement
    this.statusEl = root.querySelector('#status') as HTMLElement
    this.cardEl = root.querySelector('#event-card') as HTMLElement
    this.eventsEl = root.querySelector('#stat-events') as HTMLElement
    this.maxMagEl = root.querySelector('#stat-maxmag') as HTMLElement
    this.deathsEl = root.querySelector('#stat-deaths') as HTMLElement
    this.deathsRow = root.querySelector('#deaths-stat') as HTMLElement
    this.scrubber = root.querySelector('#scrubber') as HTMLInputElement
    this.playBtn = root.querySelector('#play-toggle') as HTMLButtonElement
    this.muteBtn = root.querySelector('#mute-toggle') as HTMLButtonElement
    this.cardTitleEl = root.querySelector('#card-title') as HTMLElement
    this.placeInput = root.querySelector('#place-search') as HTMLInputElement
    this.placeResults = root.querySelector('#place-results') as HTMLElement
    this.placeCountEl = root.querySelector('#place-count') as HTMLElement
    this.placePrevBtn = root.querySelector('#place-prev') as HTMLButtonElement
    this.placeNextBtn = root.querySelector('#place-next') as HTMLButtonElement
    this.shareStatusEl = root.querySelector('#share-status') as HTMLElement
    this.placeSearcher = new PlaceSearcher((hits, status) => this.renderPlaceResults(hits, status))
    const densityCanvas = root.querySelector('#timeline-density') as HTMLCanvasElement
    this.density = new TimelineDensity(densityCanvas)

    root.querySelectorAll<HTMLButtonElement>('.panel-toggle').forEach((button) => {
      button.addEventListener('click', () => this.togglePanel(button))
    })

    root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((button) => {
      button.addEventListener('click', () => {
        this.setToggleGroup('[data-mode]', button)
        handlers.onMode(button.dataset.mode as Mode)
        this.rememberView()
      })
    })
    const magInput = root.querySelector<HTMLInputElement>('#min-mag')
    const magReadout = root.querySelector<HTMLElement>('#mag-readout')
    const speedInput = root.querySelector<HTMLInputElement>('#speed')
    const speedReadout = root.querySelector<HTMLElement>('#speed-readout')
    const publishMag = () => {
      if (!magInput || !magReadout) return
      const mag = magFromSlider(Number(magInput.value))
      magReadout.textContent = formatMagThreshold(mag)
      handlers.onMinMag(mag)
      this.rememberView()
    }
    const publishSpeed = () => {
      if (!speedInput || !speedReadout) return
      const speed = speedFromSlider(Number(speedInput.value))
      speedReadout.textContent = formatSpeed(speed)
      handlers.onSpeed(speed)
      this.rememberView()
    }
    magInput?.addEventListener('input', () => {
      if (!magInput || !magReadout) return
      magReadout.textContent = formatMagThreshold(magFromSlider(Number(magInput.value)))
      this.rememberView()
    })
    magInput?.addEventListener('change', publishMag)
    speedInput?.addEventListener('input', publishSpeed)
    applyTheme(initialView.theme)
    writeStoredFollow(initialView.follow)
    writeStoredTimeZone(this.timeZoneId)
    root.querySelectorAll<HTMLButtonElement>('[data-theme-choice]').forEach((button) => {
      button.addEventListener('click', () => {
        const next = button.dataset.themeChoice === 'neobrutal' ? 'neobrutal' : 'hud'
        applyTheme(next)
        this.setToggleGroup('[data-theme-choice]', button)
        this.rememberView()
      })
    })
    this.playBtn.addEventListener('click', () => handlers.onPlayToggle())
    root.querySelector('#reset-view')?.addEventListener('click', () => handlers.onResetView())
    root.querySelectorAll<HTMLButtonElement>('[data-surface]').forEach((button) => {
      button.addEventListener('click', () => {
        this.setToggleGroup('[data-surface]', button)
        handlers.onSurface(button.dataset.surface === 'map' ? 'map' : 'globe')
        this.rememberView()
      })
    })
    const followInput = root.querySelector<HTMLInputElement>('#follow-events')
    handlers.onFollowEvents(followInput?.checked ?? false)
    followInput?.addEventListener('change', () => {
      const follow = followInput.checked
      writeStoredFollow(follow)
      handlers.onFollowEvents(follow)
      this.rememberView()
    })
    window.addEventListener('keydown', (event) => this.onKeyDown(event, handlers))
    this.muteBtn.addEventListener('click', () => {
      handlers.onMute(!this.muted)
    })
    root.querySelector<HTMLInputElement>('#volume')?.addEventListener('input', (event) => {
      const target = event.target as HTMLInputElement
      handlers.onVolume(Number(target.value) / 100)
      this.rememberView()
    })
    root.querySelector<HTMLInputElement>('#show-quakes')?.addEventListener('change', (event) => {
      const target = event.target as HTMLInputElement
      this.showQuakes = target.checked
      this.syncDensityVisible()
      handlers.onShowEarthquakes(target.checked)
      this.rememberView()
    })
    root.querySelector<HTMLInputElement>('#show-quake-labels')?.addEventListener('change', (event) => {
      const target = event.target as HTMLInputElement
      handlers.onShowMagLabels(target.checked)
      this.rememberView()
    })
    root.querySelector<HTMLInputElement>('#hide-aftershocks')?.addEventListener('change', (event) => {
      const target = event.target as HTMLInputElement
      handlers.onHideAftershocks(target.checked)
      this.rememberView()
    })
    this.cardEl.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-quake-id]')
      const id = button?.dataset.quakeId
      if (!id) return
      handlers.onFocusQuake(id)
    })
    root.querySelector<HTMLInputElement>('#show-tornadoes')?.addEventListener('change', (event) => {
      const target = event.target as HTMLInputElement
      this.showTornadoes = target.checked
      this.syncDensityVisible()
      handlers.onShowTornadoes(target.checked)
      this.rememberView()
    })
    root.querySelector<HTMLInputElement>('#show-tornado-labels')?.addEventListener('change', (event) => {
      const target = event.target as HTMLInputElement
      handlers.onShowTornadoLabels(target.checked)
      this.rememberView()
    })
    root.querySelector<HTMLInputElement>('#show-hurricanes')?.addEventListener('change', (event) => {
      const target = event.target as HTMLInputElement
      this.showHurricanes = target.checked
      this.syncDensityVisible()
      handlers.onShowHurricanes(target.checked)
      this.rememberView()
    })
    root.querySelector<HTMLInputElement>('#show-hurricane-labels')?.addEventListener('change', (event) => {
      const target = event.target as HTMLInputElement
      handlers.onShowHurricaneLabels(target.checked)
      this.rememberView()
    })
    root.querySelector<HTMLInputElement>('#show-fires')?.addEventListener('change', (event) => {
      const target = event.target as HTMLInputElement
      this.showFires = target.checked
      this.syncDensityVisible()
      handlers.onShowFires(target.checked)
      this.rememberView()
    })
    root.querySelector<HTMLInputElement>('#show-fire-labels')?.addEventListener('change', (event) => {
      const target = event.target as HTMLInputElement
      handlers.onShowFireLabels(target.checked)
      this.rememberView()
    })

    this.placePrevBtn.addEventListener('click', () => handlers.onStep(-1))
    this.placeNextBtn.addEventListener('click', () => handlers.onStep(1))
    this.placeInput.addEventListener('input', () => {
      const value = this.placeInput.value
      this.placeSearcher.setQuery(value)
      if (!value.trim()) handlers.onClearPlace()
    })
    this.placeInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        this.clearPlaceSearch()
        handlers.onClearPlace()
        return
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        const first = this.placeHits[0]
        if (first) this.choosePlace(first, handlers)
      }
    })
    this.placeResults.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-place]')
      if (!button) return
      const index = Number(button.dataset.place)
      const hit = this.placeHits[index]
      if (hit) this.choosePlace(hit, handlers)
    })
    document.addEventListener('pointerdown', (event) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (this.placeInput.contains(target) || this.placeResults.contains(target)) return
      this.hidePlaceResults()
    })

    root.querySelector('#share-view')?.addEventListener('click', () => {
      void this.shareView()
    })

    const zoneSelect = root.querySelector<HTMLSelectElement>('#timezone')
    if (zoneSelect) {
      zoneSelect.value = this.timeZoneId
      zoneSelect.addEventListener('change', () => {
        const next = zoneSelect.value
        if (!TIME_ZONES.some((zone) => zone.id === next)) return
        this.timeZoneId = next as TimeZoneChoice
        writeStoredTimeZone(this.timeZoneId)
        this.setClock(this.clockMs)
        if (this.shownEvent) this.showEvent(this.shownEvent)
        this.rememberView()
      })
    }

    this.scrubber.addEventListener('pointerdown', () => {
      this.seeking = true
    })
    this.scrubber.addEventListener('pointerup', () => {
      this.seeking = false
    })
    this.scrubber.addEventListener('input', () => {
      handlers.onSeek(Number(this.scrubber.value) / 1000)
    })
    this.rememberView()
  }

  private currentView(): SharedView {
    const active = this.root.querySelector<HTMLButtonElement>('[data-mode].active')
    const modeName = active?.dataset.mode
    const surfaceName = this.root.querySelector<HTMLButtonElement>('[data-surface].active')?.dataset.surface
    const magInput = this.root.querySelector<HTMLInputElement>('#min-mag')
    return {
      mode: modeName === 'live' || modeName === 'week' ? modeName : 'history',
      surface: surfaceName === 'map' ? 'map' : 'globe',
      minMag: magFromSlider(Number(magInput?.value ?? MAG_SLIDER_MIN)),
      speed: speedFromSlider(Number(this.root.querySelector<HTMLInputElement>('#speed')?.value ?? sliderFromSpeed(1))),
      layers: {
        earthquakes: this.inputChecked('#show-quakes'),
        tornadoes: this.inputChecked('#show-tornadoes'),
        hurricanes: this.inputChecked('#show-hurricanes'),
        fires: this.inputChecked('#show-fires'),
      },
      labels: {
        earthquakes: this.inputChecked('#show-quake-labels'),
        tornadoes: this.inputChecked('#show-tornado-labels'),
        hurricanes: this.inputChecked('#show-hurricane-labels'),
        fires: this.inputChecked('#show-fire-labels'),
      },
      hideAftershocks: this.inputChecked('#hide-aftershocks'),
      theme: this.root.querySelector<HTMLButtonElement>('[data-theme-choice].active')?.dataset.themeChoice === 'neobrutal' ? 'neobrutal' : 'hud',
      follow: this.inputChecked('#follow-events'),
      muted: this.muted,
      volume: volumeFraction(this.root.querySelector<HTMLInputElement>('#volume')?.value),
      timeZone: this.timeZoneId,
    }
  }

  private inputChecked(selector: string): boolean {
    return this.root.querySelector<HTMLInputElement>(selector)?.checked ?? false
  }

  private rememberView(): void {
    applyViewToLocation(this.currentView())
  }

  private async shareView(): Promise<void> {
    const url = applyViewToLocation(this.currentView())
    try {
      await navigator.clipboard.writeText(url)
      this.flashShare('Link copied')
      return
    } catch {
      /* clipboard unavailable; try the system share sheet */
    }
    if (typeof navigator.share !== 'function') {
      this.flashShare('Copy the link from the address bar')
      return
    }
    try {
      await navigator.share({ title: 'World Disasters', url })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      this.flashShare('Copy the link from the address bar')
    }
  }

  private flashShare(message: string): void {
    window.clearTimeout(this.shareTimer)
    this.shareStatusEl.textContent = message
    this.shareTimer = window.setTimeout(() => {
      this.shareStatusEl.textContent = ''
    }, 2200)
  }

  private onKeyDown(event: KeyboardEvent, handlers: HudHandlers): void {
    if (event.code === 'Space') {
      if (isTypingTarget(event.target)) return
      if (event.repeat) return
      event.preventDefault()
      handlers.onPlayToggle()
      return
    }
    if (isEditableTarget(event.target)) return
    if (event.key === 'Escape' && this.placeFilterActive) {
      event.preventDefault()
      this.clearPlaceSearch()
      handlers.onClearPlace()
      return
    }
    if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
      if (!this.placeFilterActive && this.playing) return
      event.preventDefault()
      handlers.onStep(event.code === 'ArrowLeft' ? -1 : 1)
    }
  }

  setPlaceFilter(name: string | null, count: number): void {
    this.placeName = name
    this.placeFilterActive = name != null
    if (name == null) {
      this.placeCountEl.hidden = true
      this.placeCountEl.textContent = ''
      this.placePrevBtn.disabled = true
      this.placeNextBtn.disabled = true
      return
    }
    this.placeCountEl.hidden = false
    this.placeCountEl.textContent =
      count === 0 ? `No events in ${name}` : `${count.toLocaleString('en-US')} events in ${name}`
    const canStep = count > 1
    this.placePrevBtn.disabled = !canStep
    this.placeNextBtn.disabled = !canStep
  }

  setPlaceBoundHint(direction: -1 | 1): void {
    if (this.placeName == null) return
    this.placeCountEl.hidden = false
    this.placeCountEl.textContent =
      direction > 0 ? `No later events in ${this.placeName}` : `No earlier events in ${this.placeName}`
  }

  setPlaying(playing: boolean): void {
    this.playing = playing
    this.playBtn.textContent = playing ? 'Pause' : 'Play'
  }

  /** Entire week is a still picture, so playback and the scrubber stay put. */
  setTransportEnabled(enabled: boolean): void {
    this.playBtn.disabled = !enabled
    this.scrubber.disabled = !enabled
  }

  setMuted(muted: boolean): void {
    this.muted = muted
    this.muteBtn.textContent = muted ? 'Sound off' : 'Sound on'
    this.muteBtn.classList.toggle('active', !muted)
    this.muteBtn.setAttribute('aria-pressed', muted ? 'true' : 'false')
    this.rememberView()
  }

  setStatus(text: string): void {
    this.statusEl.textContent = text
  }

  setClock(ms: number): void {
    this.clockMs = ms
    if (!Number.isFinite(ms)) {
      if (this.clockEl.textContent !== '—') this.clockEl.textContent = '—'
      this.clockSecond = Number.NaN
      return
    }
    const second = Math.floor(ms / 1000)
    if (second === this.clockSecond && this.clockZone === this.timeZoneId) return
    this.clockSecond = second
    this.clockZone = this.timeZoneId
    this.clockEl.textContent = this.formatClock(ms)
  }

  setFraction(fraction: number): void {
    if (this.seeking) return
    this.scrubber.value = String(Math.round(fraction * 1000))
  }

  setShowDeaths(show: boolean): void {
    this.deathsRow.hidden = !show
  }

  setStats(eventsShown: number, maxMag: number, deaths: number): void {
    this.eventsEl.textContent = eventsShown.toLocaleString('en-US')
    this.maxMagEl.textContent = Number.isFinite(maxMag) ? maxMag.toFixed(1) : '—'
    this.deathsEl.textContent = deaths.toLocaleString('en-US')
  }

  setDensity(marks: DensityMarks | null): void {
    this.density.setMarks(marks)
  }

  setQuakes(events: QuakeEvent[]): void {
    this.quakeById.clear()
    for (let i = 0; i < events.length; i += 1) this.quakeById.set(events[i].id, events[i])
  }

  showEvent(event: QuakeEvent | WeatherEvent): void {
    this.shownEvent = event
    if ('kind' in event) {
      this.showWeather(event)
      return
    }
    const extra: string[] = []
    if (event.country) extra.push(`<div><dt>Country</dt><dd>${escapeHtml(event.country)}</dd></div>`)
    if (event.injuries != null) extra.push(`<div><dt>Injuries</dt><dd>${formatNumber(event.injuries, '—')}</dd></div>`)
    if (event.housesDestroyed != null) {
      extra.push(`<div><dt>Houses destroyed</dt><dd>${formatNumber(event.housesDestroyed, '—')}</dd></div>`)
    }
    if (event.housesDamaged != null) {
      extra.push(`<div><dt>Houses damaged</dt><dd>${formatNumber(event.housesDamaged, '—')}</dd></div>`)
    }
    if (event.damageUsdMillions != null) {
      extra.push(`<div><dt>Damage</dt><dd>$${event.damageUsdMillions.toLocaleString('en-US')} million</dd></div>`)
    }
    if (event.pagerAlert) {
      extra.push(`<div><dt>PAGER alert</dt><dd class="pager ${event.pagerAlert}">${event.pagerAlert}</dd></div>`)
    }

    const deaths = event.deaths == null ? 'unknown' : formatNumber(event.deaths, 'unknown')
    const link = event.url
      ? `<a href="${escapeHtml(event.url)}" target="_blank" rel="noreferrer">Source</a>`
      : ''

    this.cardTitleEl.textContent = event.place
    this.cardEl.innerHTML = `
      <p class="mag">${escapeHtml(formatMag(event))}</p>
      ${this.sequenceControl(event)}
      <dl>
        <div><dt>Time</dt><dd>${escapeHtml(this.formatClock(event.time))}</dd></div>
        <div><dt>Depth</dt><dd>${event.depthKm == null ? '—' : `${Math.round(event.depthKm)} km`}</dd></div>
        <div><dt>Deaths</dt><dd>${deaths}</dd></div>
        <div><dt>Tsunami</dt><dd>${event.tsunami ? 'yes' : 'no'}</dd></div>
        ${extra.join('')}
      </dl>
      ${link}
    `
  }

  private sequenceControl(event: QuakeEvent): string {
    if (event.sequenceRole === 'mainshock') {
      const ids = event.childIds ?? []
      let aftershocks = 0
      let foreshocks = 0
      for (let i = 0; i < ids.length; i += 1) {
        const child = this.quakeById.get(ids[i])
        if (child?.sequenceRole === 'foreshock') foreshocks += 1
        else aftershocks += 1
      }
      const parts: string[] = []
      if (aftershocks > 0) {
        const max =
          event.maxAftershockMag != null ? ` (max M ${event.maxAftershockMag.toFixed(1)})` : ''
        const word = aftershocks === 1 ? 'aftershock' : 'aftershocks'
        parts.push(`+${aftershocks.toLocaleString('en-US')} ${word}${max}`)
      }
      if (foreshocks > 0) {
        const word = foreshocks === 1 ? 'foreshock' : 'foreshocks'
        parts.push(`${foreshocks.toLocaleString('en-US')} ${word}`)
      }
      const label = `Sequence: ${parts.join(', ')}`
      return `<button type="button" class="sequence-btn" data-quake-id="${escapeHtml(event.id)}">${escapeHtml(label)}</button>`
    }
    if (event.sequenceRole !== 'aftershock' && event.sequenceRole !== 'foreshock') return ''
    const parent = event.parentId ? this.quakeById.get(event.parentId) : undefined
    if (!parent) return ''
    const word = event.sequenceRole === 'foreshock' ? 'Foreshock' : 'Aftershock'
    const mag = parent.mag == null ? '—' : parent.mag.toFixed(1)
    const label = `${word} of M ${mag} — ${parent.place}`
    return `<button type="button" class="sequence-btn" data-quake-id="${escapeHtml(parent.id)}">${escapeHtml(label)}</button>`
  }

  private showWeather(event: WeatherEvent): void {
    const extra: string[] = []
    if (event.kind === 'tornado' && event.efRating != null) {
      extra.push(`<div><dt>EF rating</dt><dd>EF${event.efRating}</dd></div>`)
    }
    if (event.kind === 'hurricane') {
      extra.push(
        `<div><dt>Category</dt><dd>${event.category != null ? `Category ${event.category}` : 'tropical storm'}</dd></div>`,
      )
    }
    if (event.kind === 'fire' && event.acres != null) {
      extra.push(`<div><dt>Acres</dt><dd>${formatNumber(Math.round(event.acres), '—')}</dd></div>`)
    }
    if (event.windKt != null) extra.push(`<div><dt>Winds</dt><dd>${event.windKt} kt</dd></div>`)
    if (event.injuries != null) extra.push(`<div><dt>Injuries</dt><dd>${formatNumber(event.injuries, '—')}</dd></div>`)
    if (event.name) extra.push(`<div><dt>Name</dt><dd>${escapeHtml(event.name)}</dd></div>`)

    const deaths = event.deaths == null ? 'unknown' : formatNumber(event.deaths, 'unknown')
    const link = event.url
      ? `<a href="${escapeHtml(event.url)}" target="_blank" rel="noreferrer">Source</a>`
      : ''
    const word = cycloneWord(event)
    const headline =
      event.kind === 'tornado'
        ? event.efRating != null
          ? `EF${event.efRating} tornado`
          : 'Tornado'
        : event.kind === 'fire'
          ? event.name
            ? `Fire ${event.name}`
            : 'Fire'
          : event.name
            ? `${event.category != null ? `Category ${event.category} ` : ''}${word} ${event.name}`
            : word
    const kindClass = event.kind === 'tornado' ? 'tornado' : event.kind === 'fire' ? 'fire' : 'hurricane'

    this.cardTitleEl.textContent = event.place
    this.cardEl.innerHTML = `
      <p class="mag ${kindClass}">${escapeHtml(headline)}</p>
      <dl>
        <div><dt>Time</dt><dd>${escapeHtml(this.formatClock(event.time))}</dd></div>
        <div><dt>Deaths</dt><dd>${deaths}</dd></div>
        ${extra.join('')}
      </dl>
      ${link}
    `
  }

  private renderPlaceResults(hits: PlaceHit[], status: string | null): void {
    this.placeHits = hits
    if (hits.length === 0 && !status) {
      this.hidePlaceResults()
      return
    }
    const items = hits.map(
      (hit, index) =>
        `<li role="option"><button type="button" data-place="${index}">${escapeHtml(hit.label)}</button></li>`,
    )
    if (status) items.push(`<li class="place-status" role="presentation">${escapeHtml(status)}</li>`)
    this.placeResults.innerHTML = items.join('')
    this.placeResults.hidden = false
    this.placeInput.setAttribute('aria-expanded', 'true')
  }

  private choosePlace(hit: PlaceHit, handlers: HudHandlers): void {
    this.placeInput.value = hit.label
    this.placeSearcher.cancel()
    this.hidePlaceResults()
    this.placeInput.blur()
    handlers.onChoosePlace(hit)
  }

  private clearPlaceSearch(): void {
    this.placeInput.value = ''
    this.placeSearcher.cancel()
    this.hidePlaceResults()
  }

  private hidePlaceResults(): void {
    this.placeHits = []
    this.placeResults.hidden = true
    this.placeResults.innerHTML = ''
    this.placeInput.setAttribute('aria-expanded', 'false')
  }

  private formatClock(ms: number): string {
    return formatTime(ms, resolveTimeZone(this.timeZoneId))
  }

  private syncDensityVisible(): void {
    this.density.setVisible(this.showQuakes, this.showTornadoes, this.showHurricanes, this.showFires)
  }

  private togglePanel(button: HTMLButtonElement): void {
    const panel = button.closest('.panel')
    if (!panel) return
    const collapsed = panel.classList.toggle('collapsed')
    button.textContent = collapsed ? 'Expand' : 'Collapse'
    button.setAttribute('aria-expanded', collapsed ? 'false' : 'true')
  }

  private setToggleGroup(selector: string, active: HTMLButtonElement): void {
    active.parentElement?.querySelectorAll<HTMLButtonElement>(selector).forEach((button) => {
      button.classList.toggle('active', button === active)
    })
  }
}

type ThemeId = 'hud' | 'neobrutal'
const THEME_KEY = 'world-disasters-theme'

function applyTheme(theme: ThemeId): void {
  document.documentElement.dataset.theme = theme
  try {
    localStorage.setItem(THEME_KEY, theme)
  } catch {
    /* private mode / quota */
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag !== 'INPUT') return false
  const type = (target as HTMLInputElement).type
  return type === 'text' || type === 'search'
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (isTypingTarget(target)) return true
  if (!(target instanceof HTMLInputElement)) return false
  return target.type === 'checkbox' || target.type === 'range'
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}
