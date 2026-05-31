// ===== STREAM GAUGE MAP v1.0.13 =====
// File: src/GaugeDetail.jsx
// Changes from v1.0.12:
//   - Y-axis on charts now auto-scales to actual data range (no more flat lines on lake charts)
//   - When reading.stale is true, shows prominent stale-data warning with the date

import { useEffect, useState } from 'react'
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts'
import { get7DayHistory, get7DayHistoryHeight, FLOW_COLORS, FLOW_LABELS } from './usgs'
import { get7DayWaterLevels } from './noaa'

function fmtTideTime(tString) {
  if (!tString) return '—'
  const d = new Date(tString.replace(' ', 'T'))
  return d.toLocaleString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit'
  })
}

function fmtDate(tString) {
  if (!tString) return '—'
  const d = new Date(typeof tString === 'string' ? tString.replace(' ', 'T') : tString)
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

export default function GaugeDetail({ gauge, reading, median, classification, mode, onClose }) {
  const [history, setHistory] = useState(null)
  const [historyError, setHistoryError] = useState(null)

  const isNOAA = reading?.source === 'noaa' || gauge?.siteType === 'tidal'
  const isHeight = isNOAA || mode === 'height' || reading?.kind === 'elevation' || reading?.kind === 'height' || reading?.source === 'height'
  const isStale = reading?.stale === true
  const unit = isHeight ? 'ft' : 'cfs'
  const value = isHeight ? reading?.feet : reading?.cfs
  const dataKey = isHeight ? 'feet' : 'cfs'
  const markerColor = isStale ? FLOW_COLORS['stale'] : (FLOW_COLORS[classification] || FLOW_COLORS['no-data'])
  const classLabel = isStale ? 'Stale data' : (isNOAA ? 'NOAA tide station' : (FLOW_LABELS[classification] || 'No data'))

  useEffect(() => {
    let cancelled = false
    setHistory(null); setHistoryError(null)
    const fetcher = isNOAA
      ? () => get7DayWaterLevels(gauge.stationId)
      : isHeight
        ? () => get7DayHistoryHeight(gauge.siteNo)
        : () => get7DayHistory(gauge.siteNo)
    fetcher()
      .then((data) => {
        if (cancelled) return
        const step = Math.max(1, Math.floor(data.length / 150))
        const sampled = data.filter((_, i) => i % step === 0 || i === data.length - 1)
        setHistory(sampled)
      })
      .catch((e) => { if (!cancelled) setHistoryError(e.message || 'History fetch failed') })
    return () => { cancelled = true }
  }, [gauge.siteNo, gauge.stationId, isHeight, isNOAA])

  const trendIcon =
    reading?.source === 'dv' ? '◷' :
    reading?.trend === 'rising' ? '▲' :
    reading?.trend === 'falling' ? '▼' : '●'
  const trendClass =
    reading?.trend === 'rising' ? 'trend-up' :
    reading?.trend === 'falling' ? 'trend-down' : 'trend-flat'
  const trendLabel =
    reading?.source === 'dv' ? 'Daily value' :
    reading?.trend === 'rising' ? (isNOAA ? 'Flooding' : 'Rising') :
    reading?.trend === 'falling' ? (isNOAA ? 'Ebbing' : 'Falling') : 'Steady'

  const lastUpdated = reading?.time
    ? new Date(typeof reading.time === 'string' ? reading.time.replace(' ', 'T') : reading.time).toLocaleString(undefined, {
        month: 'short', day: 'numeric', year: isStale ? 'numeric' : undefined,
        hour: 'numeric', minute: '2-digit',
      })
    : '—'

  // Compute Y-axis domain for the chart so lake charts aren't flat
  // Pad by 5% of range or 0.2 ft, whichever is larger, for visibility
  let yDomain = ['auto', 'auto']
  if (history && history.length > 0) {
    const values = history.map((p) => isHeight ? p.feet : p.cfs).filter((v) => !isNaN(v))
    if (values.length > 0) {
      const min = Math.min(...values)
      const max = Math.max(...values)
      const range = max - min
      const pad = isHeight ? Math.max(0.2, range * 0.1) : Math.max(1, range * 0.1)
      yDomain = [min - pad, max + pad]
    }
  }

  return (
    <div className="detail">
      <div className="detail-header">
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2>{gauge.name}</h2>
          <div className="id">{isNOAA ? `NOAA ${gauge.stationId}` : `USGS ${gauge.siteNo}`}</div>
        </div>
        <button className="detail-close" onClick={onClose} aria-label="Close">×</button>
      </div>

      <div className="detail-body">
        {isStale && (
          <div style={{
            background: '#fef3c7', border: '1px solid #f59e0b',
            color: '#78350f', padding: '8px 12px', borderRadius: 8,
            fontSize: 12, marginBottom: 12,
          }}>
            ⚠️ <strong>Stale data.</strong> Last reading was {fmtDate(reading.time)} — over 2 weeks old.
            This gauge may no longer be reporting. Check USGS link below for latest status.
          </div>
        )}

        <div className="metric-grid">
          <div className="metric" style={{ borderColor: markerColor }}>
            <div className="label">{isNOAA ? 'Water level' : isHeight ? 'Gauge height' : 'Discharge'}</div>
            <div className="value">
              {value != null ? (value >= 100 ? Math.round(value).toLocaleString() : value.toFixed(2)) : '—'}{' '}
              <span style={{ fontSize: 12, fontWeight: 500, color: '#64748b' }}>
                {unit}{isNOAA ? ' MLLW' : ''}
              </span>
            </div>
            <div className="sub" style={{ color: markerColor, fontWeight: 600 }}>{classLabel}</div>
          </div>

          <div className="metric">
            <div className="label">Trend</div>
            <div className={`value ${trendClass}`}>{trendIcon} {trendLabel}</div>
            {reading?.delta != null && (
              <div className="sub">
                {reading.delta > 0 ? '+' : ''}{reading.delta.toFixed(2)} {unit}
              </div>
            )}
          </div>

          {isNOAA && reading?.nextHigh && (
            <div className="metric">
              <div className="label">Next high tide</div>
              <div className="value" style={{ fontSize: 14 }}>{fmtTideTime(reading.nextHigh.time)}</div>
              <div className="sub">{reading.nextHigh.height?.toFixed(2)} ft</div>
            </div>
          )}

          {isNOAA && reading?.nextLow && (
            <div className="metric">
              <div className="label">Next low tide</div>
              <div className="value" style={{ fontSize: 14 }}>{fmtTideTime(reading.nextLow.time)}</div>
              <div className="sub">{reading.nextLow.height?.toFixed(2)} ft</div>
            </div>
          )}

          {!isNOAA && isHeight && reading?.sevenDayAvg != null && (
            <div className="metric">
              <div className="label">7-day avg height</div>
              <div className="value">
                {reading.sevenDayAvg.toFixed(1)}
                <span style={{ fontSize: 12, fontWeight: 500, color: '#64748b' }}> ft</span>
              </div>
            </div>
          )}

          {!isNOAA && !isHeight && median != null && (
            <div className="metric">
              <div className="label">Today's median</div>
              <div className="value">
                {median >= 100 ? Math.round(median).toLocaleString() : median.toFixed(1)}
                <span style={{ fontSize: 12, fontWeight: 500, color: '#64748b' }}> cfs</span>
              </div>
            </div>
          )}

          {!isNOAA && gauge.drainageArea != null && (
            <div className="metric">
              <div className="label">Drainage area</div>
              <div className="value">
                {gauge.drainageArea.toLocaleString()}
                <span style={{ fontSize: 12, fontWeight: 500, color: '#64748b' }}> mi²</span>
              </div>
            </div>
          )}
        </div>

        <div className="chart-title">Last 7 days</div>
        {history === null && !historyError && (
          <div style={{ height: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}>
            Loading chart...
          </div>
        )}
        {historyError && (
          <div style={{ color: '#dc2626', fontSize: 12 }}>{historyError}</div>
        )}
        {history && history.length > 0 && (
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={history} margin={{ top: 5, right: 10, left: -10, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis
                dataKey="time"
                tickFormatter={(t) => {
                  const d = new Date(typeof t === 'string' ? t.replace(' ', 'T') : t)
                  return `${d.getMonth() + 1}/${d.getDate()}`
                }}
                tick={{ fontSize: 10 }} interval="preserveStartEnd" minTickGap={40}
              />
              <YAxis
                tick={{ fontSize: 10 }} width={55}
                domain={yDomain}
                tickFormatter={(v) => {
                  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`
                  if (isHeight) return v.toFixed(1)
                  return v.toString()
                }}
              />
              <Tooltip
                labelFormatter={(t) => new Date(typeof t === 'string' ? t.replace(' ', 'T') : t).toLocaleString(undefined, {
                  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
                })}
                formatter={(v) => [
                  isHeight ? `${v.toFixed(2)} ft` : `${Math.round(v).toLocaleString()} cfs`,
                  isNOAA ? 'Water level' : isHeight ? 'Gauge height' : 'Discharge',
                ]}
              />
              {isHeight && reading?.sevenDayAvg != null && !isNOAA && (
                <ReferenceLine y={reading.sevenDayAvg} stroke="#94a3b8" strokeDasharray="4 4"
                  label={{ value: '7-day avg', fontSize: 10, fill: '#64748b', position: 'right' }} />
              )}
              {!isHeight && median != null && (
                <ReferenceLine y={median} stroke="#94a3b8" strokeDasharray="4 4"
                  label={{ value: 'Median', fontSize: 10, fill: '#64748b', position: 'right' }} />
              )}
              <Line type="monotone" dataKey={dataKey} stroke={markerColor} strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        )}
        {history && history.length === 0 && !historyError && (
          <div style={{ color: '#94a3b8', fontSize: 12 }}>No 7-day data available.</div>
        )}

        <div style={{ marginTop: 10, fontSize: 11, color: '#64748b' }}>
          Last reading: {lastUpdated}
        </div>

        <a className="usgs-link"
          href={isNOAA
            ? `https://tidesandcurrents.noaa.gov/stationhome.html?id=${gauge.stationId}`
            : `https://waterdata.usgs.gov/monitoring-location/${gauge.siteNo}/`}
          target="_blank" rel="noopener noreferrer">
          View full data on {isNOAA ? 'NOAA' : 'USGS'} →
        </a>
      </div>
    </div>
  )
}
