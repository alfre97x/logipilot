import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { generateBaselineCandidates, type LocationRef } from "@/lib/routing";
import type { Prisma } from "@prisma/client";

const GenerateRoutesSchema = z.object({
  shipmentId: z.string(),
  count: z.number().min(1).max(5).default(3),
});

export async function POST(req: NextRequest) {
  try {
    const payload = await req.json();
    const { shipmentId } = GenerateRoutesSchema.parse(payload);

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
    };
    const destRef: LocationRef = {
      id: shipment.destination.id,
      name: shipment.destination.name,
      code: shipment.destination.code ?? undefined,
      lat: shipment.destination.latitude,
      lon: shipment.destination.longitude,
    };

    // Generate baseline candidates (SEA/AIR/ROAD)
    const candidates = await generateBaselineCandidates(
      originRef,
      destRef,
      undefined,
      shipment.earliestPickup ? new Date(shipment.earliestPickup).toISOString() : undefined
    );

    // Determine starting index
    const startIndex = (shipment.routes[0]?.index ?? -1) + 1;

    // Persist candidates
    const created = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const results: unknown[] = [];
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];

        // Resolve per-leg origin/destination Locations (prefer code when available)
        // so legs can reference ports/airports/hubs instead of shipment O/D
        const legsCreateData = await Promise.all(
          c.legs.map(async (leg) => {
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
            label: `Candidate ${startIndex + i + 1}`,
            index: startIndex + i,
            totalCostUsd: c.totals.costUsd,
            totalTimeHrs: c.totals.timeHrs,
            totalDistanceKm: c.totals.distanceKm,
            riskScore: c.totals.riskScore ?? 0,
            co2Kg: c.totals.co2Kg,
            legs: {
              create: legsCreateData,
            },
          },
          include: { legs: { include: { origin: true, destination: true } } },
        });
        results.push(route);
      }
      return results;
    });

    return NextResponse.json({ routes: created }, { status: 201 });
  } catch (err: unknown) {
    if (err instanceof z.ZodError) {
      return NextResponse.json({ error: err.flatten() }, { status: 400 });
    }
    const message = err instanceof Error ? err.message : "Failed to generate routes";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
