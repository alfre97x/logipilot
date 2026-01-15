import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";

const BodySchema = z.object({
  routeId: z.string().min(1),
});

type Mode = "SEA" | "AIR" | "ROAD";

type LegForAnalyst = {
  mode: Mode | string;
  originName?: string;
  destinationName?: string;
  distanceKm?: number;
  durationHrs?: number;
};

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id: shipmentId } = await context.params;
    const payload = await req.json();
    const { routeId } = BodySchema.parse(payload);

    // Get shipment + route with legs and endpoints (names)
    const [shipment, route] = await Promise.all([
      prisma.shipment.findUnique({
        where: { id: shipmentId },
        select: {
          id: true,
          reference: true,
          valueUsd: true,
          incoterms: true,
          origin: { select: { name: true } },
          destination: { select: { name: true } },
        },
      }),
      prisma.routeOption.findFirst({
        where: { id: routeId, shipmentId },
        include: {
          legs: {
            include: {
              origin: { select: { name: true } },
              destination: { select: { name: true } },
            },
            orderBy: { id: "asc" },
          },
        },
      }),
    ]);

    if (!shipment) {
      return NextResponse.json({ error: "Shipment not found" }, { status: 404 });
    }
    if (!route) {
      return NextResponse.json({ error: "Route not found for shipment" }, { status: 404 });
    }

    const legsRaw = (route.legs || []) as Array<{
      mode: string;
      origin?: { name?: string | null } | null;
      destination?: { name?: string | null } | null;
      distanceKm?: number | null;
      durationHrs?: number | null;
    }>;

    const legsForAnalyst: LegForAnalyst[] = legsRaw.map((l) => ({
      mode: (l.mode as unknown as Mode) ?? "SEA",
      originName: l.origin?.name ?? undefined,
      destinationName: l.destination?.name ?? undefined,
      distanceKm: l.distanceKm ?? undefined,
      durationHrs: l.durationHrs ?? undefined,
    }));

    const totals = {
      distanceKm: route.totalDistanceKm ?? undefined,
      timeHrs: route.totalTimeHrs ?? undefined,
      costUsd: route.totalCostUsd ?? undefined,
    };

    const origin = req.nextUrl.origin;

    // Call Analyst endpoint
    const analystRes = await fetch(new URL("/api/llm/analyst", origin).toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({
        shipment: {
          reference: shipment.reference,
          originName: shipment.origin?.name ?? undefined,
          destinationName: shipment.destination?.name ?? undefined,
          valueUsd: shipment.valueUsd ?? undefined,
          incoterms: shipment.incoterms ?? undefined,
        },
        totals,
        legs: legsForAnalyst,
      }),
    });

    if (!analystRes.ok) {
      const text = await analystRes.text().catch(() => "");
      return NextResponse.json({ error: `Analyst failed: ${analystRes.status} ${text}` }, { status: 502 });
    }

    const analystJson = (await analystRes.json()) as {
      analysis?: {
        riskScore: number;
        insuranceEstimateUsd?: number;
        narrativeSummary: string;
        alternatives?: Array<{ label: string; rationale: string }>;
        newsHints?: string[];
      };
      note?: string;
    };

    const analysis = analystJson.analysis || {
      riskScore: 35,
      narrativeSummary: "No analyst available.",
      alternatives: [],
      newsHints: [],
    };

    // Fetch news then filter by hints (case-insensitive contains)
    const newsRes = await fetch(new URL("/api/news", origin).toString(), { cache: "no-store" });
    let newsItems: Array<{ id: string; source: string; title: string; url: string; publishedAt: string }> = [];
    if (newsRes.ok) {
      const newsJson = (await newsRes.json()) as { items?: typeof newsItems };
      newsItems = Array.isArray(newsJson.items) ? newsJson.items : [];
    }

    const hints = Array.from(
      new Set([
        ...(analysis.newsHints ?? []),
        shipment.origin?.name ?? "",
        shipment.destination?.name ?? "",
        ...legsForAnalyst.flatMap((l) => [l.originName ?? "", l.destinationName ?? "", (l.mode || "").toString()]),
      ])
    )
      .map((s) => s.toString().trim().toLowerCase())
      .filter(Boolean);

    const relevantNews =
      hints.length === 0
        ? newsItems.slice(0, 10)
        : newsItems.filter((n) => {
            const t = (n.title || "").toLowerCase();
            return hints.some((h) => t.includes(h));
          }).slice(0, 10);

    return NextResponse.json(
      {
        shipment: {
          id: shipment.id,
          reference: shipment.reference,
          originName: shipment.origin?.name ?? undefined,
          destinationName: shipment.destination?.name ?? undefined,
        },
        route: {
          id: route.id,
          label: route.label,
          totals,
          legs: legsForAnalyst,
        },
        analysis,
        news: relevantNews,
      },
      { status: 200 }
    );
  } catch (err: unknown) {
    if (err instanceof z.ZodError) {
      return NextResponse.json({ error: err.flatten() }, { status: 400 });
    }
    const message = err instanceof Error ? err.message : "Enrichment error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
