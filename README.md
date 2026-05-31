# Gauges Near Me

Find live USGS water gauges and NOAA tide stations near any point in the United States.

**Live site:** https://joeweeden-gauge.github.io/gauges-near-me/

## How it works

1. Disclaimer shown on first visit each day
2. App requests your GPS location
3. If you allow GPS, the map zooms to your area and shows nearby gauges
4. If you deny GPS or it fails, the app starts at San Antonio, TX
5. Tap anywhere on the map to re-query gauges from that point
6. Tap a marker to see current readings, trend, and 7-day chart

## Marker shapes

- 🔘 **Circle** — stream/river gauge (USGS, shows CFS or feet)
- 🔲 **Square** — lake/reservoir gauge (USGS, shows elevation in feet)
- ◆ **Diamond** — tide station (NOAA, shows current water level + next high/low tide)

## Data sources

- USGS Water Services (free, no API key)
- NOAA CO-OPS tide stations (free, no API key)
- OpenStreetMap base layer

## Tech stack

React + Vite + Leaflet. Hosted on GitHub Pages.
