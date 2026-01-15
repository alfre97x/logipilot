import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";

// Zod schemas for basic validation
const LocationInput = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  type: z.enum(["PORT", "AIRPORT", "HUB", "GENERIC"]).default("GENERIC"),
  code: z.string().optional(),
  latitude: z.number(),
  longitude: z.number(),
});

const CreateShipmentSchema = z.object({
  tenantId: z.string().default("default"),
  reference: z.string().default("REF-" + Math.random().toString(36).slice(2, 8).toUpperCase()),
  origin: LocationInput,
  destination: LocationInput,
  incoterms: z.string().optional(),
  commodity: z.string().default("General cargo"),
  containerType: z.string().default("40GP"),
  weightKg: z.number().default(1000),
  volumeM3: z.number().optional(),
  hazardous: z.boolean().default(false),
  valueUsd: z.number().optional(),
  earliestPickup: z.string().datetime().optional(),
  latestDelivery: z.string().datetime().optional(),
  modesPreferred: z.string().default("SEA,ROAD"),
  priority: z.enum(["cost", "time", "balanced"]).default("balanced"),
  currency: z.string().default("USD"),
  clientId: z.string().optional(),
});

/**
 * GET /api/shipments
 * Query params:
 *  - status?: string
 *  - q?: string (search in reference)
 *  - clientId?: string
 */
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const status = searchParams.get("status") ?? undefined;
    const q = searchParams.get("q") ?? undefined;
    const clientId = searchParams.get("clientId") ?? undefined;

    const shipmentsRaw = await prisma.shipment.findMany({
      where: {
        ...(status ? { status } : {}),
        ...(clientId ? { clientId } : {}),
        ...(q ? { reference: { contains: q } } : {}),
      },
      include: {
        origin: true,
        destination: true,
        routes: {
          include: { legs: { include: { origin: true, destination: true } } },
          orderBy: [{ isOptimized: "desc" }, { index: "asc" }],
        },
        selectedRoute: {
          include: { legs: { include: { origin: true, destination: true } } },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });

    const parseMaybe = (s: string | null): unknown => {
      try {
        return s ? JSON.parse(s) : null;
      } catch {
        return null;
      }
    };

    type LegRaw = { geometryGeojson: string | null } & { [k: string]: unknown };
    type RouteRaw = { legs: LegRaw[] } & { [k: string]: unknown };
    type ShipmentRaw = { routes: RouteRaw[]; selectedRoute: RouteRaw | null } & { [k: string]: unknown };

    const mapLeg = <T extends LegRaw>(l: T) => ({
      ...l,
      geometryGeojson: parseMaybe(l.geometryGeojson),
    });

    const shipments = shipmentsRaw.map((s: unknown) => {
      const sh = s as ShipmentRaw;
      return {
        ...sh,
        routes: (sh.routes || []).map((r) => ({
          ...r,
          legs: (r.legs || []).map(mapLeg),
        })),
        selectedRoute: sh.selectedRoute
          ? {
              ...sh.selectedRoute,
              legs: (sh.selectedRoute.legs || []).map(mapLeg),
            }
          : null,
      };
    });

    return NextResponse.json({ shipments });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Error listing shipments";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * POST /api/shipments
 * Body: CreateShipmentSchema
 * Behavior:
 *  - Upsert origin/destination Location by code+tenant or create new
 *  - Create Shipment in DRAFT
 */
export async function POST(req: NextRequest) {
  try {
    const payload = await req.json();
    let normalized: unknown = payload;
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      const p = payload as Record<string, unknown>;
      const copy: Record<string, unknown> = { ...p };
      if (copy.earliestPickup === "") copy.earliestPickup = undefined;
      if (copy.latestDelivery === "") copy.latestDelivery = undefined;
      normalized = copy;
    }
    const parsed = CreateShipmentSchema.parse(normalized);

    // helper to upsert location
    const upsertLocation = async (input: z.infer<typeof LocationInput>) => {
      if (input.id) {
        const found = await prisma.location.findUnique({ where: { id: input.id } });
        if (found) return found;
      }
      if (input.code) {
        const existing = await prisma.location.findFirst({
          where: { code: input.code, tenantId: parsed.tenantId },
        });
        if (existing) return existing;
      }
      return prisma.location.create({
        data: {
          tenantId: parsed.tenantId,
          name: input.name ?? input.code ?? "Location",
          type: input.type,
          code: input.code,
          latitude: input.latitude,
          longitude: input.longitude,
        },
      });
    };

    const [origin, destination] = await Promise.all([
      upsertLocation(parsed.origin),
      upsertLocation(parsed.destination),
    ]);

    const shipment = await prisma.shipment.create({
      data: {
        tenantId: parsed.tenantId,
        reference: parsed.reference,
        originId: origin.id,
        destinationId: destination.id,
        incoterms: parsed.incoterms,
        commodity: parsed.commodity,
        containerType: parsed.containerType,
        weightKg: parsed.weightKg,
        volumeM3: parsed.volumeM3,
        hazardous: parsed.hazardous,
        valueUsd: parsed.valueUsd,
        earliestPickup: parsed.earliestPickup ? new Date(parsed.earliestPickup) : undefined,
        latestDelivery: parsed.latestDelivery ? new Date(parsed.latestDelivery) : undefined,
        modesPreferred: parsed.modesPreferred,
        priority: parsed.priority,
        currency: parsed.currency,
        clientId: parsed.clientId,
        status: "DRAFT",
      },
      include: {
        origin: true,
        destination: true,
      },
    });

    return NextResponse.json({ shipment }, { status: 201 });
  } catch (err: unknown) {
    if (err instanceof z.ZodError) {
      return NextResponse.json({ error: err.flatten() }, { status: 400 });
    }
    const message = err instanceof Error ? err.message : "Error creating shipment";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
