import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";

type LineString = { type: "LineString"; coordinates: [number, number][] };

function parseGeojson(s: string | null | undefined): LineString | null {
  if (!s) return null;
  try {
    const obj = JSON.parse(s) as unknown;
    if (
      obj &&
      typeof obj === "object" &&
      (obj as { type?: string }).type === "LineString" &&
      Array.isArray((obj as { coordinates?: unknown }).coordinates)
    ) {
      return obj as LineString;
    }
  } catch {}
  return null;
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

// Interpolate along a LineString [lon,lat] coordinate list with fraction 0..1
function interpolateLineString(line: LineString | null, fraction: number, fallback: { a: { lon: number; lat: number }; b: { lon: number; lat: number } }) {
  const t = Math.min(1, Math.max(0, fraction));
  if (!line || !Array.isArray(line.coordinates) || line.coordinates.length < 2) {
    return {
      lon: lerp(fallback.a.lon, fallback.b.lon, t),
      lat: lerp(fallback.a.lat, fallback.b.lat, t),
      source: "simulated-no-geom" as const,
    };
  }
  const coords = line.coordinates as [number, number][];
  const n = coords.length - 1;
  const segFloat = t * n;
  const i = Math.min(n - 1, Math.max(0, Math.floor(segFloat)));
  const localT = segFloat - i;
  const p0 = coords[i];
  const p1 = coords[i + 1];
  const lon = lerp(p0[0], p1[0], localT);
  const lat = lerp(p0[1], p1[1], localT);
  return { lon, lat, source: "simulated-geom" as const };
}

function fracBetween(now: number, start?: Date | null, end?: Date | null): number | null {
  if (!start || !end) return null;
  const t0 = start.getTime();
  const t1 = end.getTime();
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) return null;
  return (now - t0) / (t1 - t0);
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: shipmentId } = await context.params;
    const s = await prisma.shipment.findUnique({
      where: { id: shipmentId },
      include: {
        selectedRoute: {
          include: {
            legs: {
              include: { origin: true, destination: true },
              orderBy: { id: "asc" },
            },
          },
        },
        trackingLegs: true,
        origin: true,
        destination: true,
      },
    });

    if (!s) {
      return NextResponse.json({ error: "Shipment not found" }, { status: 404 });
    }
    if (!s.selectedRoute) {
      return NextResponse.json({ error: "No selected route" }, { status: 400 });
    }

    // Prefer SEA, then AIR for MVP live tracking
    const legs = s.selectedRoute.legs ?? [];
    const sea = legs.find((l) => l.mode === "SEA");
    const air = legs.find((l) => l.mode === "AIR");
    const active = sea ?? air ?? legs[0];

    if (!active) {
      return NextResponse.json({ error: "No legs in selected route" }, { status: 400 });
    }

    // ETA: latest planned arrival across legs, else now + totalTimeHrs
    let eta: string | null = null;
    const tsNow = Date.now();
    const latestTs = Math.max(
      0,
      ...legs
        .map((l) => (l.plannedArrival ? new Date(l.plannedArrival).getTime() : 0))
        .filter((n) => Number.isFinite(n))
    );
    if (latestTs > 0) {
      eta = new Date(latestTs).toISOString();
    } else if (s.selectedRoute.totalTimeHrs != null) {
      eta = new Date(tsNow + s.selectedRoute.totalTimeHrs * 3600000).toISOString();
    }

    // Simulated progress for MVP (will be replaced by AIS/OpenSky if trackingId exists)
    const line = parseGeojson(active.geometryGeojson);
    const start = active.plannedDeparture ? new Date(active.plannedDeparture) : null;
    const end = active.plannedArrival ? new Date(active.plannedArrival) : null;
    let f = fracBetween(tsNow, start, end);
    if (f == null) {
      // Fallback: estimate by proportional duration over total route time
      const routeH = s.selectedRoute.totalTimeHrs ?? 0;
      const legH = active.durationHrs ?? 0;
      f = routeH > 0 ? Math.min(1, Math.max(0, legH / routeH)) : 0.5;
    }
    const pos = interpolateLineString(line, Math.min(1, Math.max(0, f)), {
      a: { lon: s.origin.longitude, lat: s.origin.latitude },
      b: { lon: s.destination.longitude, lat: s.destination.latitude },
    });

    // Tracking memory (if previously set by POST)
    const tl = (s.trackingLegs || []).find((t) => t.mode === (sea ? "SEA" : active.mode));
    const tracking = tl
      ? {
          id: tl.trackingId,
          mode: tl.mode,
          lastLat: tl.lastLat,
          lastLon: tl.lastLon,
          lastSeenAt: tl.lastSeenAt?.toISOString() ?? null,
        }
      : null;

    // Prefer stored live tracking (AIS/OpenSky) when recent, else simulated position
    let finalPos: { lat: number; lon: number; source: "ais" | "simulated-geom" | "simulated-no-geom" } = {
      lat: pos.lat,
      lon: pos.lon,
      // pos.source is a const union in our sim helpers
      source: pos.source,
    };
    if (tl && tl.lastLat != null && tl.lastLon != null) {
      const seen = tl.lastSeenAt instanceof Date ? tl.lastSeenAt.getTime() : (tl.lastSeenAt ? new Date(tl.lastSeenAt as unknown as string).getTime() : NaN);
      const ageMs = Number.isFinite(seen) ? Date.now() - seen : Number.POSITIVE_INFINITY;
      // use last AIS/OpenSky fix if newer than 4 hours
      if (ageMs < 4 * 3600 * 1000) {
        finalPos = { lat: tl.lastLat, lon: tl.lastLon, source: "ais" };
      }
    }

    // Include active leg geometry and endpoints to allow client-side lightweight map rendering
    const geometry =
      line ??
      ({
        type: "LineString",
        coordinates: [
          [s.origin.longitude, s.origin.latitude],
          [s.destination.longitude, s.destination.latitude],
        ],
      } as LineString);

    return NextResponse.json({
      mode: active.mode,
      position: { lat: finalPos.lat, lon: finalPos.lon, source: finalPos.source },
      eta,
      tracking,
      geometry,
      origin: { lat: s.origin.latitude, lon: s.origin.longitude, name: s.origin.name },
      destination: { lat: s.destination.latitude, lon: s.destination.longitude, name: s.destination.name },
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Tracking error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// POST sets/updates a trackingId for the active SEA/AIR leg and stores lastSeen/ETA if provided
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: shipmentId } = await context.params;
    const body = (await req.json()) as {
      mode?: "SEA" | "AIR" | "ROAD";
      trackingId: string;
      lastLat?: number;
      lastLon?: number;
      lastSeenAt?: string;
      eta?: string;
    };

    if (!body?.trackingId) {
      return NextResponse.json({ error: "Missing trackingId" }, { status: 400 });
    }

    const s = await prisma.shipment.findUnique({ where: { id: shipmentId } });
    if (!s) return NextResponse.json({ error: "Shipment not found" }, { status: 404 });

    const mode = body.mode ?? "SEA";

    const up = await prisma.legTrackingStatus.create({
      data: {
        tenantId: s.tenantId,
        shipmentId: s.id,
        legId: null,
        trackingId: body.trackingId,
        mode,
        lastLat: body.lastLat ?? null,
        lastLon: body.lastLon ?? null,
        lastSeenAt: body.lastSeenAt ? new Date(body.lastSeenAt) : null,
        eta: body.eta ? new Date(body.eta) : null,
        delayMinutes: null,
      },
    });

    return NextResponse.json({ ok: true, tracking: { id: up.id } }, { status: 201 });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Tracking set error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
