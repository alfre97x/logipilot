import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";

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

/**
 * GET /api/shipments/[id]
 * Returns shipment with origin/destination, routes (legs), and selectedRoute.
 */
export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const shipmentRaw = await prisma.shipment.findUnique({
      where: { id },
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
    });

    if (!shipmentRaw) {
      return NextResponse.json({ error: "Shipment not found" }, { status: 404 });
    }

    const sh = shipmentRaw as ShipmentRaw;

    const shipment = {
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

    return NextResponse.json({ shipment }, { status: 200 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Error getting shipment";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
