import { NextRequest, NextResponse } from "next/server";

/**
 * In-repo marine routing service (deterministic, non-weather).
 * - Routes along a curated global sea-lane graph with A* (haversine costs).
 * - Returns a realistic curved polyline (great-circle sampling between lane nodes).
 * - Provides distance_km, duration_hrs (by vessel class), and optional fuel_kg.
 *
 * Contract:
 *   GET /api/sea/upstream/route?origin=lon,lat&destination=lon,lat&departure=ISO&vessel_class=panamax
 * Response:
 *   {
 *     distance_km: number,
 *     duration_hrs: number,
 *     fuel_kg?: number,
 *     geometry: { type: "LineString", coordinates: [ [lon,lat], ... ] }
 *   }
 */

// Math helpers
function toRad(d: number) {
  return (d * Math.PI) / 180;
}

function haversine(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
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

// Great-circle sampling between two coords
function greatCircleSegment(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
  segments = 16
): [number, number][] {
  const φ1 = toRad(a.lat), λ1 = toRad(a.lon);
  const φ2 = toRad(b.lat), λ2 = toRad(b.lon);
  const Δφ = φ2 - φ1;
  const Δλ = λ2 - λ1;
  const sinΔφ = Math.sin(Δφ / 2);
  const sinΔλ = Math.sin(Δλ / 2);
  const s =
    sinΔφ * sinΔφ +
    Math.cos(φ1) * Math.cos(φ2) * sinΔλ * sinΔλ;
  const δ = 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
  if (δ === 0) return [[a.lon, a.lat], [b.lon, b.lat]];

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
    coords.push([(λ * 180) / Math.PI, (φ * 180) / Math.PI]);
  }
  return coords;
}

// Sea-lane graph (coarsened global waypoints)
// Note: This covers major intercontinental corridors (Suez, Gibraltar, Panama, Malacca, Cape of Good Hope, etc.)
type Node = { id: string; lat: number; lon: number };
const NODES: Node[] = [
  // East Asia
  { id: "shanghai", lat: 31.2, lon: 121.5 },
  { id: "east_china_sea", lat: 26.0, lon: 125.0 },
  { id: "south_china_sea", lat: 18.0, lon: 115.0 },
  { id: "malacca", lat: 1.5, lon: 103.0 },
  { id: "andaman", lat: 10.0, lon: 95.0 },
  { id: "bay_of_bengal", lat: 15.0, lon: 90.0 },
  { id: "sri_lanka", lat: 6.9, lon: 80.0 },
  { id: "arabian_sea", lat: 15.0, lon: 65.0 },
  { id: "gulf_aden", lat: 13.0, lon: 49.0 },
  { id: "red_sea_mid", lat: 22.0, lon: 38.0 },
  { id: "suez", lat: 30.0, lon: 32.3 },
  { id: "e_med", lat: 34.0, lon: 19.0 },
  { id: "w_med", lat: 38.0, lon: 5.0 },
  { id: "gibraltar", lat: 36.0, lon: -5.6 },
  { id: "english_channel", lat: 50.0, lon: 0.0 },
  { id: "rotterdam", lat: 52.0, lon: 4.5 },

  // South Africa / Cape route
  { id: "mozambique_channel", lat: -17.0, lon: 43.0 },
  { id: "cape_good_hope", lat: -34.4, lon: 18.5 },
  { id: "walvis_bay", lat: -22.9, lon: 14.5 },
  { id: "canary_lane", lat: 25.0, lon: -20.0 },
  { id: "azores_lane", lat: 38.5, lon: -28.0 },

  // North Atlantic
  { id: "new_york", lat: 40.6, lon: -74.0 },
  { id: "halifax_lane", lat: 44.6, lon: -63.6 },
  { id: "north_atl_mid", lat: 45.0, lon: -35.0 },
  { id: "biscay_lane", lat: 47.0, lon: -6.0 },

  // Panama / Pacific
  { id: "panama", lat: 9.1, lon: -79.9 },
  { id: "los_angeles", lat: 33.7, lon: -118.3 },
  { id: "honolulu", lat: 21.3, lon: -157.8 },
  { id: "tokyo_lane", lat: 35.7, lon: 141.0 },
  { id: "aleutians_lane", lat: 52.0, lon: -170.0 },
];

// Undirected edges between lane nodes (primary corridors)
const EDGES: [string, string][] = [
  // Asia to Indian Ocean via Malacca
  ["shanghai", "east_china_sea"],
  ["east_china_sea", "south_china_sea"],
  ["south_china_sea", "malacca"],
  ["malacca", "andaman"],
  ["andaman", "bay_of_bengal"],
  ["bay_of_bengal", "sri_lanka"],
  ["sri_lanka", "arabian_sea"],
  ["arabian_sea", "gulf_aden"],
  ["gulf_aden", "red_sea_mid"],
  ["red_sea_mid", "suez"],
  ["suez", "e_med"],
  ["e_med", "w_med"],
  ["w_med", "gibraltar"],
  ["gibraltar", "english_channel"],
  ["english_channel", "rotterdam"],

  // Cape of Good Hope alternative
  ["arabian_sea", "mozambique_channel"],
  ["mozambique_channel", "cape_good_hope"],
  ["cape_good_hope", "walvis_bay"],
  ["walvis_bay", "canary_lane"],
  ["canary_lane", "azores_lane"],
  ["azores_lane", "biscay_lane"],
  ["biscay_lane", "english_channel"],

  // Atlantic connections
  ["gibraltar", "biscay_lane"],
  ["biscay_lane", "new_york"],
  ["new_york", "halifax_lane"],
  ["halifax_lane", "north_atl_mid"],
  ["north_atl_mid", "azores_lane"],

  // Pacific / Panama
  ["panama", "los_angeles"],
  ["los_angeles", "honolulu"],
  ["honolulu", "tokyo_lane"],
  ["tokyo_lane", "east_china_sea"],

  // Additional robustness
  ["south_china_sea", "bay_of_bengal"],
  ["canary_lane", "gibraltar"],
  ["azores_lane", "english_channel"],
];

type Graph = Map<string, Set<string>>;
const NODE_BY_ID = new Map(NODES.map((n) => [n.id, n]));
const GRAPH: Graph = (() => {
  const g: Graph = new Map();
  for (const n of NODES) g.set(n.id, new Set());
  for (const [a, b] of EDGES) {
    if (g.has(a) && g.has(b)) {
      g.get(a)!.add(b);
      g.get(b)!.add(a);
    }
  }
  return g;
})();

function nearestNode(p: { lat: number; lon: number }, k = 3): Node[] {
  const withDist = NODES.map((n) => ({ n, d: haversine(p, n) }));
  withDist.sort((a, b) => a.d - b.d);
  return withDist.slice(0, Math.max(1, k)).map((x) => x.n);
}

// Simple A* on current graph + temporary start/goal nodes
function astar(
  startId: string,
  goalId: string,
  extraAdj: Graph
): string[] | undefined {
  const neighbors = (id: string): string[] => {
    const base = GRAPH.get(id);
    const extra = extraAdj.get(id);
    const set = new Set([...(base ?? []), ...(extra ?? [])]);
    return Array.from(set);
  };

  const gScore = new Map<string, number>();
  const fScore = new Map<string, number>();
  const cameFrom = new Map<string, string | null>();

  const target = NODE_BY_ID.get(goalId)!;

  const open = new Set<string>([startId]);
  gScore.set(startId, 0);
  fScore.set(startId, haversine(NODE_BY_ID.get(startId)!, target));

  function lowestF(): string | undefined {
    let best: string | undefined;
    let bestVal = Infinity;
    for (const id of open) {
      const f = fScore.get(id) ?? Infinity;
      if (f < bestVal) {
        bestVal = f;
        best = id;
      }
    }
    return best;
  }

  while (open.size > 0) {
    const current = lowestF();
    if (!current) break;
    if (current === goalId) {
      // reconstruct
      const path: string[] = [];
      let cur: string | undefined = current;
      while (cur) {
        path.push(cur);
        cur = (cameFrom.get(cur) ?? undefined) as string | undefined;
      }
      path.reverse();
      return path;
    }

    open.delete(current);
    const curNode = NODE_BY_ID.get(current)!;

    for (const nb of neighbors(current)) {
      const nbNode = NODE_BY_ID.get(nb)!;
      const tentative = (gScore.get(current) ?? Infinity) + haversine(curNode, nbNode);
      if (tentative < (gScore.get(nb) ?? Infinity)) {
        cameFrom.set(nb, current);
        gScore.set(nb, tentative);
        fScore.set(nb, tentative + haversine(nbNode, target));
        open.add(nb);
      }
    }
  }
  return undefined;
}

function densifyPath(coords: { lat: number; lon: number }[], segmentsPerLeg = 16): [number, number][] {
  if (coords.length === 0) return [];
  const out: [number, number][] = [];
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    const seg = greatCircleSegment(a, b, segmentsPerLeg);
    if (i > 0 && seg.length > 0) {
      // drop first to avoid duplicates
      seg.shift();
    }
    out.push(...(seg as [number, number][]));
  }
  if (out.length === 0) out.push([coords[0].lon, coords[0].lat]);
  return out;
}

function sumDistanceKm(coords: { lat: number; lon: number }[]): number {
  let total = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    total += haversine(coords[i], coords[i + 1]);
  }
  return total;
}

function vesselProfile(vesselClass: "feeder" | "panamax" | "ulcv") {
  const speedKts: Record<"feeder" | "panamax" | "ulcv", number> = {
    feeder: 14,
    panamax: 17,
    ulcv: 19,
  };
  const fuelPerKm: Record<"feeder" | "panamax" | "ulcv", number> = {
    feeder: 7.5,
    panamax: 10,
    ulcv: 13,
  };
  return {
    speedKmh: (speedKts[vesselClass] ?? 17) * 1.852,
    fuelPerKm: fuelPerKm[vesselClass] ?? 10,
  };
}

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const sp = url.searchParams;
    const originStr = sp.get("origin");
    const destStr = sp.get("destination");
    const vesselClass = (sp.get("vessel_class") as "feeder" | "panamax" | "ulcv") ?? "panamax";

    if (!originStr || !destStr) {
      return NextResponse.json({ error: "Missing origin or destination. Expected origin=lon,lat&destination=lon,lat" }, { status: 400 });
    }

    const parseLL = (s: string) => {
      const [lonStr, latStr] = s.split(",");
      const lon = Number(lonStr);
      const lat = Number(latStr);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) throw new Error("Invalid lon,lat");
      return { lon, lat };
    };

    const origin = parseLL(originStr);
    const destination = parseLL(destStr);

    // Build temporary start/goal nodes connected to nearest lane nodes
    const startId = "__start";
    const goalId = "__goal";

    const startNode: Node = { id: startId, lat: origin.lat, lon: origin.lon };
    const goalNode: Node = { id: goalId, lat: destination.lat, lon: destination.lon };

    NODE_BY_ID.set(startId, startNode);
    NODE_BY_ID.set(goalId, goalNode);

    // Extra adjacency used only for this search
    const extraAdj: Graph = new Map();
    extraAdj.set(startId, new Set());
    extraAdj.set(goalId, new Set());

    // Connect start/goal to k nearest graph nodes
    const K = 4;
    const nearStart = nearestNode(startNode, K);
    const nearGoal = nearestNode(goalNode, K);

    for (const n of nearStart) {
      if (!extraAdj.has(n.id)) extraAdj.set(n.id, new Set());
      extraAdj.get(startId)!.add(n.id);
      extraAdj.get(n.id)!.add(startId);
    }
    for (const n of nearGoal) {
      if (!extraAdj.has(n.id)) extraAdj.set(n.id, new Set());
      extraAdj.get(goalId)!.add(n.id);
      extraAdj.get(n.id)!.add(goalId);
    }

    // Run A*
    const pathIds = astar(startId, goalId, extraAdj);

    // Cleanup temp nodes from map
    NODE_BY_ID.delete(startId);
    NODE_BY_ID.delete(goalId);

    let coarsePath: { lat: number; lon: number }[];
    if (pathIds && pathIds.length >= 2) {
      coarsePath = pathIds.map((id) => {
        if (id === startId) return { lat: origin.lat, lon: origin.lon };
        if (id === goalId) return { lat: destination.lat, lon: destination.lon };
        const n = NODE_BY_ID.get(id)!;
        return { lat: n.lat, lon: n.lon };
      });
    } else {
      // Fallback to direct great-circle if no lane path is found
      coarsePath = [origin, destination];
    }

    const geometryCoords = densifyPath(coarsePath, 24);
    // Ensure first and last are exactly origin/destination
    if (geometryCoords.length > 0) {
      geometryCoords[0] = [origin.lon, origin.lat];
      geometryCoords[geometryCoords.length - 1] = [destination.lon, destination.lat];
    }

    const totalKm = sumDistanceKm(coarsePath);
    const { speedKmh, fuelPerKm } = vesselProfile(vesselClass);
    const durationHrs = totalKm / Math.max(1e-6, speedKmh);
    const fuelKg = totalKm * fuelPerKm;

    return NextResponse.json({
      distance_km: totalKm,
      duration_hrs: durationHrs,
      fuel_kg: fuelKg,
      geometry: { type: "LineString", coordinates: geometryCoords },
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[SEA upstream router] error", msg);
    return NextResponse.json({ error: "router_error", detail: msg }, { status: 500 });
  }
}
