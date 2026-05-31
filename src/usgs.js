// ===== STREAM GAUGE MAP v1.0.13 =====
// File: src/usgs.js
// Changes from v1.0.12:
//   - Extended DV lookback window for lakes/height to 90 days (was 14)
//   - Stale-data indicator: readings older than 14 days are flagged as 'stale'
//     so the UI can show them differently

const SITE_BASE = 'https://waterservices.usgs.gov/nwis/site/'
const IV_BASE = 'https://waterservices.usgs.gov/nwis/iv/'
const DV_BASE = 'https://waterservices.usgs.gov/nwis/dv/'
const STATS_BASE = 'https://waterservices.usgs.gov/nwis/stat/'

const PARAM_DISCHARGE = '00060'
const PARAM_GAUGE_HEIGHT = '00065'
const PARAM_RESERVOIR_ELEV = '00062'
const PARAM_RESERVOIR_ELEV_NAVD = '62614'

const STALE_THRESHOLD_MS = 14 * 24 * 3600 * 1000 // older than 14 days = "stale"

function parseRDB(text) {
  const lines = text.split('\n').filter((l) => l && !l.startsWith('#'))
  if (lines.length < 2) return []
  const headers = lines[0].split('\t')
  return lines.slice(2).map((line) => {
    const cells = line.split('\t')
    const obj = {}
    headers.forEach((h, i) => { obj[h] = cells[i] })
    return obj
  })
}

export function siteTypeCategory(siteTpCd) {
  if (siteTpCd === 'LK') return 'lake'
  if (siteTpCd === 'ES' || siteTpCd === 'TS') return 'tidal'
  return 'stream'
}

/** Marks readings older than STALE_THRESHOLD_MS with stale=true. */
function markStaleness(reading) {
  if (!reading || !reading.time) return reading
  const t = new Date(typeof reading.time === 'string' ? reading.time.replace(' ', 'T') : reading.time).getTime()
  const ageMs = Date.now() - t
  if (ageMs > STALE_THRESHOLD_MS) reading.stale = true
  return reading
}

export async function getSitesInHUC(huc, paramCd = PARAM_DISCHARGE) {
  const url = `${SITE_BASE}?format=rdb&huc=${huc}&parameterCd=${paramCd}&siteType=ST&siteStatus=active&hasDataTypeCd=iv`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`USGS site service: HTTP ${res.status}`)
  const text = await res.text()
  return parseRDB(text)
    .filter((r) => r.dec_lat_va && r.dec_long_va && r.site_no)
    .map((r) => ({
      siteNo: r.site_no, name: r.station_nm,
      lat: parseFloat(r.dec_lat_va), lon: parseFloat(r.dec_long_va),
      huc: r.huc_cd,
      drainageArea: r.drain_area_va ? parseFloat(r.drain_area_va) : null,
      altitude: r.alt_va ? parseFloat(r.alt_va) : null,
      siteType: 'stream',
    }))
}

export async function getCurrentReadings(siteNos) {
  if (siteNos.length === 0) return {}
  const result = {}
  const chunks = []
  for (let i = 0; i < siteNos.length; i += 100) chunks.push(siteNos.slice(i, i + 100))

  // Pass 1: IV (last 6 hours of real-time data)
  for (const chunk of chunks) {
    const params = [PARAM_DISCHARGE, PARAM_RESERVOIR_ELEV, PARAM_RESERVOIR_ELEV_NAVD, PARAM_GAUGE_HEIGHT].join(',')
    const url = `${IV_BASE}?format=json&sites=${chunk.join(',')}&parameterCd=${params}&period=PT6H`
    const res = await fetch(url).catch(() => null)
    if (!res || !res.ok) continue
    const data = await res.json().catch(() => null)
    if (!data) continue
    for (const ts of data.value?.timeSeries || []) {
      const siteNo = ts.sourceInfo?.siteCode?.[0]?.value
      const paramCd = ts.variable?.variableCode?.[0]?.value
      const values = ts.values?.[0]?.value || []
      if (!siteNo || values.length === 0) continue
      const numeric = values
        .map((v) => ({ t: new Date(v.dateTime).getTime(), v: parseFloat(v.value) }))
        .filter((p) => !isNaN(p.v) && p.v > -999999)
      if (numeric.length === 0) continue
      const last = numeric[numeric.length - 1]
      const reading = last.v
      const midpoint = numeric.find((p) => p.t >= last.t - 3 * 3600 * 1000) || numeric[0]
      const delta = reading - midpoint.v
      let trend = 'flat'
      const isElev = paramCd === PARAM_RESERVOIR_ELEV || paramCd === PARAM_RESERVOIR_ELEV_NAVD
      const isHeight = paramCd === PARAM_GAUGE_HEIGHT
      const isDischarge = paramCd === PARAM_DISCHARGE
      const threshold = isElev ? Math.max(0.05, midpoint.v * 0.001)
                       : isHeight ? Math.max(0.1, midpoint.v * 0.05)
                       : Math.max(5, midpoint.v * 0.05)
      if (delta > threshold) trend = 'rising'
      else if (delta < -threshold) trend = 'falling'
      const baseReading = { time: new Date(last.t).toISOString(), trend, delta, source: 'iv' }
      if (isDischarge) {
        if (!result[siteNo] || result[siteNo].kind === 'height') {
          result[siteNo] = { ...baseReading, cfs: reading, kind: 'discharge' }
        }
      } else if (isElev) {
        if (!result[siteNo] || result[siteNo].kind === 'height') {
          result[siteNo] = { ...baseReading, feet: reading, kind: 'elevation' }
        }
      } else if (isHeight) {
        if (!result[siteNo]) {
          result[siteNo] = { ...baseReading, feet: reading, kind: 'height' }
        }
      }
    }
  }

  // Pass 2: DV — 90 days back (was 14) to catch sparse-reporting lakes
  const stillMissing = siteNos.filter((s) => !result[s])
  if (stillMissing.length > 0) {
    for (let i = 0; i < stillMissing.length; i += 100) {
      const chunk = stillMissing.slice(i, i + 100)
      const end = new Date()
      const start = new Date(end.getTime() - 90 * 24 * 3600 * 1000)
      const params = [PARAM_RESERVOIR_ELEV, PARAM_RESERVOIR_ELEV_NAVD, PARAM_GAUGE_HEIGHT, PARAM_DISCHARGE].join(',')
      const url = `${DV_BASE}?format=json&sites=${chunk.join(',')}&parameterCd=${params}&startDT=${start.toISOString().slice(0, 10)}&endDT=${end.toISOString().slice(0, 10)}`
      const res = await fetch(url).catch(() => null)
      if (!res || !res.ok) continue
      const data = await res.json().catch(() => null)
      if (!data) continue
      for (const ts of data.value?.timeSeries || []) {
        const siteNo = ts.sourceInfo?.siteCode?.[0]?.value
        const paramCd = ts.variable?.variableCode?.[0]?.value
        const values = (ts.values?.[0]?.value || [])
          .map((v) => ({ t: v.dateTime, v: parseFloat(v.value) }))
          .filter((p) => !isNaN(p.v) && p.v > -999999)
        if (!siteNo || values.length === 0) continue
        const last = values[values.length - 1]
        const isElev = paramCd === PARAM_RESERVOIR_ELEV || paramCd === PARAM_RESERVOIR_ELEV_NAVD
        const isHeight = paramCd === PARAM_GAUGE_HEIGHT
        const isDischarge = paramCd === PARAM_DISCHARGE
        const baseReading = { time: last.t, trend: 'flat', delta: null, source: 'dv' }
        if (isDischarge) {
          if (!result[siteNo]) result[siteNo] = { ...baseReading, cfs: last.v, kind: 'discharge' }
        } else if (isElev) {
          if (!result[siteNo] || result[siteNo].kind === 'height') {
            result[siteNo] = { ...baseReading, feet: last.v, kind: 'elevation' }
          }
        } else if (isHeight) {
          if (!result[siteNo]) result[siteNo] = { ...baseReading, feet: last.v, kind: 'height' }
        }
      }
    }
  }

  // Mark stale readings (older than 14 days)
  for (const siteNo of Object.keys(result)) {
    markStaleness(result[siteNo])
  }
  return result
}

export async function getDailyValueFallback(siteNo) {
  try {
    const end = new Date()
    const start = new Date(end.getTime() - 30 * 24 * 3600 * 1000)
    const url = `${DV_BASE}?format=json&sites=${siteNo}&parameterCd=${PARAM_DISCHARGE}&startDT=${start.toISOString().slice(0, 10)}&endDT=${end.toISOString().slice(0, 10)}`
    const res = await fetch(url)
    if (!res.ok) return null
    const data = await res.json()
    const ts = data.value?.timeSeries?.[0]
    if (!ts) return null
    const values = (ts.values?.[0]?.value || [])
      .map((v) => ({ t: v.dateTime, cfs: parseFloat(v.value) }))
      .filter((p) => !isNaN(p.cfs) && p.cfs > -999999)
    if (values.length === 0) return null
    const last = values[values.length - 1]
    const result = { cfs: last.cfs, time: last.t, trend: 'flat', delta: null, source: 'dv', kind: 'discharge' }
    return markStaleness(result)
  } catch { return null }
}

export async function getHeightReading(siteNo) {
  try {
    const url = `${IV_BASE}?format=json&sites=${siteNo}&parameterCd=${PARAM_GAUGE_HEIGHT}&period=P7D`
    const res = await fetch(url)
    if (!res.ok) return null
    const data = await res.json()
    const ts = data.value?.timeSeries?.[0]
    if (!ts) return null
    const values = (ts.values?.[0]?.value || [])
      .map((v) => ({ t: new Date(v.dateTime).getTime(), v: parseFloat(v.value) }))
      .filter((p) => !isNaN(p.v) && p.v > -999)
    if (values.length === 0) return null
    const last = values[values.length - 1]
    const feet = last.v
    const midpoint = values.find((p) => p.t >= last.t - 3 * 3600 * 1000) || values[0]
    const delta = feet - midpoint.v
    let trend = 'flat'
    const threshold = Math.max(0.1, midpoint.v * 0.05)
    if (delta > threshold) trend = 'rising'
    else if (delta < -threshold) trend = 'falling'
    const sevenDayAvg = values.reduce((sum, p) => sum + p.v, 0) / values.length
    const result = { feet, time: new Date(last.t).toISOString(), trend, delta, source: 'height', kind: 'height', sevenDayAvg }
    return markStaleness(result)
  } catch { return null }
}

export async function get7DayHistory(siteNo) {
  try {
    const url = `${IV_BASE}?format=json&sites=${siteNo}&parameterCd=${PARAM_DISCHARGE}&period=P7D`
    const res = await fetch(url)
    if (res.ok) {
      const data = await res.json()
      const ts = data.value?.timeSeries?.[0]
      if (ts) {
        const points = (ts.values?.[0]?.value || [])
          .map((v) => ({ time: v.dateTime, cfs: parseFloat(v.value) }))
          .filter((p) => !isNaN(p.cfs) && p.cfs > -999999)
        if (points.length > 0) return points
      }
    }
  } catch {}
  return []
}

export async function get7DayHistoryHeight(siteNo) {
  // Try IV first (current data)
  for (const paramCd of [PARAM_GAUGE_HEIGHT, PARAM_RESERVOIR_ELEV, PARAM_RESERVOIR_ELEV_NAVD]) {
    try {
      const url = `${IV_BASE}?format=json&sites=${siteNo}&parameterCd=${paramCd}&period=P7D`
      const res = await fetch(url)
      if (!res.ok) continue
      const data = await res.json()
      const ts = data.value?.timeSeries?.[0]
      if (!ts) continue
      const points = (ts.values?.[0]?.value || [])
        .map((v) => ({ time: v.dateTime, feet: parseFloat(v.value) }))
        .filter((p) => !isNaN(p.feet) && p.feet > -999)
      if (points.length > 0) return points
    } catch {}
  }
  // DV fallback - last 30 days, returns last 7 days worth of data points
  for (const paramCd of [PARAM_RESERVOIR_ELEV, PARAM_RESERVOIR_ELEV_NAVD, PARAM_GAUGE_HEIGHT]) {
    try {
      const end = new Date()
      const start = new Date(end.getTime() - 30 * 24 * 3600 * 1000)
      const url = `${DV_BASE}?format=json&sites=${siteNo}&parameterCd=${paramCd}&startDT=${start.toISOString().slice(0, 10)}&endDT=${end.toISOString().slice(0, 10)}`
      const res = await fetch(url)
      if (!res.ok) continue
      const data = await res.json()
      const ts = data.value?.timeSeries?.[0]
      if (!ts) continue
      const points = (ts.values?.[0]?.value || [])
        .map((v) => ({ time: v.dateTime, feet: parseFloat(v.value) }))
        .filter((p) => !isNaN(p.feet) && p.feet > -999)
      if (points.length > 0) return points
    } catch {}
  }
  return []
}

export async function getMedianFlow(siteNo) {
  try {
    const url = `${STATS_BASE}?format=rdb&sites=${siteNo}&statReportType=daily&statTypeCd=median&parameterCd=${PARAM_DISCHARGE}`
    const res = await fetch(url)
    if (!res.ok) return null
    const text = await res.text()
    const rows = parseRDB(text)
    if (rows.length === 0) return null
    const today = new Date()
    const m = today.getMonth() + 1
    const d = today.getDate()
    const todayRow = rows.find((r) => parseInt(r.month_nu) === m && parseInt(r.day_nu) === d)
    if (todayRow && todayRow.p50_va) return parseFloat(todayRow.p50_va)
    const all = rows.map((r) => parseFloat(r.p50_va)).filter((n) => !isNaN(n))
    if (all.length === 0) return null
    return all.reduce((a, b) => a + b, 0) / all.length
  } catch { return null }
}

export function classifyFlow(cfs, median) {
  if (cfs == null || isNaN(cfs)) return 'no-data'
  if (median == null) {
    if (cfs < 10) return 'very-low'
    if (cfs < 100) return 'low'
    if (cfs < 1000) return 'normal'
    if (cfs < 5000) return 'high'
    return 'very-high'
  }
  const ratio = cfs / Math.max(median, 0.1)
  if (ratio < 0.25) return 'very-low'
  if (ratio < 0.75) return 'low'
  if (ratio < 1.5) return 'normal'
  if (ratio < 4) return 'high'
  return 'very-high'
}

export function classifyHeight(currentFt, sevenDayAvgFt) {
  if (currentFt == null || isNaN(currentFt)) return 'no-data'
  if (sevenDayAvgFt == null || isNaN(sevenDayAvgFt)) return 'normal'
  const delta = currentFt - sevenDayAvgFt
  if (delta < -1.5) return 'very-low'
  if (delta < -0.5) return 'low'
  if (delta < 0.5) return 'normal'
  if (delta < 2.0) return 'high'
  return 'very-high'
}

export const FLOW_COLORS = {
  'no-data': '#94a3b8',
  'very-low': '#dc2626',
  'low': '#f97316',
  'normal': '#16a34a',
  'high': '#0ea5e9',
  'very-high': '#7c3aed',
  'stale': '#9ca3af', // muted gray for stale readings
}

export const FLOW_LABELS = {
  'no-data': 'No data',
  'very-low': 'Very low',
  'low': 'Below normal',
  'normal': 'Normal',
  'high': 'Above normal',
  'very-high': 'High / flood',
  'stale': 'Stale data',
}

function distKm(lat1, lon1, lat2, lon2) {
  const R = 6371
  const toRad = (d) => (d * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLon = toRad(lon2 - lon1)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
  return R * 2 * Math.asin(Math.sqrt(a))
}

function regionalUpstreamVector(huc2) {
  const map = {
    '01': [0.3, -1.0], '02': [0.3, -1.0], '03': [1.0, 0.3], '04': [-0.7, 0.7],
    '05': [0.7, 0.7], '06': [1.0, 0.3], '07': [1.0, 0.3], '08': [1.0, 0.3],
    '09': [1.0, 0.3], '10': [0.5, -1.0], '11': [0.5, -1.0], '12': [1.0, -0.3],
    '13': [0.3, -1.0], '14': [1.0, -0.5], '15': [0.5, -1.0], '16': [1.0, 0.0],
    '17': [0.5, 1.0], '18': [0.5, 1.0],
  }
  const vec = map[huc2] || [1.0, 0.0]
  const mag = Math.hypot(vec[0], vec[1])
  return [vec[0] / mag, vec[1] / mag]
}

async function getCombinedSitesInHUC(huc) {
  try {
    const [discharge, height] = await Promise.all([
      getSitesInHUC(huc, PARAM_DISCHARGE).catch(() => []),
      getSitesInHUC(huc, PARAM_GAUGE_HEIGHT).catch(() => []),
    ])
    const dischargeSet = new Set(discharge.map((s) => s.siteNo))
    const merged = discharge.map((s) => ({ ...s, reportsDischarge: true }))
    for (const s of height) {
      if (!dischargeSet.has(s.siteNo)) {
        merged.push({ ...s, reportsDischarge: false, reportsHeight: true })
      } else {
        const existing = merged.find((m) => m.siteNo === s.siteNo)
        if (existing) existing.reportsHeight = true
      }
    }
    return merged
  } catch (e) { console.warn(`Combined HUC fetch failed for ${huc}:`, e); return [] }
}

export async function selectUpstreamGauges(reference, n = 7) {
  const huc8 = (reference.huc || '').slice(0, 8)
  const huc6 = huc8.slice(0, 6)
  const huc4 = huc8.slice(0, 4)
  const tried = new Set()
  let candidates = []
  for (const huc of [huc8, huc6, huc4].filter((h) => h && h.length >= 4)) {
    if (tried.has(huc)) continue
    tried.add(huc)
    try {
      const sites = await getSitesInHUC(huc)
      const have = new Set(candidates.map((s) => s.siteNo))
      for (const s of sites) if (!have.has(s.siteNo)) candidates.push(s)
    } catch (e) { console.warn(`HUC ${huc} fetch failed:`, e) }
    if (candidates.length >= n * 4) break
  }
  candidates = candidates.filter((c) => c.siteNo !== reference.siteNo)
  const refDA = reference.drainageArea
  const refAlt = reference.altitude
  const scored = candidates.map((c) => {
    const d = distKm(reference.lat, reference.lon, c.lat, c.lon)
    let upstreamScore = 0
    if (refDA && c.drainageArea) { if (c.drainageArea < refDA) upstreamScore += 50; else upstreamScore -= 20 }
    if (refAlt && c.altitude) { if (c.altitude > refAlt) upstreamScore += 30; else upstreamScore -= 10 }
    if (c.huc && c.huc.startsWith(huc8)) upstreamScore += 20
    const distPenalty = d * 0.5
    return { site: c, distKm: d, score: upstreamScore - distPenalty }
  })
  scored.sort((a, b) => b.score - a.score)
  const within = scored.filter((s) => s.distKm < 200)
  const top = (within.length >= n ? within : scored).slice(0, n).map((s) => s.site)
  return top
}

export async function selectUpstreamGaugesIncludingHeightOnly(reference, n = 7) {
  const huc8 = (reference.huc || '').slice(0, 8)
  const huc6 = huc8.slice(0, 6)
  const huc4 = huc8.slice(0, 4)
  const tried = new Set()
  let candidates = []
  for (const huc of [huc8, huc6, huc4].filter((h) => h && h.length >= 4)) {
    if (tried.has(huc)) continue
    tried.add(huc)
    const sites = await getCombinedSitesInHUC(huc)
    const have = new Set(candidates.map((s) => s.siteNo))
    for (const s of sites) if (!have.has(s.siteNo)) candidates.push(s)
    if (candidates.length >= n * 4) break
  }
  candidates = candidates.filter((c) => c.siteNo !== reference.siteNo)
  const refDA = reference.drainageArea
  const refAlt = reference.altitude
  const scored = candidates.map((c) => {
    const d = distKm(reference.lat, reference.lon, c.lat, c.lon)
    let score = 0
    if (refDA && c.drainageArea) { if (c.drainageArea < refDA) score += 50; else score -= 20 }
    if (refAlt && c.altitude) { if (c.altitude > refAlt) score += 30; else score -= 10 }
    if (c.huc && c.huc.startsWith(huc8)) score += 20
    if (c.reportsDischarge) score += 10
    const distPenalty = d * 0.5
    return { site: c, distKm: d, score: score - distPenalty }
  })
  scored.sort((a, b) => b.score - a.score)
  const within = scored.filter((s) => s.distKm < 200)
  return (within.length >= n ? within : scored).slice(0, n).map((s) => s.site)
}

async function discoverSitesInBBox(lat, lon, halfSize) {
  const round = (x) => Math.round(x * 10000) / 10000
  const west = round(lon - halfSize)
  const south = round(lat - halfSize)
  const east = round(lon + halfSize)
  const north = round(lat + halfSize)
  const bbox = `${west},${south},${east},${north}`
  const types = ['ST', 'LK', 'ES', 'TS']
  const queries = types.map((t) =>
    `${SITE_BASE}?format=rdb&bBox=${bbox}&siteType=${t}&siteStatus=active&siteOutput=expanded`
  )
  const results = await Promise.all(queries.map(async (url) => {
    try {
      const res = await fetch(url)
      if (!res.ok) return []
      const text = await res.text()
      return parseRDB(text)
        .filter((r) => r.dec_lat_va && r.dec_long_va && r.site_no)
        .map((r) => ({
          siteNo: r.site_no, name: r.station_nm,
          lat: parseFloat(r.dec_lat_va), lon: parseFloat(r.dec_long_va),
          huc: r.huc_cd,
          drainageArea: r.drain_area_va ? parseFloat(r.drain_area_va) : null,
          altitude: r.alt_va ? parseFloat(r.alt_va) : null,
          siteTpCd: r.site_tp_cd,
          siteType: siteTypeCategory(r.site_tp_cd),
        }))
    } catch { return [] }
  }))
  const merged = []
  const seen = new Set()
  for (const list of results) {
    for (const s of list) {
      if (!seen.has(s.siteNo)) { seen.add(s.siteNo); merged.push(s) }
    }
  }
  return merged
}

function reclassifyByData(site, reading) {
  if (!reading) return site
  if (reading.kind === 'elevation') return { ...site, siteType: 'lake' }
  return site
}

export async function selectGaugesFromPoint(lat, lon, n = 8) {
  let sites = []
  const bboxSizes = [0.25, 0.5, 1.0]
  for (const halfSize of bboxSizes) {
    sites = await discoverSitesInBBox(lat, lon, halfSize)
    if (sites.length > 0) break
  }
  if (sites.length === 0) {
    throw new Error('No active USGS gauges found within ~110 km of that point.')
  }
  const annotated = sites.map((s) => ({ ...s, distKm: distKm(lat, lon, s.lat, s.lon) }))
  annotated.sort((a, b) => a.distKm - b.distKm)
  const streams = annotated.filter((s) => s.siteType === 'stream')
  const lakes = annotated.filter((s) => s.siteType === 'lake')
  const nearestStream = streams[0]
  const huc2 = (nearestStream?.huc || '').slice(0, 2)
  const upstreamVec = regionalUpstreamVector(huc2)
  function isUpstreamDir(g) {
    if (!nearestStream) return true
    const dLat = g.lat - lat
    const dLon = g.lon - lon
    const mag = Math.hypot(dLat, dLon)
    if (mag < 0.001) return true
    const dot = (dLat / mag) * upstreamVec[0] + (dLon / mag) * upstreamVec[1]
    return dot > -0.2
  }
  function smallerDrainage(g) {
    const refDA = nearestStream?.drainageArea
    if (refDA != null && g.drainageArea != null) return g.drainageArea < refDA
    return true
  }
  const tier1 = streams.filter((g) => isUpstreamDir(g) && smallerDrainage(g))
  const tier1Set = new Set(tier1.map((g) => g.siteNo))
  const tier2 = streams.filter((g) => !tier1Set.has(g.siteNo) && (isUpstreamDir(g) || smallerDrainage(g)))
  const tier2Set = new Set([...tier1Set, ...tier2.map((g) => g.siteNo)])
  const tier3 = streams.filter((g) => !tier2Set.has(g.siteNo))
  const result = []
  const seen = new Set()
  const push = (g) => {
    if (!g || seen.has(g.siteNo)) return false
    seen.add(g.siteNo); result.push(g); return true
  }
  const lakesNearby = lakes.slice(0, 2)
  const streamSlotsFirstPass = Math.max(3, n - lakesNearby.length)
  for (const g of tier1) { if (result.length >= streamSlotsFirstPass) break; push(g) }
  for (const g of lakesNearby) push(g)
  for (const g of tier2) { if (result.length >= n) break; push(g) }
  for (const g of tier1) { if (result.length >= n) break; push(g) }
  for (const g of tier3) { if (result.length >= n) break; push(g) }
  return result.slice(0, n)
}

export { reclassifyByData }

export async function selectUpstreamFromLocation(lat, lon, n = 8) {
  return selectGaugesFromPoint(lat, lon, n)
}
