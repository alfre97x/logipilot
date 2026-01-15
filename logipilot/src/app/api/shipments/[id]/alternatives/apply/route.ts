import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { generateBaselineCandidates, findPortByName, nearestPorts, type LocationRef, type RouteEstimate, type LegEstimate } from "@/lib/routing";
import type { Prisma } from "@prisma/client";

/**
 * POST /api/shipments/[id]/alternatives/apply
 * Apply an analyst alternative (e.g., origin_port_swap) and persist a new candidate RouteOption.
 * Body:
 * {
 *   action: {
 *     type: "origin_port_swap",
 *     originPort?: { name: string }  // from analyst recommendation
 *   }
 * }
 * Returns: { route: RouteOptionWithLegs }
 */

const BodySchema = z.object({
  action: z.object({
    type: z.string(),
    originPort: z
      .object({
        name: z.string().min(2),
      })
      .optional(),
  }),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: shipmentId } = await context.params;

    const payload = await req.json();
    const { action } = BodySchema.parse(payload);

    const shipment = await prisma.shipment.findUnique({
      where: { id: shipmentId },
      include: {
        origin: true,
        destination: true,
        routes: {
          select: { index: true },
          orderBy: { index: "desc" },
          take: 1,
        },
      },
    });

    if (!shipment) {
      return NextResponse.json({ error: "Shipment not found" }, { status: 404 });
    }

    // Build LocationRef from DB
    const originRef: LocationRef = {
      id: shipment.origin.id,
      name: shipment.origin.name,
      code: shipment.origin.code ?? undefined,
      lat: shipment.origin.latitude,
      lon: shipment.origin.longitude,
      type: "GENERIC",
    };
    const destRef: LocationRef = {
      id: shipment.destination.id,
      name: shipment.destination.name,
      code: shipment.destination.code ?? undefined,
      lat: shipment.destination.latitude,
      lon: shipment.destination.longitude,
      type: "GENERIC",
    };

    // Pick a distinct origin port for the SEA leg to avoid duplicating existing candidates
    if (action.type !== "origin_port_swap") {
      return NextResponse.json({ error: `Unsupported action type: ${action.type}` }, { status: 400 });
    }

    const requestedName = action.originPort?.name?.trim();
    if (!requestedName) {
      return NextResponse.json({ error: "originPort.name is required for origin_port_swap" }, { status: 400 });
    }
    const requested = findPortByName(requestedName);
    if (!requested) {
      return NextResponse.json({ error: `Port not found: ${requestedName}` }, { status: 400 });
    }

    // Baseline (no override) to detect default snapping port
    const baseline = await generateBaselineCandidates(
      originRef,
      destRef,
      undefined,
      shipment.earliestPickup ? new Date(shipment.earliestPickup).toISOString() : undefined
    );
    const baselineSea = baseline[0];
    const baselineSeaOriginCode =
      baselineSea?.legs.find((l) => l.mode === "SEA")?.origin.code ||
      baselineSea?.legs.find((l) => l.mode === "SEA")?.origin.name ||
      "";
    const baselineSeaDestCode =
      baselineSea?.legs.find((l) => l.mode === "SEA")?.destination.code ||
      baselineSea?.legs.find((l) => l.mode === "SEA")?.destination.name ||
      "";

    // Collect SEA origin codes already used by existing routes (for de-duplication)
    const existing = await prisma.routeOption.findMany({
      where: { shipmentId: shipmentId },
      include: { legs: { include: { origin: true, destination: true } } },
    });
    const usedPairs = new Set<string>();
    for (const r of existing) {
      const sea = r.legs.find((l) => l.mode === "SEA");
      const oc = sea?.origin?.code || sea?.origin?.name || "";
      const dc = sea?.destination?.code || sea?.destination?.name || "";
      if (oc && dc) usedPairs.add(`${oc}|${dc}`);
    }

    // Try requested origin first, then nearest origin ports; also try nearest destination ports
    const oTry: LocationRef[] = [];
    oTry.push({ ...requested, type: "PORT" });
    for (const p of nearestPorts(originRef, 4)) {
      const code = p.code || p.name;
      if (!code) continue;
      if (code !== (requested.code || requested.name)) oTry.push(p);
    }
    const dTry: LocationRef[] = nearestPorts(destRef, 4);

    let seaFirst: RouteEstimate | null = null;
    let chosenOrigin: LocationRef | null = null;
    let chosenDest: LocationRef | null = null;

    outer:
    for (const oPort of oTry) {
      const oc = oPort.code || oPort.name || "";
      if (!oc) continue;
      for (const dPort of dTry) {
        const dc = dPort.code || dPort.name || "";
        if (!dc) continue;

        // Skip baseline SEA pair and already-used pairs
        if (oc === baselineSeaOriginCode && dc === baselineSeaDestCode) continue;
        if (usedPairs.has(`${oc}|${dc}`)) continue;

        const candList = await generateBaselineCandidates(
          originRef,
          destRef,
          undefined,
          shipment.earliestPickup ? new Date(shipment.earliestPickup).toISOString() : undefined,
          undefined,
          { originPortOverride: oPort, destPortOverride: dPort }
        );
        const cand = candList[0];
        if (!cand) continue;
        const candSea = cand.legs.find((l) => l.mode === "SEA");
        const candOc = candSea?.origin.code || candSea?.origin.name || "";
        const candDc = candSea?.destination.code || candSea?.destination.name || "";
        if (!candOc || !candDc) continue;
        if (candOc === baselineSeaOriginCode && candDc === baselineSeaDestCode) continue;
        if (usedPairs.has(`${candOc}|${candDc}`)) continue;

        seaFirst = cand;
        chosenOrigin = oPort;
        chosenDest = dPort;
        break outer;
      }
    }

    if (!seaFirst || !chosenOrigin || !chosenDest) {
      // Fallback: try requested origin with nearest destination variants
      for (const dPort of dTry) {
        const fallbackList = await generateBaselineCandidates(
          originRef,
          destRef,
          undefined,
          shipment.earliestPickup ? new Date(shipment.earliestPickup).toISOString() : undefined,
          undefined,
          { originPortOverride: requested, destPortOverride: dPort }
        );
        const cand = fallbackList[0];
        if (!cand) continue;
        const candSea = cand.legs.find((l) => l.mode === "SEA");
        const candOc = candSea?.origin.code || candSea?.origin.name || "";
        const candDc = candSea?.destination.code || candSea?.destination.name || "";
        if (!candOc || !candDc) continue;
        if (candOc === baselineSeaOriginCode && candDc === baselineSeaDestCode) continue;
        if (usedPairs.has(`${candOc}|${candDc}`)) continue;
        seaFirst = cand;
        chosenOrigin = requested;
        chosenDest = dPort;
        break;
      }
    }

    if (!seaFirst) {
      return NextResponse.json({ error: "No candidates produced" }, { status: 500 });
    }

    // Determine next index
    const nextIdx = (shipment.routes[0]?.index ?? -1) + 1;

    // Persist new route option with legs
    const created = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // Resolve per-leg origin/destination Locations
      const legsCreateData = await Promise.all(
        seaFirst.legs.map(async (leg: LegEstimate) => {
          const resolveLoc = async (ref: LocationRef) => {
            if (ref.code) {
              const found = await tx.location.findFirst({
                where: { code: ref.code, tenantId: shipment.tenantId },
              });
              if (found) return found;
            }
            return tx.location.create({
              data: {
                tenantId: shipment.tenantId,
                name: ref.name ?? ref.code ?? "Location",
                type: ref.type ?? "GENERIC",
                code: ref.code ?? null,
                latitude: ref.lat,
                longitude: ref.lon,
              },
            });
          };
          const o = await resolveLoc(leg.origin);
          const d = await resolveLoc(leg.destination);
          return {
            mode: leg.mode,
            originId: o.id,
            destinationId: d.id,
            carrierName: undefined,
            distanceKm: leg.distanceKm,
            durationHrs: leg.durationHrs,
            fuelKg: leg.fuelKg,
            costUsd: leg.costUsd,
            riskScore: leg.riskScore ?? 0,
            geometryGeojson: leg.geometryGeojson ? JSON.stringify(leg.geometryGeojson) : null,
            geometryWkt: null,
            plannedDeparture: leg.plannedDeparture ? new Date(leg.plannedDeparture) : undefined,
            plannedArrival: leg.plannedArrival ? new Date(leg.plannedArrival) : undefined,
          };
        })
      );

      const route = await tx.routeOption.create({
        data: {
          shipmentId: shipment.id,
          label: `Candidate ${nextIdx + 1} (alt via ${(chosenOrigin?.name ?? chosenOrigin?.code ?? "port")}→${(chosenDest?.name ?? chosenDest?.code ?? "port")})`,
          index: nextIdx,
          totalCostUsd: seaFirst.totals.costUsd,
          totalTimeHrs: seaFirst.totals.timeHrs,
          totalDistanceKm: seaFirst.totals.distanceKm,
          riskScore: seaFirst.totals.riskScore ?? 0,
          co2Kg: seaFirst.totals.co2Kg,
          legs: {
            create: legsCreateData,
          },
        },
        include: { legs: { include: { origin: true, destination: true } } },
      });

      return route;
    });

    return NextResponse.json({ route: created }, { status: 201 });
  } catch (err: unknown) {
    if (err instanceof z.ZodError) {
      return NextResponse.json({ error: err.flatten() }, { status: 400 });
    }
    const message = err instanceof Error ? err.message : "Failed to apply alternative";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
