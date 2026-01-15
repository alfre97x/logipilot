/* Core routing, estimators, cost, and risk utilities for LogiPilot MVP */
export type Mode = 'SEA' | 'AIR' | 'ROAD';

export type LocationType = 'PORT' | 'AIRPORT' | 'HUB' | 'GENERIC';

export interface Coord {
  lat: number;
  lon: number;
}

export interface LocationRef extends Coord {
  id?: string;
  code?: string; // UN/LOCODE or IATA/ICAO
  name?: string;
  type?: LocationType;
}

export type LineGeometry =
  | { type: "LineString"; coordinates: [number, number][] }
  | { type: "MultiLineString"; coordinates: [number, number][][] };

export interface LegEstimate {
  mode: Mode;
  origin: LocationRef;
  destination: LocationRef;
  distanceKm: number;
  durationHrs: number;
  fuelKg?: number;
  costUsd: number;
  riskScore?: number;
  // Optional geometry for map rendering (GeoJSON LineString / MultiLineString)
  geometryGeojson?: LineGeometry;
  // Optional time windows for optimizer
  plannedDeparture?: string; // ISO 8601
  plannedArrival?: string;   // ISO 8601
}

export interface RouteEstimate {
  legs: LegEstimate[];
  totals: {
    distanceKm: number;
    timeHrs: number;
    costUsd: number;
    co2Kg?: number;
    riskScore?: number;
  };
}

export interface Tariffs {
  // Cost per km by mode as a base fallback
  kmRateByMode: Partial<Record<Mode, number>>;
  // Fuel price per kg for modes using fuel-based costing
  fuelPricePerKg?: number; // USD/kg
  // Port/airport fees by code
  portFees?: Record<string, number>;
  airportFees?: Record<string, number>;
  // Risk multipliers by mode
  riskMultipliers?: Partial<Record<Mode, number>>;
  // Emissions
  emissionFactorKgPerKgFuel?: number; // ~3.16 kg CO2 per kg fuel (jet ~3.16, marine ~3.15)
}

export interface WeatherAlertArea {
  id: string;
  label?: string;
  // Minimal bounding box representation for MVP
  bbox: [minLon: number, minLat: number, maxLon: number, maxLat: number];
}

export interface Advisory {
  id: string;
  source: string; // e.g., HAPAG_LLOYD, PORT_AUTHORITY
  title: string;
  url?: string;
  locationRef?: string; // port code, region tag
  category?: string; // congestion, strike, weather, regulation
}

export type VesselClass = 'feeder' | 'panamax' | 'ulcv';

// Minimal world ports set for MVP nearest-port snapping (extendable)
type PortRef = { name: string; code?: string; lat: number; lon: number };
const PORTS: PortRef[] = [
  // Europe / Mediterranean
  { name: "Genoa", code: "ITGOA", lat: 44.4056, lon: 8.9463 },
  { name: "La Spezia", code: "ITLSP", lat: 44.1025, lon: 9.8247 },
  { name: "Trieste", code: "ITTRS", lat: 45.6495, lon: 13.7768 },
  { name: "Venice", code: "ITVCE", lat: 45.4384, lon: 12.3271 },
  { name: "Livorno", code: "ITLIV", lat: 43.5485, lon: 10.3106 },
  { name: "Marseille", code: "FRMRS", lat: 43.2965, lon: 5.3698 },
  { name: "Fos-sur-Mer", code: "FRFOS", lat: 43.4387, lon: 4.9443 },
  { name: "Koper", code: "SIKOP", lat: 45.5469, lon: 13.7294 },
  { name: "Barcelona", code: "ESBCN", lat: 41.3523, lon: 2.1589 },
  { name: "Valencia", code: "ESVLC", lat: 39.4449, lon: -0.3160 },
  { name: "Tanger-Med", code: "MAPTM", lat: 35.8939, lon: -5.5026 },
  { name: "Rotterdam", code: "NLRTM", lat: 51.9244, lon: 4.4777 },
  { name: "Antwerp", code: "BEANR", lat: 51.2194, lon: 4.4025 },
  { name: "Hamburg", code: "DEHAM", lat: 53.5511, lon: 9.9937 },
  // Middle East
  { name: "Jebel Ali (Dubai)", code: "AEJEA", lat: 25.0108, lon: 55.0616 },
  // Asia (examples)
  { name: "Shanghai", code: "CNSHA", lat: 31.2304, lon: 121.4737 },
  { name: "Ningbo", code: "CNNGB", lat: 29.8683, lon: 121.544 },
  { name: "Shenzhen", code: "CNSZX", lat: 22.5431, lon: 114.0579 },
  { name: "Singapore", code: "SGSIN", lat: 1.2644, lon: 103.8222 },
  { name: "Busan", code: "KRPUS", lat: 35.1796, lon: 129.0756 },
  // Americas (examples)
  { name: "Los Angeles", code: "USLAX", lat: 33.7405, lon: -118.2719 },
  { name: "New York/New Jersey", code: "USNYC", lat: 40.6681, lon: -74.0451 },
  { name: "Santos", code: "BRSSZ", lat: -23.9677, lon: -46.3287 },
];

function nearestPort(coord: Coord): PortRef {
  let best = PORTS[0];
  let bestD = Number.POSITIVE_INFINITY;
  for (const p of PORTS) {
    const d = haversine(coord, { lat: p.lat, lon: p.lon });
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

/** Return the N nearest curated ports to the given coordinate, as LocationRef objects sorted by distance asc. */
export function nearestPorts(coord: Coord, n = 3): LocationRef[] {
  const scored = PORTS.map((p) => ({
    p,
    d: haversine(coord, { lat: p.lat, lon: p.lon }),
  }));
  scored.sort((a, b) => a.d - b.d);
  return scored
    .slice(0, Math.max(1, n))
    .map(({ p }) => ({ lat: p.lat, lon: p.lon, code: p.code, name: p.name, type: "PORT" as LocationType }));
}

/** Find a curated port by normalized name. */
export function findPortByName(name: string): LocationRef | undefined {
  const n = (name || "").toLowerCase().trim();
  const p = PORTS.find((p) => p.name.toLowerCase() === n);
  if (!p) return undefined;
  return { lat: p.lat, lon: p.lon, code: p.code, name: p.name, type: 'PORT' };
}

// Optional landmask-based land connectivity
type Ring = [number, number][];
type MultiPoly = Ring[] | Ring[][];
type LandMask = {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    // Minimal geometry typing for Polygons/MultiPolygons
    geometry:
      | { type: "Polygon"; coordinates: Ring[] }
      | { type: "MultiPolygon"; coordinates: Ring[][] };
  }[];
};

let LANDMASK_CACHE: LandMask | null | undefined = undefined;

/**
 * Load landmask GeoJSON once from LANDMASK_URL (if provided). Sets LANDMASK_CACHE:
 *  - LandMask object on success
 *  - null on hard failure (don't keep trying)
 *  - undefined when not attempted yet
 */
async function loadLandmask(): Promise<LandMask | null> {
  if (LANDMASK_CACHE !== undefined) return LANDMASK_CACHE ?? null;
  const url = process.env.LANDMASK_URL;
  if (!url) {
    LANDMASK_CACHE = null;
    return null;
  }
  try {
    const res = await fetch(url, { cache: "force-cache" });
    if (!res.ok) {
      LANDMASK_CACHE = null;
      return null;
    }
    const data = (await res.json()) as LandMask;
    LANDMASK_CACHE = data;
    return data;
  } catch {
    LANDMASK_CACHE = null;
    return null;
  }
}

// Point-in-polygon test (ray casting), lon=x, lat=y
function pointInRing(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygon(lon: number, lat: number, poly: Ring[]): boolean {
  // First ring is outer, others are holes
  if (!pointInRing(lon, lat, poly[0])) return false;
  for (let i = 1; i < poly.length; i++) {
    if (pointInRing(lon, lat, poly[i])) return false;
  }
  return true;
}

function containsPoint(
  geom:
    | { type: "Polygon"; coordinates: Ring[] }
    | { type: "MultiPolygon"; coordinates: Ring[][] },
  lon: number,
  lat: number
): boolean {
  if (geom.type === "Polygon") {
    return pointInPolygon(lon, lat, geom.coordinates);
  }
  // MultiPolygon
  for (const poly of geom.coordinates) {
    if (pointInPolygon(lon, lat, poly)) return true;
  }
  return false;
}

/**
 * Returns:
 *  - true if both points are inside the same land polygon (likely land-connected)
 *  - false if they are inside different polygons or one inside and the other not
 *  - undefined if no landmask is configured/loaded or neither point is in any polygon
 */
async function isLandConnected(a: Coord, b: Coord): Promise<boolean | undefined> {
  const mask = await loadLandmask();
  if (!mask) return undefined;

  let aIndex: number | null = null;
  let bIndex: number | null = null;

  for (let idx = 0; idx < mask.features.length; idx++) {
    const geom = mask.features[idx]?.geometry;
    if (!geom) continue;
    if (aIndex === null) {
      if (geom.type === "Polygon" || geom.type === "MultiPolygon") {
        if (containsPoint(geom, a.lon, a.lat)) aIndex = idx;
      }
    }
    if (bIndex === null) {
      if (geom.type === "Polygon" || geom.type === "MultiPolygon") {
        if (containsPoint(geom, b.lon, b.lat)) bIndex = idx;
      }
    }
    if (aIndex !== null && bIndex !== null) break;
  }

  if (aIndex === null || bIndex === null) return undefined;
  return aIndex === bIndex;
}

/* Math utils */
export function toRad(d: number) {
  return (d * Math.PI) / 180;
}

export function haversine(a: Coord, b: Coord): number {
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

/* Estimators */

// Sea: great circle + service speed by vessel class + rough fuel/cost approximation
export function seaRouteEstimate(
  origin: LocationRef,
  destination: LocationRef,
  vesselClass: VesselClass = 'panamax'
) {
  const distanceKm = haversine(origin, destination);
  // Typical service speeds (knots) and rough fuel factors (kg/km) per class
  const speedByClass: Record<VesselClass, number> = {
    feeder: 14,
    panamax: 17,
    ulcv: 19,
  };
  const fuelPerKmByClass: Record<VesselClass, number> = {
    feeder: 7.5,
    panamax: 10,
    ulcv: 13,
  };
  const speedKts = speedByClass[vesselClass] ?? 17;
  const durationHrs = (distanceKm / 1.852) / speedKts;
  const fuelKg = distanceKm * (fuelPerKmByClass[vesselClass] ?? 10);
  // Base USD/km plus small adjustment by class
  const baseUsdPerKm = 0.22 + (vesselClass === 'ulcv' ? 0.03 : vesselClass === 'feeder' ? -0.02 : 0);
  const costUsd = distanceKm * baseUsdPerKm;
  return {
    mode: 'SEA' as const,
    distanceKm,
    durationHrs,
    fuelKg,
    costUsd,
  };
}

// Air: great circle + winds adjustment + OpenAP-like factor placeholder
export function airRouteEstimate(origin: LocationRef, destination: LocationRef, windKmh = 0, aircraftClass: 'narrowbody' | 'widebody' = 'widebody') {
  const distanceKm = haversine(origin, destination);
  const baseSpeed = 870; // km/h
  const adjSpeed = Math.max(600, baseSpeed + windKmh);
  const durationHrs = distanceKm / adjSpeed;
  const fuelPerKm = aircraftClass === 'widebody' ? 2.8 : 2.2; // placeholder factors
  const fuelKg = distanceKm * fuelPerKm;
  const costUsd = distanceKm * (aircraftClass === 'widebody' ? 0.55 : 0.48);
  return {
    mode: 'AIR' as const,
    distanceKm,
    durationHrs,
    fuelKg,
    costUsd,
  };
}

 // Road: GraphHopper (if configured), fallback to great circle with speed profile
interface GHLineString { type: "LineString"; coordinates: [number, number][] }
interface GHPath { distance?: number; time?: number; points?: GHLineString }
interface GHResponse { paths?: GHPath[] }

// OSRM fallback (public demo)
interface OSRMGeoJSON { type: "LineString"; coordinates: [number, number][] }
interface OSRMRoute { distance: number; duration: number; geometry: OSRMGeoJSON }
interface OSRMResponse { routes?: OSRMRoute[] }

// VISIR/WRT sea routing (optional external provider)
interface SeaProviderLineString { type: "LineString"; coordinates: [number, number][] }
interface SeaProviderRoute {
  distance_km?: number;
  duration_hrs?: number;
  fuel_kg?: number;
  geometry?: SeaProviderLineString;
}

export async function roadRouteEstimate(
  origin: LocationRef,
  destination: LocationRef
): Promise<
  | {
      mode: 'ROAD';
      distanceKm: number;
      durationHrs: number;
      fuelKg?: number;
      costUsd: number;
      geometryGeojson?: LineGeometry;
    }
  | undefined
> {
  const baseUrl = process.env.GRAPHHOPPER_BASE_URL;
  if (baseUrl) {
    try {
      const url = new URL('/route', baseUrl);
      url.searchParams.set('profile', 'car'); // MVP: approximate truck with custom model later
      url.searchParams.set('point', `${origin.lat},${origin.lon}`);
      url.searchParams.append('point', `${destination.lat},${destination.lon}`);
      url.searchParams.set('locale', 'en');
      url.searchParams.set('points_encoded', 'false');
      url.searchParams.set('calc_points', 'true');
      const ghKey = process.env.GRAPHHOPPER_API_KEY;
      if (ghKey) url.searchParams.set('key', ghKey);
      const res = await fetch(url.toString());
      if (res.ok) {
        const data = (await res.json()) as GHResponse;
        const path = data.paths?.[0];
        if (path) {
          const distanceKm = (path.distance ?? 0) / 1000;
          const durationHrs = (path.time ?? 0) / 3600000;

          // Geometry from GraphHopper when calc_points=true and points_encoded=false
          const pts = path?.points;
          let geometry: LineGeometry | undefined = undefined;
          if (pts?.type === "LineString" && Array.isArray(pts.coordinates)) {
            geometry = {
              type: "LineString",
              coordinates: pts.coordinates as [number, number][],
            };
          }

          // MVP fuel/cost approximations for road/truck-like profile
          const fuelKg = distanceKm * 0.35;
          const costUsd = distanceKm * 0.9;
          return {
            mode: 'ROAD' as const,
            distanceKm,
            durationHrs,
            fuelKg,
            costUsd,
            geometryGeojson: geometry,
          };
        }
      }
    } catch (e) {
      // fall through to OSRM / heuristic
    }
  }

  // OSRM fallback (no key; public demo)
  try {
    const osrmUrl = new URL(
      `https://router.project-osrm.org/route/v1/driving/${origin.lon},${origin.lat};${destination.lon},${destination.lat}`
    );
    osrmUrl.searchParams.set("overview", "full");
    osrmUrl.searchParams.set("geometries", "geojson");
    const res = await fetch(osrmUrl.toString());
    if (res.ok) {
      const data = (await res.json()) as OSRMResponse;
      const r0 = data.routes?.[0];
      if (r0 && r0.geometry?.type === "LineString" && Array.isArray(r0.geometry.coordinates)) {
        const distanceKm = (r0.distance ?? 0) / 1000;
        const durationHrs = (r0.duration ?? 0) / 3600;
        const fuelKg = distanceKm * 0.35;
        const costUsd = distanceKm * 0.9;
        return {
          mode: 'ROAD' as const,
          distanceKm,
          durationHrs,
          fuelKg,
          costUsd,
          geometryGeojson: {
            type: "LineString" as const,
            coordinates: r0.geometry.coordinates as [number, number][],
          } as { type: "LineString"; coordinates: [number, number][] },
        };
      }
    }
  } catch {
    // ignore and use heuristic
  }

  // Fallback heuristic with optional landmask gating
  const gcKm = haversine(origin, destination);
  const land = await isLandConnected(origin, destination);
  // If landmask says not land-connected -> no road
  if (land === false) return undefined;
  // If no landmask or unknown, apply conservative distance guard
  if (land === undefined && gcKm > 1200) return undefined;

  const distanceKm = gcKm * 1.2; // detours
  const avgSpeed = 70; // km/h
  const durationHrs = distanceKm / avgSpeed;
  const fuelKg = distanceKm * 0.35;
  const costUsd = distanceKm * 0.9;
  return {
    mode: 'ROAD' as const,
    distanceKm,
    durationHrs,
    fuelKg,
    costUsd,
  };
}

/**
 * Try external sea routing provider (VISIR-2 / WeatherRoutingTool-like)
 * Expects an endpoint that returns { distance_km, duration_hrs, fuel_kg, geometry: GeoJSON LineString }
 * Configure with VISIR_BASE_URL and optionally VISIR_API_KEY. Returns undefined if unavailable or error.
 */
export async function seaRouteFromVisir(
  origin: LocationRef,
  destination: LocationRef,
  departureIso?: string,
  vesselClass: VesselClass = 'panamax'
): Promise<{ distanceKm?: number; durationHrs?: number; fuelKg?: number; geometry?: LineGeometry } | undefined> {
  const base = process.env.VISIR_BASE_URL;
  if (!base) return undefined;
  try {
    // Build path robustly so both ".../api/sea" and ".../api/sea/" work
    const url = new URL(base);
    const basePath = url.pathname.endsWith('/') ? url.pathname : url.pathname + '/';
    url.pathname = basePath + 'route';
    // Common query params pattern (adjust to your provider as needed)
    url.searchParams.set('origin', `${origin.lon},${origin.lat}`);
    url.searchParams.set('destination', `${destination.lon},${destination.lat}`);
    if (departureIso) url.searchParams.set('departure', departureIso);
    url.searchParams.set('vessel_class', vesselClass);
    const key = process.env.VISIR_API_KEY;
    if (key) url.searchParams.set('key', key);

    const res = await fetch(url.toString(), { cache: 'no-store' });
    if (!res.ok) return undefined;
    const data = (await res.json()) as SeaProviderRoute;
    const geom = data.geometry;
    return {
      distanceKm: data.distance_km,
      durationHrs: data.duration_hrs,
      fuelKg: data.fuel_kg,
      geometry: geom ? { type: 'LineString', coordinates: geom.coordinates } : undefined,
    };
  } catch {
    return undefined;
  }
}

/* Cost & CO2 */

export function calcRouteCost(legs: LegEstimate[], tariffs: Tariffs) {
  let total = 0;
  for (const leg of legs) {
    const base = leg.costUsd ?? (leg.distanceKm * (tariffs.kmRateByMode[leg.mode] ?? 0));
    const fees =
      (leg.mode === 'SEA'
        ? (tariffs.portFees?.[leg.origin.code ?? ''] ?? 0) + (tariffs.portFees?.[leg.destination.code ?? ''] ?? 0)
        : leg.mode === 'AIR'
        ? (tariffs.airportFees?.[leg.origin.code ?? ''] ?? 0) + (tariffs.airportFees?.[leg.destination.code ?? ''] ?? 0)
        : 0);
    const sur = (tariffs.riskMultipliers?.[leg.mode] ?? 1) * ((leg.riskScore ?? 0) / 100);
    const legCost = base + fees + base * sur;
    total += legCost;
  }
  return { totalUsd: total };
}

export function calcRouteCO2(legs: LegEstimate[], tariffs: Tariffs) {
  const ef = tariffs.emissionFactorKgPerKgFuel ?? 3.16;
  let total = 0;
  for (const leg of legs) {
    if (leg.fuelKg != null) total += leg.fuelKg * ef;
    // Optionally add per-km mode multipliers here if no fuel numbers are provided
  }
  return { co2Kg: total };
}

/* Risk scoring MVP */

export function overlapsBBox(routeBBox: [number, number, number, number], alert: WeatherAlertArea) {
  const [minLon, minLat, maxLon, maxLat] = routeBBox;
  const [aMinLon, aMinLat, aMaxLon, aMaxLat] = alert.bbox;
  return !(aMaxLon < minLon || aMinLon > maxLon || aMaxLat < minLat || aMinLat > maxLat);
}

// Build a simple bbox for a leg
export function legBBox(origin: Coord, dest: Coord): [number, number, number, number] {
  const minLon = Math.min(origin.lon, dest.lon);
  const minLat = Math.min(origin.lat, dest.lat);
  const maxLon = Math.max(origin.lon, dest.lon);
  const maxLat = Math.max(origin.lat, dest.lat);
  return [minLon, minLat, maxLon, maxLat];
}

// Simple O→D LineString geometry for MVP (replace with great-circle polyline sampling later)
export function lineStringGeoJSON(
  origin: Coord,
  dest: Coord
): { type: "LineString"; coordinates: [number, number][] } {
  return {
    type: "LineString",
    coordinates: [
      [origin.lon, origin.lat],
      [dest.lon, dest.lat],
    ],
  };
}

// Great-circle sampling (slerp) for more realistic SEA/AIR paths
export function greatCircleLineString(
  origin: Coord,
  dest: Coord,
  segments = 64
): { type: "LineString"; coordinates: [number, number][] } {
  // convert to radians
  const φ1 = toRad(origin.lat);
  const λ1 = toRad(origin.lon);
  const φ2 = toRad(dest.lat);
  const λ2 = toRad(dest.lon);

  // Angular distance
  const Δφ = φ2 - φ1;
  const Δλ = λ2 - λ1;
  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const δ = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)); // central angle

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
    const f = i / segments; // fraction along path
    const A = Math.sin((1 - f) * δ) / Math.sin(δ);
    const B = Math.sin(f * δ) / Math.sin(δ);

    const x =
      A * Math.cos(φ1) * Math.cos(λ1) + B * Math.cos(φ2) * Math.cos(λ2);
    const y =
      A * Math.cos(φ1) * Math.sin(λ1) + B * Math.cos(φ2) * Math.sin(λ2);
    const z = A * Math.sin(φ1) + B * Math.sin(φ2);

    const φ = Math.atan2(z, Math.sqrt(x * x + y * y));
    const λ = Math.atan2(y, x);

    const lat = (φ * 180) / Math.PI;
    const lon = (λ * 180) / Math.PI;
    coords.push([lon, lat]);
  }

  return {
    type: "LineString",
    coordinates: coords,
  };
}

function addHours(date: Date, hours: number): string {
  const d = new Date(date.getTime());
  d.setTime(d.getTime() + hours * 3600 * 1000);
  return d.toISOString();
}

export function calcRouteRisk(legs: LegEstimate[], alerts: WeatherAlertArea[] = [], advisories: Advisory[] = []) {
  let score = 20;
  for (const leg of legs) {
    const bbox = legBBox(leg.origin, leg.destination);
    const weatherHits = alerts.filter(a => overlapsBBox(bbox, a)).length;
    // Simple advisory correlation by code match (origin/destination code presence)
    const advHits = advisories.filter(a => {
      const oc = leg.origin.code ?? '';
      const dc = leg.destination.code ?? '';
      return (a.locationRef && (a.locationRef.includes(oc) || a.locationRef.includes(dc)));
    }).length;
    score += (leg.riskScore ?? 0) + weatherHits * 5 + advHits * 3;
  }
  return { score: Math.min(100, score) };
}

/* Helpers */

export function sumRoute(legs: LegEstimate[], tariffs: Tariffs) {
  const dist = legs.reduce((s, l) => s + l.distanceKm, 0);
  const time = legs.reduce((s, l) => s + l.durationHrs, 0);
  const cost = calcRouteCost(legs, tariffs).totalUsd;
  const co2 = calcRouteCO2(legs, tariffs).co2Kg;
  const risk = calcRouteRisk(legs).score;
  return {
    distanceKm: dist,
    timeHrs: time,
    costUsd: cost,
    co2Kg: co2,
    riskScore: risk,
  };
}

/* Example generator: build 2–3 simple candidates (SEA, AIR, ROAD) */
export async function generateBaselineCandidates(
  origin: LocationRef,
  destination: LocationRef,
  tariffs?: Partial<Tariffs>,
  departureIso?: string,
  vesselClass?: VesselClass,
  options?: { originPortOverride?: LocationRef; destPortOverride?: LocationRef }
): Promise<RouteEstimate[]> {
  const tf: Tariffs = {
    kmRateByMode: { SEA: 0.22, AIR: 0.55, ROAD: 0.9, ...(tariffs?.kmRateByMode ?? {}) },
    fuelPricePerKg: tariffs?.fuelPricePerKg ?? 0.8,
    portFees: tariffs?.portFees ?? {},
    airportFees: tariffs?.airportFees ?? {},
    riskMultipliers: tariffs?.riskMultipliers ?? {},
    emissionFactorKgPerKgFuel: tariffs?.emissionFactorKgPerKgFuel ?? 3.16,
  };

  // Compute baseline estimators
  let seaEst = seaRouteEstimate(origin, destination, vesselClass ?? 'panamax');
  const airEst = airRouteEstimate(origin, destination, 0, 'widebody');
  const roadEst = await roadRouteEstimate(origin, destination);
  const departAt = departureIso ? new Date(departureIso) : undefined;

  // Build SEA candidate as multimodal if origin/destination are inland (non-PORT)
  // Determine snapping ports early so VISIR uses port-to-port
  const originIsPort = origin.type === 'PORT';
  const destIsPort = destination.type === 'PORT';

  const oPort = originIsPort
    ? origin
    : options?.originPortOverride
    ? { ...options.originPortOverride, type: 'PORT' as LocationType }
    : (() => {
        const p = nearestPort(origin);
        return { lat: p.lat, lon: p.lon, id: undefined, code: p.code, name: p.name, type: 'PORT' as LocationType };
      })();

  const dPort = destIsPort
    ? destination
    : options?.destPortOverride
    ? { ...options.destPortOverride, type: 'PORT' as LocationType }
    : (() => {
        const p = nearestPort(destination);
        return { lat: p.lat, lon: p.lon, id: undefined, code: p.code, name: p.name, type: 'PORT' as LocationType };
      })();

  // Optional VISIR/WRT override for SEA (distance/duration/fuel + geometry)
  let seaGeomOverride: LineGeometry | undefined = undefined;
  if (process.env.VISIR_BASE_URL) {
    try {
      const visir = await seaRouteFromVisir(oPort, dPort, departAt?.toISOString(), vesselClass ?? 'panamax');
      if (visir) {
        console.log('[SEA] VISIR override applied', {
          distanceKm: visir.distanceKm,
          durationHrs: visir.durationHrs,
          fuelKg: visir.fuelKg,
          points: visir.geometry && visir.geometry.type === 'LineString' ? visir.geometry.coordinates.length : undefined,
        });
        seaEst = {
          ...seaEst,
          distanceKm: visir.distanceKm ?? seaEst.distanceKm,
          durationHrs: visir.durationHrs ?? seaEst.durationHrs,
          fuelKg: visir.fuelKg ?? seaEst.fuelKg,
          // keep costUsd from tariffs model; refine later with bunker/tariffs
        };
        if (visir.geometry) seaGeomOverride = visir.geometry;
      }
    } catch {
      // ignore provider errors; fall back to GC
    }
  }

  // (snapping ports computed earlier so SEA leg and VISIR geometry align with ports)

  // Time cursor for planned legs
  let cursor = departAt ? new Date(departAt) : undefined;
  const seaLegs: LegEstimate[] = [];

  // Optional road leg from origin -> origin port
  if (!originIsPort) {
    const roadToPort = await roadRouteEstimate(origin, oPort);
    if (roadToPort) {
      const dep = cursor ? cursor.toISOString() : undefined;
      const arr = cursor ? addHours(cursor, roadToPort.durationHrs) : undefined;
      if (cursor && arr) cursor = new Date(arr);
      seaLegs.push({
        origin,
        destination: oPort,
        ...roadToPort,
        geometryGeojson: roadToPort.geometryGeojson ?? lineStringGeoJSON(origin, oPort),
        plannedDeparture: dep,
        plannedArrival: arr,
      });
    }
  }

  // Sea leg oPort -> dPort (use VISIR override if available)
  const depSea = cursor ? cursor.toISOString() : departAt?.toISOString();
  const arrSea = (cursor
    ? addHours(cursor, seaEst.durationHrs)
    : (departAt ? addHours(departAt, seaEst.durationHrs) : undefined));
  if (cursor && arrSea) cursor = new Date(arrSea);
  seaLegs.push({
    origin: oPort,
    destination: dPort,
    ...seaEst,
    geometryGeojson: seaGeomOverride ?? greatCircleLineString(oPort, dPort, 96),
    plannedDeparture: depSea,
    plannedArrival: arrSea,
  });

  // Optional road leg from dest port -> destination
  if (!destIsPort) {
    const portToDest = await roadRouteEstimate(dPort, destination);
    if (portToDest) {
      const dep = cursor ? cursor.toISOString() : undefined;
      const arr = cursor ? addHours(cursor, portToDest.durationHrs) : undefined;
      if (cursor && arr) cursor = new Date(arr);
      seaLegs.push({
        origin: dPort,
        destination,
        ...portToDest,
        geometryGeojson: portToDest.geometryGeojson ?? lineStringGeoJSON(dPort, destination),
        plannedDeparture: dep,
        plannedArrival: arr,
      });
    }
  }

  const airLeg: LegEstimate = {
    origin,
    destination,
    ...airEst,
    geometryGeojson: greatCircleLineString(origin, destination, 64),
    plannedDeparture: departAt ? departAt.toISOString() : undefined,
    plannedArrival: departAt ? addHours(departAt, airEst.durationHrs) : undefined,
  };
  const roadLeg: LegEstimate | undefined = roadEst
    ? {
        origin,
        destination,
        ...roadEst,
        geometryGeojson: roadEst.geometryGeojson ?? lineStringGeoJSON(origin, destination),
        plannedDeparture: departAt ? departAt.toISOString() : undefined,
        plannedArrival: departAt ? addHours(departAt, roadEst.durationHrs) : undefined,
      }
    : undefined;

  const routes: RouteEstimate[] = [
    { legs: seaLegs, totals: sumRoute(seaLegs, tf) },
    { legs: [airLeg], totals: sumRoute([airLeg], tf) },
  ];

  // Strict suppression: never include ROAD if origin/destination are not land-connected by mask
  // or if mask unavailable and GC distance is clearly intercontinental
  const land = await isLandConnected(origin, destination);
  const intercontinental = haversine(origin, destination) > 1200;
  const allowRoad = !!roadLeg && (land === true || (land === undefined && !intercontinental));

  if (allowRoad && roadLeg) {
    routes.push({ legs: [roadLeg], totals: sumRoute([roadLeg], tf) });
  }
  return routes;
}
