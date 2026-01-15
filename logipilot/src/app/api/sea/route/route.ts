import { NextResponse } from "next/server";

type CoordArray = [number, number][];
type LineStringGeoJSON = { type: "LineString"; coordinates: CoordArray };
type FeatureGeoJSON = { type: "Feature"; geometry?: unknown };

type UpstreamResponse = {
  distance_km?: number;
  distanceKm?: number;
  distance?: number;
  duration_hrs?: number;
  durationHrs?: number;
  duration_sec?: number;
  fuel_kg?: number;
  fuelKg?: number;
  geometry?: LineStringGeoJSON | FeatureGeoJSON | CoordArray;
  geojson?: LineStringGeoJSON | FeatureGeoJSON | CoordArray;
  route?: LineStringGeoJSON | FeatureGeoJSON | CoordArray;
  path?: LineStringGeoJSON | FeatureGeoJSON | CoordArray;
};

function isLineString(v: unknown): v is LineStringGeoJSON {
  if (!v || typeof v !== "object") return false;
  const o = v as { type?: unknown; coordinates?: unknown };
  return o.type === "LineString" && Array.isArray(o.coordinates);
}

function isFeature(v: unknown): v is FeatureGeoJSON {
  if (!v || typeof v !== "object") return false;
  const o = v as { type?: unknown; geometry?: unknown };
  return o.type === "Feature" && "geometry" in o;
}

/**
 * Proxy/adapter for external marine routing providers (e.g., VISIR-2 / WRT).
 * Normalizes response to:
 * {
 *   distance_km: number,
 *   duration_hrs: number,
 *   fuel_kg?: number,
 *   geometry: { type: "LineString", coordinates: [ [lon,lat], ... ] }
 * }
 *
 * Configure in .env.local:
 *  - VISIR_UPSTREAM_URL=https://your-visir-or-wrt-host
 *  - VISIR_UPSTREAM_PATH=/route            (optional; defaults to /route)
 *  - VISIR_UPSTREAM_KEY=your-api-key       (optional)
 *
 * Then set VISIR_BASE_URL to this proxy in the app (already used by seaRouteFromVisir):
 *  - VISIR_BASE_URL=http://localhost:3000/api/sea
 *  (seaRouteFromVisir appends "/route" so it will call /api/sea/route)
 */
export async function GET(req: Request) {
  try {
    const reqUrl = new URL(req.url);
    const origin = reqUrl.searchParams.get("origin"); // "lon,lat"
    const destination = reqUrl.searchParams.get("destination"); // "lon,lat"
    const departure = reqUrl.searchParams.get("departure") ?? undefined;
    const vesselClass = reqUrl.searchParams.get("vessel_class") ?? "panamax";
    // Prefer explicit query key (for testing), else env key
    const overrideKey = reqUrl.searchParams.get("key") ?? undefined;

    if (!origin || !destination) {
      return NextResponse.json(
        { error: "Missing required query params: origin, destination ('lon,lat')" },
        { status: 400 }
      );
    }

    const upstreamBase = process.env.VISIR_UPSTREAM_URL;
    if (!upstreamBase) {
      return NextResponse.json(
        { error: "VISIR_UPSTREAM_URL is not configured on the server" },
        { status: 500 }
      );
    }

    // Build upstream URL robustly even if VISIR_UPSTREAM_PATH starts with '/'
    const upstreamPath = (process.env.VISIR_UPSTREAM_PATH || "/route").replace(/^\/+/, "");
    const upstreamKey = overrideKey ?? process.env.VISIR_UPSTREAM_KEY ?? undefined;

    const url = new URL(upstreamBase);
    const basePath = url.pathname.endsWith("/") ? url.pathname : url.pathname + "/";
    url.pathname = basePath + upstreamPath;

    // pass-through common params (adjust to your upstream as needed)
    url.searchParams.set("origin", origin);
    url.searchParams.set("destination", destination);
    if (departure) url.searchParams.set("departure", departure);
    url.searchParams.set("vessel_class", vesselClass);
    if (upstreamKey) url.searchParams.set("key", upstreamKey);

    const upstreamRes = await fetch(url.toString(), { cache: "no-store" });
    if (!upstreamRes.ok) {
      const text = await upstreamRes.text().catch(() => "");
      return NextResponse.json(
        {
          error: "Upstream routing provider error",
          status: upstreamRes.status,
          body: text,
        },
        { status: 502 }
      );
    }

    const raw = (await upstreamRes.json().catch(() => ({}))) as UpstreamResponse;

    // Normalize common fields
    const distance_km: number | undefined =
      raw?.distance_km ?? raw?.distanceKm ?? raw?.distance ?? undefined;

    const duration_hrs: number | undefined =
      raw?.duration_hrs ??
      raw?.durationHrs ??
      (raw?.duration_sec != null ? raw.duration_sec / 3600 : undefined);

    const fuel_kg: number | undefined = raw?.fuel_kg ?? raw?.fuelKg ?? undefined;

    // Normalize geometry variations:
    // Accept { type: 'LineString', coordinates: [...] }
    // Accept Feature { type: 'Feature', geometry: {...} }
    // Accept plain coordinates array [[lon,lat], ...]
    const geometryRaw: unknown = raw?.geometry ?? raw?.geojson ?? raw?.route ?? raw?.path;
    let geometry: LineStringGeoJSON | undefined = undefined;

    if (Array.isArray(geometryRaw)) {
      geometry = { type: "LineString", coordinates: geometryRaw as CoordArray };
    } else if (isFeature(geometryRaw)) {
      const g = (geometryRaw as FeatureGeoJSON).geometry;
      if (isLineString(g)) {
        geometry = g;
      }
    } else if (isLineString(geometryRaw)) {
      geometry = geometryRaw as LineStringGeoJSON;
    }

    if (!geometry) {
      return NextResponse.json(
        {
          error: "Upstream response missing/invalid LineString geometry",
          sample: raw,
        },
        { status: 502 }
      );
    }

    return NextResponse.json({
      distance_km,
      duration_hrs,
      fuel_kg,
      geometry,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: "SEA proxy unexpected failure", message },
      { status: 500 }
    );
  }
}
