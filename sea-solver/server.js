'use strict';

const express = require('express');

const app = express();
const PORT = process.env.PORT || 8080;

// Utilities
function toRad(d) {
  return (d * Math.PI) / 180;
}
function haversine(a, b) {
  const R = 6371; // km
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const aa = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  const c = 2 * Math.atan2(Math.sqrt(aa), Math.sqrt(1 - aa));
  return R * c;
}
function greatCircleLineString(origin, dest, segments = 96) {
  const φ1 = toRad(origin.lat);
  const λ1 = toRad(origin.lon);
  const φ2 = toRad(dest.lat);
  const λ2 = toRad(dest.lon);

  const Δφ = φ2 - φ1;
  const Δλ = λ2 - λ1;
  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const δ = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  if (δ === 0) {
    return {
      type: 'LineString',
      coordinates: [
        [origin.lon, origin.lat],
        [dest.lon, dest.lat],
      ],
    };
  }
  const coords = [];
  for (let i = 0; i <= segments; i++) {
    const f = i / segments;
    const A = Math.sin((1 - f) * δ) / Math.sin(δ);
    const B = Math.sin(f * δ) / Math.sin(δ);

    const x = A * Math.cos(φ1) * Math.cos(λ1) + B * Math.cos(φ2) * Math.cos(λ2);
    const y = A * Math.cos(φ1) * Math.sin(λ1) + B * Math.cos(φ2) * Math.sin(λ2);
    const z = A * Math.sin(φ1) + B * Math.sin(φ2);

    const φ = Math.atan2(z, Math.sqrt(x * x + y * y));
    const λ = Math.atan2(y, x);

    const lat = (φ * 180) / Math.PI;
    const lon = (λ * 180) / Math.PI;
    coords.push([lon, lat]);
  }
  return { type: 'LineString', coordinates: coords };
}

// Basic corridor heuristics (not weather-aware; placeholder until you swap in a real solver)
const GIBRALTAR = [-5.5, 35.9];
const BAB_EL_MANDEB = [43, 13];
const SUEZ = [32.3, 30.2];
const MALACCA = [103.8, 1.3];
const PANAMA = [-79.6, 9.1];

function inBox(lon, lat, minLon, minLat, maxLon, maxLat) {
  return lon >= minLon && lon <= maxLon && lat >= minLat && lat <= maxLat;
}
function inEurope(lon, lat) {
  return inBox(lon, lat, -10, 30, 40, 60);
}
function inNorthAmericaEC(lon, lat) {
  return inBox(lon, lat, -100, 20, -50, 55);
}
function inEastAsia(lon, lat) {
  return inBox(lon, lat, 100, -10, 150, 45);
}
function inMediterranean(lon, lat) {
  return inBox(lon, lat, -6, 30, 36, 46);
}

app.get('/route', (req, res) => {
  try {
    const originStr = req.query.origin; // "lon,lat"
    const destStr = req.query.destination; // "lon,lat"
    const departure = req.query.departure || undefined;
    const vesselClass = (req.query.vessel_class || 'panamax').toString();

    if (!originStr || !destStr) {
      return res.status(400).json({ error: "Missing origin or destination (expected 'lon,lat')" });
    }
    const [olon, olat] = originStr.split(',').map(Number);
    const [dlon, dlat] = destStr.split(',').map(Number);
    if ([olon, olat, dlon, dlat].some(Number.isNaN)) {
      return res.status(400).json({ error: 'Invalid coordinates' });
    }

    // Corridor waypoints
    const waypoints = [];

    // Europe <-> North America (East Coast): mid-Atlantic bow
    const europe_to_na = inEurope(olon, olat) && inNorthAmericaEC(dlon, dlat);
    const na_to_europe = inEurope(dlon, dlat) && inNorthAmericaEC(olon, olat);
    if (europe_to_na || na_to_europe) waypoints.push([-30, 40]);

    // East Asia <-> Europe: Malacca -> Red Sea -> Suez (+ Gibraltar if Atlantic)
    const asia_to_europe =
      (inEastAsia(olon, olat) && inEurope(dlon, dlat)) ||
      (inEastAsia(dlon, dlat) && inEurope(olon, olat));
    if (asia_to_europe) {
      waypoints.push(MALACCA, BAB_EL_MANDEB, SUEZ);
      const medSide = inMediterranean(dlon, dlat) || inMediterranean(olon, olat);
      if (!medSide) waypoints.push(GIBRALTAR);
    }

    // Indian Ocean <-> Mediterranean: Red Sea / Suez
    const india_to_med =
      (olat < 25 && olon > 50 && dlat > 25 && dlon < 40) ||
      (dlat < 25 && dlon > 50 && olat > 25 && olon < 40);
    if (india_to_med) waypoints.push(BAB_EL_MANDEB, SUEZ);

    // East Asia <-> NA East Coast: Panama
    const asia_to_na_east =
      (inEastAsia(olon, olat) && inNorthAmericaEC(dlon, dlat)) ||
      (inEastAsia(dlon, dlat) && inNorthAmericaEC(olon, olat));
    if (asia_to_na_east) waypoints.push(PANAMA);

    // Build polyline
    const nodes = [[olon, olat], ...waypoints, [dlon, dlat]];
    let coordinates = [];
    for (let i = 0; i < nodes.length - 1; i++) {
      const seg = greatCircleLineString(
        { lon: nodes[i][0], lat: nodes[i][1] },
        { lon: nodes[i + 1][0], lat: nodes[i + 1][1] },
        96
      ).coordinates;
      if (i > 0 && coordinates.length > 0) seg.shift();
      coordinates = coordinates.concat(seg);
    }

    // Distance & duration & fuel
    let distance_km = 0;
    for (let i = 0; i < coordinates.length - 1; i++) {
      const [lon1, lat1] = coordinates[i];
      const [lon2, lat2] = coordinates[i + 1];
      distance_km += haversine({ lon: lon1, lat: lat1 }, { lon: lon2, lat: lat2 });
    }
    const speedKtsByClass = { feeder: 14, panamax: 17, ulcv: 19 };
    const speedKts = speedKtsByClass[vesselClass] || 17;
    const duration_hrs = (distance_km / 1.852) / speedKts;
    const fuelPerKmByClass = { feeder: 7.5, panamax: 10, ulcv: 13 };
    const fuel_kg = distance_km * (fuelPerKmByClass[vesselClass] || 10);

    res.json({
      distance_km,
      duration_hrs,
      fuel_kg,
      geometry: { type: 'LineString', coordinates },
      meta: { departure, vesselClass, waypoints },
    });
  } catch (e) {
    res.status(500).json({ error: 'Solver error', message: e instanceof Error ? e.message : String(e) });
  }
});

app.get('/health', (_req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`SEA solver listening on port ${PORT}`);
});
