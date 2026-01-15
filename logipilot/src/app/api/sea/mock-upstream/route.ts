import { NextResponse } from "next/server";

/**
 * Mock VISIR-like upstream solver for development (no weather).
 * Produces a "realistic-ish" ocean track by:
 *  - Using great-circle segments
 *  - Injecting corridor waypoints for long-haul ocean crossings (e.g., mid-Atlantic)
 *  - Estimating duration from vessel class speed
 *
 * This endpoint is intended to be used as VISIR_UPSTREAM_URL for local testing:
 *  VISIR_BASE_URL=http://localhost:3000/api/sea
 *  VISIR_UPSTREAM_URL=http://localhost:3000/api/sea/mock-upstream
 *  VISIR_UPSTREAM_PATH=/route
 */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const originStr = url.searchParams.get("origin"); // "lon,lat"
    const destStr = url.searchParams.get("destination"); // "lon,lat"
    const departure = url.searchParams.get("departure") ?? undefined;
    const vesselClass = (url.searchParams.get("vessel_class") ?? "panamax") as "feeder" | "panamax" | "ulcv";

    if (!originStr || !destStr) {
      return NextResponse.json(
        { error: "Missing required query params: origin, destination ('lon,lat')" },
        { status: 400 }
      );
    }
    const [olon, olat] = originStr.split(",").map(Number);
    const [dlon, dlat] = destStr.split(",").map(Number);
    if ([olon, olat, dlon, dlat].some((n) => Number.isNaN(n))) {
      return NextResponse.json({ error: "Invalid coordinates" }, { status: 400 });
    }

    // Waypoint injection for more "corridor-like" paths (enhanced heuristics)
    const waypoints: [number, number][] = [];

    // Region boxes (very rough)
    const inEurope = (lon: number, lat: number) => lon > -10 && lon < 40 && lat > 30 && lat < 60;
    const inNorthAmericaEC = (lon: number, lat: number) => lon < -50 && lon > -100 && lat > 20 && lat < 55;
    const inEastAsia = (lon: number, lat: number) => lon > 100 && lon < 150 && lat > -10 && lat < 45;
    const inMediterranean = (lon: number, lat: number) => lon > -6 && lon < 36 && lat > 30 && lat < 46;

    // Common chokepoints (approximate)
    const GIBRALTAR: [number, number] = [-5.5, 35.9];
    const BAB_EL_MANDEB: [number, number] = [43, 13];
    const SUEZ: [number, number] = [32.3, 30.2];
    const MALACCA: [number, number] = [103.8, 1.3];
    const PANAMA: [number, number] = [-79.6, 9.1];

    // Europe ↔ North America (East Coast): mid-Atlantic bow
    const europe_to_na =
      inEurope(olon, olat) && inNorthAmericaEC(dlon, dlat);
    const na_to_europe =
      inEurope(dlon, dlat) && inNorthAmericaEC(olon, olat);
    if (europe_to_na || na_to_europe) {
      waypoints.push([-30, 40]);
    }

    // Asia (East Asia) ↔ Europe: bias via Malacca → Red Sea → Suez
    const asia_to_europe =
      (inEastAsia(olon, olat) && inEurope(dlon, dlat)) ||
      (inEastAsia(dlon, dlat) && inEurope(olon, olat));
    if (asia_to_europe) {
      // Simple east-hemisphere chain
      waypoints.push(MALACCA);
      waypoints.push(BAB_EL_MANDEB);
      waypoints.push(SUEZ);
      // If destination is outside Med (Atlantic side of Europe), include Gibraltar
      const medSide = inMediterranean(dlon, dlat) || inMediterranean(olon, olat);
      if (!medSide) waypoints.push(GIBRALTAR);
    }

    // Indian Ocean ↔ Mediterranean (generic rule): via Red Sea / Suez
    const nearIndiaToMed =
      (olat < 25 && olon > 50 && dlat > 25 && dlon < 40) || (dlat < 25 && dlon > 50 && olat > 25 && olon < 40);
    if (nearIndiaToMed) {
      waypoints.push(BAB_EL_MANDEB);
      waypoints.push(SUEZ);
    }

    // East Asia ↔ North America (East Coast): consider Panama shortcut
    const asia_to_na_east =
      (inEastAsia(olon, olat) && inNorthAmericaEC(dlon, dlat)) ||
      (inEastAsia(dlon, dlat) && inNorthAmericaEC(olon, olat));
    if (asia_to_na_east) {
      waypoints.push(PANAMA);
    }

    // Compose path: origin → waypoints → destination
    const nodes: [number, number][] = [[olon, olat], ...waypoints, [dlon, dlat]];
    // Build line by great-circles between nodes
    let coordinates: [number, number][] = [];
    for (let i = 0; i < nodes.length - 1; i++) {
      const seg = greatCircleLineString({ lon: nodes[i][0], lat: nodes[i][1] }, { lon: nodes[i + 1][0], lat: nodes[i + 1][1] }, 64).coordinates;
      if (i > 0 && coordinates.length > 0) {
        // drop duplicate joint point
        seg.shift();
      }
      coordinates = coordinates.concat(seg);
    }

    // Distance and duration estimates
    let distance_km = 0;
    for (let i = 0; i < coordinates.length - 1; i++) {
      const [lon1, lat1] = coordinates[i];
      const [lon2, lat2] = coordinates[i + 1];
      distance_km += haversine({ lon: lon1, lat: lat1 }, { lon: lon2, lat: lat2 });
    }
    const speedKtsByClass: Record<"feeder" | "panamax" | "ulcv", number> = {
      feeder: 14,
      panamax: 17,
      ulcv: 19,
    };
    const speedKts = speedKtsByClass[vesselClass] ?? 17;
    const duration_hrs = (distance_km / 1.852) / speedKts;

    // Very rough fuel estimate (kg/km)
    const fuelPerKmByClass: Record<"feeder" | "panamax" | "ulcv", number> = {
      feeder: 7.5,
      panamax: 10,
      ulcv: 13,
    };
    const fuel_kg = distance_km * (fuelPerKmByClass[vesselClass] ?? 10);

    const geometry = {
      type: "LineString" as const,
      coordinates,
    };

    return NextResponse.json({
      distance_km,
      duration_hrs,
      fuel_kg,
      geometry,
      // echo params (useful for debugging):
      meta: { departure, vesselClass, waypoints },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: "Mock upstream failure", message }, { status: 500 });
  }
}

/* Geometry + math helpers (lon,lat in degrees) */
function toRad(d: number) {
  return (d * Math.PI) / 180;
}
function haversine(a: { lon: number; lat: number }, b: { lon: number; lat: number }): number {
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
function greatCircleLineString(
  origin: { lon: number; lat: number },
  dest: { lon: number; lat: number },
  segments = 64
): { type: "LineString"; coordinates: [number, number][] } {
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
      type: "LineString",
      coordinates: [
        [origin.lon, origin.lat],
        [dest.lon, dest.lat],
      ],
    };
  }

  const coords: [number, number][] = [];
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
  return { type: "LineString", coordinates: coords };
}
