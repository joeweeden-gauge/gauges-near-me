// ===== GAUGES NEAR ME v1.0.0 =====
// File: src/Disclaimer.jsx
// Full-screen disclaimer overlay. Dismissed by button click, stores today's date
// in localStorage so it only shows once per day.

const STORAGE_KEY = 'gauges-near-me-disclaimer-accepted'

/** Returns true if disclaimer was already accepted today. */
export function isDisclaimerAccepted() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (!stored) return false
    return stored === new Date().toDateString()
  } catch {
    // localStorage blocked (e.g. private browsing) — always show disclaimer
    return false
  }
}

/** Marks disclaimer as accepted for today. */
function acceptDisclaimer() {
  try {
    localStorage.setItem(STORAGE_KEY, new Date().toDateString())
  } catch {
    // localStorage blocked — disclaimer will show again next visit
  }
}

export default function Disclaimer({ onAccept }) {
  const handleAccept = () => {
    acceptDisclaimer()
    onAccept()
  }

  return (
    <div className="disclaimer-overlay">
      <div className="disclaimer-card">
        <h2>Important Safety Disclaimer</h2>

        <p>
          This tool displays real-time data from USGS (U.S. Geological Survey)
          water monitoring stations and NOAA (National Oceanic and Atmospheric
          Administration) tide stations. While we strive to display accurate
          information, data may be delayed, incomplete, or temporarily unavailable.
        </p>

        <p>
          Always verify current conditions through official sources before
          entering any body of water. River, lake, and tidal conditions can
          change rapidly and without warning.
        </p>

        <p>
          Flood stage indicators and tide predictions are for reference only
          and do not constitute official warnings. For official warnings contact
          the National Weather Service at <a href="https://weather.gov" target="_blank" rel="noopener noreferrer">weather.gov</a>.
        </p>

        <p>
          By using this tool you acknowledge that the creators are not responsible
          for any injury, loss, or damage resulting from reliance on this data.
          Use at your own risk.
        </p>

        <button className="disclaimer-btn" onClick={handleAccept}>
          I Understand — Show Water Gauges
        </button>
      </div>
    </div>
  )
}
