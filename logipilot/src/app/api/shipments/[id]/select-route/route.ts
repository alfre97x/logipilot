import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";

const BodySchema = z.object({
  routeId: z.string(),
  status: z.enum(["PLANNED", "QUOTED", "ACTIVE", "CONFIRMED", "IN_TRANSIT"]).optional(),
});

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    const { id: shipmentId } = await ctx.params;
    const body = await req.json();
    const { routeId, status } = BodySchema.parse(body);
    // Always activate when a route is selected unless caller explicitly upgrades to a later lifecycle
    // e.g. CONFIRMED or IN_TRANSIT. Ignore PLANNED/QUOTED and promote to ACTIVE.
    const effectiveStatus =
      status && ["CONFIRMED", "IN_TRANSIT", "ACTIVE"].includes(status) ? status : "ACTIVE";

    // Verify the route belongs to the shipment
    const route = await prisma.routeOption.findUnique({
      where: { id: routeId },
      select: { id: true, shipmentId: true },
    });

    if (!route || route.shipmentId !== shipmentId) {
      return NextResponse.json({ error: "Route does not belong to shipment" }, { status: 400 });
    }

    // Update selected route and optional status
    const updated = await prisma.shipment.update({
      where: { id: shipmentId },
      data: {
        selectedRouteId: routeId,
        status: effectiveStatus,
      },
      include: {
        selectedRoute: { include: { legs: true } },
      },
    });

    // Compute simple ETA from selected route
    let eta: string | null = null;
    const selected = updated.selectedRoute;
    const legs = selected?.legs ?? [];
    if (legs.length) {
      const latest = Math.max(
        ...legs
          .map((l) => (l.plannedArrival ? new Date(l.plannedArrival).getTime() : 0))
          .filter((t) => Number.isFinite(t))
      );
      if (latest && latest > 0) {
        eta = new Date(latest).toISOString();
      }
    }
    if (!eta && selected?.totalTimeHrs != null) {
      eta = new Date(Date.now() + selected.totalTimeHrs * 3600000).toISOString();
    }

    // Attempt to draft/send confirmation email (recipients optional; falls back to draft)
    let email: unknown = null;
    try {
      const originUrl = req.nextUrl.origin;
      const emailUrl = new URL(`/api/shipments/${shipmentId}/email`, originUrl);
      const emailRes = await fetch(emailUrl.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ routeId }),
      });
      if (emailRes.ok) {
        email = await emailRes.json();
      } else {
        email = { sent: false, reason: `Email endpoint responded ${emailRes.status}` };
      }
    } catch (e: unknown) {
      email = { sent: false, reason: e instanceof Error ? e.message : "Email call failed" };
    }

    return NextResponse.json({ shipment: updated, eta, email }, { status: 200 });
  } catch (err: unknown) {
    if (err instanceof z.ZodError) {
      return NextResponse.json({ error: err.flatten() }, { status: 400 });
    }
    const message = err instanceof Error ? err.message : "Failed to select route";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
