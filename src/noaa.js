// ===== STREAM GAUGE MAP v1.0.12 =====
// File: src/noaa.js
// NOAA CO-OPS tide station data client.
// Docs: https://api.tidesandcurrents.noaa.gov/api/prod/
// All NOAA endpoints support CORS and require no API key.

const COOPS_API = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter'
const STATIONS_API = 'https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json'

/**
 * Get the list of all NOAA water level stations within a bounding box.
 * Returns: [{ stationId, name, lat, lon, state }]
 *
 * The NOAA stations API returns the full station list (~500 stations nationwide),
 * which is cheap to fetch once. We filter to the bbox client-side.
 */
let stationsCache = null
async function getAllStations() {
  if (stationsCache) return stationsCache
  const url = `${STATIONS_API}?type=waterlevels`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`NOAA stations: HTTP ${res.status}`)
  const data = await res.json()
  stationsCache = (data.stations || []).map((s) => ({
    stationId: s.id,
    name: s.name,
    lat: parseFloat(s.lat),
    lon: parseFloat(s.lng),
    state: s.state,
  }))
  return stationsCache
}

export async function getTideStationsInBBox(west, south, east, north) {
  const all = await getAllStations()
  return all.filter(
    (s) => s.lat >= south && s.lat <= north && s.lon >= west && s.lon <= east
  )
}

/**
 * Fetch current water level (most recent observed reading) for a station.
 * Returns: { feet, time, source: 'noaa' }
 */
export async function getCurrentWaterLevel(stationId) {
  // "latest" product returns the single most recent reading
  const url = `${COOPS_API}?product=water_level&application=streamgauge_map&station=${stationId}&date=latest&datum=MLLW&time_zone=lst_ldt&units=english&format=json`
  const res = await fetch(url)
  if (!res.ok) return null
  const data = await res.json()
  const point = data?.data?.[0]
  if (!point) return null
  const feet = parseFloat(point.v)
  if (isNaN(feet)) return null
  return {
    feet,
    time: point.t,
    source: 'noaa',
  }
}

/**
 * Get the next high tide and next low tide times for a station.
 * Returns: { nextHigh: { time, height }, nextLow: { time, height } }
 */
export async function getNextTides(stationId) {
  // Get predictions for the next 36 hours, hilo-only (just the peaks/troughs)
  const now = new Date()
  const end = new Date(now.getTime() + 36 * 3600 * 1000)
  const fmt = (d) => {
    const y = d.getUTCFullYear()
    const m = String(d.getUTCMonth() + 1).padStart(2, '0')
    const day = String(d.getUTCDate()).padStart(2, '0')
    const hh = String(d.getUTCHours()).padStart(2, '0')
    const mm = String(d.getUTCMinutes()).padStart(2, '0')
    return `${y}${m}${day} ${hh}:${mm}`
  }
  const url = `${COOPS_API}?product=predictions&application=streamgauge_map&station=${stationId}&begin_date=${encodeURIComponent(fmt(now))}&end_date=${encodeURIComponent(fmt(end))}&datum=MLLW&time_zone=lst_ldt&interval=hilo&units=english&format=json`
  const res = await fetch(url)
  if (!res.ok) return { nextHigh: null, nextLow: null }
  const data = await res.json()
  const preds = data?.predictions || []
  let nextHigh = null
  let nextLow = null
  for (const p of preds) {
    const t = new Date(p.t.replace(' ', 'T'))
    if (t < now) continue
    const item = { time: p.t, height: parseFloat(p.v) }
    if (p.type === 'H' && !nextHigh) nextHigh = item
    if (p.type === 'L' && !nextLow) nextLow = item
    if (nextHigh && nextLow) break
  }
  return { nextHigh, nextLow }
}

/**
 * Get 7-day water level history for a station (for the detail chart).
 * Returns array of { time: ISO, feet: number }
 */
export async function get7DayWaterLevels(stationId) {
  const end = new Date()
  const start = new Date(end.getTime() - 7 * 24 * 3600 * 1000)
  const fmt = (d) => {
    const y = d.getUTCFullYear()
    const m = String(d.getUTCMonth() + 1).padStart(2, '0')
    const day = String(d.getUTCDate()).padStart(2, '0')
    return `${y}${m}${day}`
  }
  const url = `${COOPS_API}?product=water_level&application=streamgauge_map&station=${stationId}&begin_date=${fmt(start)}&end_date=${fmt(end)}&datum=MLLW&time_zone=lst_ldt&units=english&format=json`
  const res = await fetch(url)
  if (!res.ok) return []
  const data = await res.json()
  return (data?.data || [])
    .map((p) => ({ time: p.t, feet: parseFloat(p.v) }))
    .filter((p) => !isNaN(p.feet))
}

/**
 * Compute human-readable time-until-next-tide ("2h 14m") and trend.
 */
export function formatTideInfo(currentReading, nextHigh, nextLow) {
  if (!currentReading) return { trend: 'flat', timeText: '' }
  const now = new Date()
  const highMs = nextHigh ? new Date(nextHigh.time.replace(' ', 'T')).getTime() - now.getTime() : Infinity
  const lowMs = nextLow ? new Date(nextLow.time.replace(' ', 'T')).getTime() - now.getTime() : Infinity
  const isRising = highMs > 0 && highMs < lowMs
  const trend = isRising ? 'rising' : 'falling'
  // The "next event" is whichever comes first
  const nextMs = Math.min(highMs, lowMs)
  if (!isFinite(nextMs) || nextMs <= 0) return { trend, timeText: '' }
  const hours = Math.floor(nextMs / 3600000)
  const mins = Math.floor((nextMs % 3600000) / 60000)
  const eventLabel = isRising ? 'high' : 'low'
  const timeText = hours > 0 ? `${eventLabel} in ${hours}h ${mins}m` : `${eventLabel} in ${mins}m`
  return { trend, timeText }
}
