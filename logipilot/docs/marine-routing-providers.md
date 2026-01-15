Marine Routing Providers (SEA) — How to get a realistic polyline

Overview
The app supports an external marine routing provider (e.g., VISIR-2 or WeatherRoutingTool (WRT)) via a normalized proxy at /api/sea/route. When configured, the SEA leg in route candidates will use the provider’s polyline and ETA/fuel/distance instead of a great-circle.

Two recommended ways to get a provider:
1) Self-host an open-source solver (recommended for development/PoC)
   - VISIR-2 (CMCC Foundation)
     - Docs: https://cmcc-foundation.github.io/visir2-docu/
     - Source/Info: search for “VISIR-2 marine routing” or use the docs above
     - You’ll run a service that, given origin/destination/optional departure time, returns an optimal track (weather-aware when backed by meteodata).
   - 52°North WeatherRoutingTool (WRT)
     - GitHub: https://github.com/52North/WeatherRoutingTool
     - WRT provides route optimization for marine travel using weather and vessel data.
     - For a PoC, you can deploy WRT (or a thin wrapper around it) so it exposes a simple REST /route endpoint.

   Provider endpoint contract expected by this app:
   GET /route?origin=lon,lat&destination=lon,lat&departure=ISO8601&vessel_class=panamax&key=...
   Response JSON:
   {
     "distance_km": number,
     "duration_hrs": number,
     "fuel_kg": number,            // optional
     "geometry": { "type": "LineString", "coordinates": [[lon,lat], ...] }
   }

   Notes:
   - If your upstream returns a Feature or a raw coordinate array, the local proxy will normalize it to a LineString.
   - If names differ (distanceKm, durationHrs, duration_sec), the proxy adapts them as well.

2) Use a managed/hosted solver (if you have access)
   - Some research groups or partners provide hosted VISIR/WRT instances.
   - If you have a client/vendor that offers a marine routing API, ensure it can return a LineString polyline and basic metrics (distance and duration at minimum). Add an API key if required.

How to wire it up in this project
Env variables are read by the Next.js API proxy at /api/sea/route:
- VISIR_UPSTREAM_URL: Base URL of your upstream solver (e.g., https://your-visir-host)
- VISIR_UPSTREAM_PATH: Path to the route endpoint (defaults to /route)
- VISIR_UPSTREAM_KEY: Optional authentication key for the upstream
- VISIR_BASE_URL: Should point to the local proxy so the rest of the app can call it (e.g., http://localhost:3000/api/sea)

Example .env.local
# App will call local proxy at /api/sea/route
VISIR_BASE_URL=http://localhost:3000/api/sea

# Proxy will forward to your solver upstream
VISIR_UPSTREAM_URL=https://YOUR-VISIR-OR-WRT-HOST
VISIR_UPSTREAM_PATH=/route
VISIR_UPSTREAM_KEY=YOUR_OPTIONAL_API_KEY

Then restart the dev server so Next.js reads updated env:
npm --prefix logipilot run dev

Smoke test the proxy
After setting the env and restarting, open in your browser:
http://localhost:3000/api/sea/route?origin=121.4737,31.2304&destination=4.4777,51.9244&departure=2025-12-10T00:00:00Z&vessel_class=panamax

Expected: JSON with a LineString geometry and distance/duration fields. If it returns an error from upstream, check your VISIR_UPSTREAM_URL / path / key.

Why you currently see a straight(ish) line
- Without VISIR/WRT configured, the SEA leg falls back to a great-circle polyline (sampled) between snapped ports. That’s visually okay for some routes, but not “real” weather-aware ship routing.
- Once VISIR/WRT is connected, the SEA geometry will reflect realistic tracks and respond to weather/ETA changes.

Troubleshooting checklist
- 404 or 502 from /api/sea/route:
  - Ensure VISIR_UPSTREAM_URL is reachable from your machine (try curl).
  - If your upstream uses a different param set, adapt VISIR_UPSTREAM_PATH or extend the proxy as needed.
- Geometry invalid:
  - Confirm upstream returns geojson.LineString or a Feature with geometry.LineString (or a plain [ [lon,lat], ... ] array).
- Still seeing great-circle:
  - Make sure VISIR_BASE_URL is set and the server was restarted.
  - Create a new shipment and Generate routes (don’t rely on old stored options).

Optional: lane/corridor fallback without an API
If you cannot run a solver yet, you can ship a “lanes snapper” fallback (approximate, not weather-aware):
- Provide a sea lanes MultiLineString GeoJSON
- The SEA leg will snap ports to the nearest corridor nodes and compute a shortest path along the lane graph for a more realistic coastline-following polyline
- This can be implemented in the existing routing.ts as a secondary fallback when VISIR is not available

References
- VISIR-2 docs: https://cmcc-foundation.github.io/visir2-docu/
- WeatherRoutingTool (WRT): https://github.com/52North/WeatherRoutingTool
