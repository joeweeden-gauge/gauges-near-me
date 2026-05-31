// ===== GAUGES NEAR ME v1.0.0 =====
// File: src/App.jsx
// Behavior:
//   1. Show disclaimer overlay on first load each day
//   2. After dismissal, auto-prompt for GPS
//   3. If GPS denied/fails, fall back to San Antonio as starting point
//   4. Otherwise behaves identically to streamgauge-map (tap to navigate,
//      lake/tidal markers, NOAA tides, all the same logic)

import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import { MapContainer, TileLayer, Marker, useMap, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import {
  getCurrentReadings,
  getDailyValueFallback,
  selectGaugesFromPoint,
  classifyFlow,
  classifyHeight,
  getMedianFlow,
  reclassifyByData,
  FLOW_COLORS,
  FLOW_LABELS,
} from './usgs'
import {
  getTideStationsInBBox,
  getCurrentWaterLevel,
  getNextTides,
  formatTideInfo,
} from './noaa'
import GaugeDetail from './GaugeDetail'
import Disclaimer, { isDisclaimerAccepted } from './Disclaimer'

// Fallback location if GPS is denied or fails (downtown San Antonio)
const SAN_ANTONIO = { lat: 29.4241, lon: -98.4936 }

const NUM_GAUGES = 8
const MAX_TIDE_STATIONS = 2

function buildMarkerIcon(gauge, reading, classification) {
  const siteType = gauge?.siteType || 'stream'
  const isHeightUnit = reading?.kind === 'height' || reading?.kind === 'elevation' || reading?.source === 'height' || reading?.source === 'noaa'
  const color = FLOW_COLORS[classification] || FLOW_COLORS['no-data']

  let mainText
  if (isHeightUnit && reading?.feet != null) {
    mainText = reading.feet >= 100 ? `${Math.round(reading.feet)}ft`
             : reading.feet.toFixed(1) + 'ft'
  } else if (reading?.cfs == null) {
    mainText = '—'
  } else if (reading.cfs >= 1000) {
    mainText = `${(reading.cfs / 1000).toFixed(1)}k`
  } else if (reading.cfs >= 10) {
    mainText = Math.round(reading.cfs).toString()
  } else {
    mainText = reading.cfs.toFixed(1)
  }

  let arrow
  if (reading?.source === 'dv') arrow = '◷'
  else if (reading?.trend === 'rising') arrow = '▲'
  else if (reading?.trend === 'falling') arrow = '▼'
  else arrow = '●'

  const unitLabel = isHeightUnit ? 'ft' : 'cfs'

  let shapeClass = 'pin-circle'
  if (siteType === 'lake') shapeClass = 'pin-square'
  else if (siteType === 'tidal') shapeClass = 'pin-diamond'

  const innerHTML = siteType === 'tidal'
    ? `<div class="pin-inner-rot"><div class="cfs">${mainText}</div><div class="arrow">${arrow}</div></div>`
    : `<div class="cfs">${mainText}</div><div class="arrow">${arrow}</div>`

  const typeBadge = siteType === 'lake' ? '🏞️' : siteType === 'tidal' ? '🌊' : ''

  const html = `
    <div class="pin ${shapeClass}" style="background:${color}">
      ${innerHTML}
    </div>
    <div class="label">${unitLabel}${typeBadge ? ' ' + typeBadge : ''}</div>
  `
  return L.divIcon({ className: 'gauge-marker', html, iconSize: [56, 56], iconAnchor: [28, 28] })
}

function activePointIcon() {
  return L.divIcon({
    className: '',
    html: '<div class="user-marker"></div>',
    iconSize: [20, 20], iconAnchor: [10, 10],
  })
}

function FitToBounds({ gauges, activePoint }) {
  const map = useMap()
  useEffect(() => {
    if (gauges.length === 0) return
    const points = gauges.map((g) => [g.lat, g.lon])
    if (activePoint) points.push([activePoint.lat, activePoint.lon])
    const bounds = L.latLngBounds(points)
    map.fitBounds(bounds, { padding: [50, 50], maxZoom: 11 })
  }, [gauges, activePoint, map])
  return null
}

function MapClickHandler({ enabled, onTap }) {
  useMapEvents({
    click: (e) => {
      if (!enabled) return
      const target = e.originalEvent?.target
      if (target && target.closest && target.closest('.gauge-marker')) return
      onTap(e.latlng.lat, e.latlng.lng)
    },
  })
  return null
}

async function fetchTideStations(lat, lon, halfSize = 0.5, maxStations = MAX_TIDE_STATIONS) {
  try {
    const round = (x) => Math.round(x * 10000) / 10000
    const west = round(lon - halfSize)
    const south = round(lat - halfSize)
    const east = round(lon + halfSize)
    const north = round(lat + halfSize)
    const stations = await getTideStationsInBBox(west, south, east, north)
    if (stations.length === 0) return { gauges: [], readings: {} }
    const sorted = stations
      .map((s) => ({
        ...s,
        distKm: Math.hypot((s.lat - lat) * 111, (s.lon - lon) * 88),
      }))
      .sort((a, b) => a.distKm - b.distKm)
      .slice(0, maxStations)
    const results = await Promise.all(
      sorted.map(async (s) => {
        const [current, tides] = await Promise.all([
          getCurrentWaterLevel(s.stationId).catch(() => null),
          getNextTides(s.stationId).catch(() => ({ nextHigh: null, nextLow: null })),
        ])
        if (!current) return null
        const tideInfo = formatTideInfo(current, tides.nextHigh, tides.nextLow)
        return {
          gauge: {
            siteNo: `NOAA-${s.stationId}`,
            name: s.name,
            lat: s.lat,
            lon: s.lon,
            siteType: 'tidal',
            stationId: s.stationId,
          },
          reading: {
            ...current,
            kind: 'height',
            trend: tideInfo.trend,
            nextHigh: tides.nextHigh,
            nextLow: tides.nextLow,
            timeToNext: tideInfo.timeText,
          },
        }
      })
    )
    const valid = results.filter(Boolean)
    return {
      gauges: valid.map((v) => v.gauge),
      readings: Object.fromEntries(valid.map((v) => [v.gauge.siteNo, v.reading])),
    }
  } catch (e) {
    console.warn('NOAA fetch failed:', e)
    return { gauges: [], readings: {} }
  }
}

export default function App() {
  const [showDisclaimer, setShowDisclaimer] = useState(!isDisclaimerAccepted())
  const [gauges, setGauges] = useState([])
  const [readings, setReadings] = useState({})
  const [medians, setMedians] = useState({})
  const [selected, setSelected] = useState(null)
  const [status, setStatus] = useState(null)
  const [error, setError] = useState(null)
  const [activePoint, setActivePoint] = useState(null)
  const [loading, setLoading] = useState(false)
  const [usingFallback, setUsingFallback] = useState(false)
  const gpsAttempted = useRef(false)

  const loadGaugesFromPoint = useCallback(async (lat, lon) => {
    setLoading(true); setError(null)
    setStatus('Finding gauges from that point...')
    try {
      const [usgsList, tideResult] = await Promise.all([
        selectGaugesFromPoint(lat, lon, NUM_GAUGES).catch((e) => {
          console.warn('USGS query failed:', e); return []
        }),
        fetchTideStations(lat, lon, 0.5, MAX_TIDE_STATIONS),
      ])

      const usgsSlots = Math.max(NUM_GAUGES - tideResult.gauges.length, NUM_GAUGES - MAX_TIDE_STATIONS)
      const usgsKept = usgsList.slice(0, usgsSlots)
      const combined = [...usgsKept, ...tideResult.gauges].slice(0, NUM_GAUGES)
      setGauges(combined)

      if (combined.length === 0) {
        setError('No gauges or tide stations found near that point.')
        setStatus(null); setLoading(false)
        return
      }

      setStatus(`Loading current readings for ${combined.length} gauges...`)
      const usgsSiteNos = usgsKept.map((g) => g.siteNo)
      let r = await getCurrentReadings(usgsSiteNos)
      const missingStream = usgsKept
        .filter((g) => g.siteType === 'stream' && !r[g.siteNo])
        .map((g) => g.siteNo)
      if (missingStream.length) {
        const dv = await Promise.all(missingStream.map((s) => getDailyValueFallback(s)))
        missingStream.forEach((s, i) => { if (dv[i]) r[s] = dv[i] })
      }
      Object.assign(r, tideResult.readings)
      setReadings(r)

      const reclassified = combined.map((g) => {
        if (g.siteType === 'tidal') return g
        return reclassifyByData(g, r[g.siteNo])
      })
      setGauges(reclassified)

      setStatus(null); setLoading(false)
      const meds = {}
      await Promise.all(
        reclassified.filter((g) => g.siteType === 'stream').map(async (g) => {
          const m = await getMedianFlow(g.siteNo)
          if (m != null) meds[g.siteNo] = m
        })
      )
      setMedians(meds)
    } catch (e) {
      setError(e.message || 'Failed to find gauges.'); setLoading(false)
    }
  }, [])

  // After disclaimer dismissed, auto-fire GPS
  useEffect(() => {
    if (showDisclaimer) return
    if (gpsAttempted.current) return
    gpsAttempted.current = true

    if (!navigator.geolocation) {
      setUsingFallback(true)
      setError('Location not supported — showing San Antonio. Tap the map to explore.')
      setActivePoint({ lat: SAN_ANTONIO.lat, lon: SAN_ANTONIO.lon, source: 'fallback' })
      loadGaugesFromPoint(SAN_ANTONIO.lat, SAN_ANTONIO.lon)
      return
    }

    setStatus('Getting your location...')
    setLoading(true)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords
        setActivePoint({ lat: latitude, lon: longitude, source: 'gps' })
        loadGaugesFromPoint(latitude, longitude)
      },
      (err) => {
        console.warn('GPS failed:', err.message)
        setUsingFallback(true)
        setError('Location access denied — showing San Antonio. Tap the map to explore your area.')
        setActivePoint({ lat: SAN_ANTONIO.lat, lon: SAN_ANTONIO.lon, source: 'fallback' })
        loadGaugesFromPoint(SAN_ANTONIO.lat, SAN_ANTONIO.lon)
      },
      { enableHighAccuracy: true, timeout: 15000 }
    )
  }, [showDisclaimer, loadGaugesFromPoint])

  // Manual GPS retry via the button
  const handleUseMyLocation = useCallback(() => {
    if (!navigator.geolocation) {
      setError('Geolocation is not supported by your browser.')
      return
    }
    setStatus('Getting your location...'); setLoading(true)
    setUsingFallback(false)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords
        setActivePoint({ lat: latitude, lon: longitude, source: 'gps' })
        loadGaugesFromPoint(latitude, longitude)
      },
      (err) => { setError(`Location error: ${err.message}`); setLoading(false) },
      { enableHighAccuracy: true, timeout: 15000 }
    )
  }, [loadGaugesFromPoint])

  const handleMapTap = useCallback((lat, lon) => {
    if (!activePoint) return
    if (loading) return
    setActivePoint({ lat, lon, source: 'tap' })
    setUsingFallback(false)
    loadGaugesFromPoint(lat, lon)
  }, [activePoint, loading, loadGaugesFromPoint])

  const markers = useMemo(() => {
    return gauges.map((g) => {
      const reading = readings[g.siteNo]
      const median = medians[g.siteNo]
      let classification
      if (reading?.source === 'noaa') {
        const feet = reading.feet
        if (feet == null) classification = 'no-data'
        else if (feet < 0) classification = 'low'
        else if (feet < 2) classification = 'normal'
        else if (feet < 4) classification = 'high'
        else classification = 'very-high'
      } else if (reading?.kind === 'elevation' || reading?.kind === 'height') {
        classification = classifyHeight(reading?.feet, reading?.sevenDayAvg)
      } else {
        classification = classifyFlow(reading?.cfs, median)
      }
      return { gauge: g, reading, median, classification }
    })
  }, [gauges, readings, medians])

  if (showDisclaimer) {
    return <Disclaimer onAccept={() => setShowDisclaimer(false)} />
  }

  return (
    <div className="app">
      <div className="header">
        <div>
          <h1>📍 Gauges Near Me <span style={{fontSize:10,opacity:0.6}}>v1.0.0</span></h1>
          <div className="sub">
            {gauges.length > 0
              ? `${gauges.length} gauges${activePoint ? ' · tap map to move' : ''}${usingFallback ? ' · San Antonio (GPS denied)' : ''}`
              : 'Loading...'}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn" onClick={handleUseMyLocation} disabled={loading}>
            📍 Use My Location
          </button>
        </div>
      </div>

      <div className="map-wrap">
        <MapContainer
          center={[SAN_ANTONIO.lat, SAN_ANTONIO.lon]}
          zoom={9}
          scrollWheelZoom
          style={{ height: '100%', width: '100%' }}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <FitToBounds gauges={gauges} activePoint={activePoint} />
          <MapClickHandler enabled={!!activePoint} onTap={handleMapTap} />
          {markers.map(({ gauge, reading, classification }) => (
            <Marker
              key={gauge.siteNo}
              position={[gauge.lat, gauge.lon]}
              icon={buildMarkerIcon(gauge, reading, classification)}
              eventHandlers={{
                click: () => setSelected({ gauge, reading, median: medians[gauge.siteNo], classification, mode: 'flow' }),
              }}
            />
          ))}
          {activePoint && (
            <Marker
              position={[activePoint.lat, activePoint.lon]}
              icon={activePointIcon()}
              interactive={false}
            />
          )}
        </MapContainer>

        {status && <div className="status">{status}</div>}
        {error && (
          <div className="status error" onClick={() => setError(null)}>
            ⚠️ {error} (tap to dismiss)
          </div>
        )}

        <div className="legend">
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Flow / level</div>
          {['very-low', 'low', 'normal', 'high', 'very-high'].map((k) => (
            <div className="row" key={k}>
              <div className="swatch" style={{ background: FLOW_COLORS[k] }} />
              <span>{FLOW_LABELS[k]}</span>
            </div>
          ))}
          <div style={{ marginTop: 6, fontSize: 10, color: '#64748b' }}>
            ● stream · ■ lake · ◆ tide (NOAA)
          </div>
        </div>

        {selected && (
          <GaugeDetail
            gauge={selected.gauge}
            reading={selected.reading}
            median={selected.median}
            classification={selected.classification}
            mode={selected.mode}
            onClose={() => setSelected(null)}
          />
        )}
      </div>
    </div>
  )
}
