import { NextRequest, NextResponse } from "next/server";

// Returns a simple HTML summary for the route that can be downloaded and printed to PDF by the user.
// Input: { routeId: string }
// It internally calls /api/shipments/[id]/enrich to assemble analysis + news, then renders HTML.
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id: shipmentId } = await context.params;
    const body = (await req.json()) as { routeId?: string };
    if (!body?.routeId) {
      return NextResponse.json({ error: "Missing routeId" }, { status: 400 });
    }

    const origin = req.nextUrl.origin;
    const enrichUrl = new URL(`/api/shipments/${shipmentId}/enrich`, origin);
    const enrichRes = await fetch(enrichUrl.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ routeId: body.routeId }),
    });

    if (!enrichRes.ok) {
      const t = await enrichRes.text().catch(() => "");
      return NextResponse.json({ error: `Enrich failed: ${enrichRes.status} ${t}` }, { status: 502 });
    }

    type Enrich = {
      shipment: { id: string; reference?: string; originName?: string; destinationName?: string };
      route: {
        id: string;
        label: string;
        totals?: { distanceKm?: number; timeHrs?: number; costUsd?: number };
        legs: Array<{
          mode: string;
          originName?: string;
          destinationName?: string;
          distanceKm?: number;
          durationHrs?: number;
        }>;
      };
      analysis: {
        riskScore: number;
        insuranceEstimateUsd?: number;
        narrativeSummary: string;
        alternatives?: Array<{ label: string; rationale: string }>;
      };
      news: Array<{ source: string; title: string; url: string; publishedAt: string }>;
    };

    const data = (await enrichRes.json()) as Enrich;

    const fmt = (n?: number, d = 0) => (typeof n === "number" && Number.isFinite(n) ? n.toFixed(d) : "—");
    const legsHtml = data.route.legs
      .map(
        (l, i) => `
        <tr>
          <td style="padding:6px;border-bottom:1px solid #eee;">${i + 1}</td>
          <td style="padding:6px;border-bottom:1px solid #eee;">${l.originName ?? "—"}</td>
          <td style="padding:6px;border-bottom:1px solid #eee;">${l.destinationName ?? "—"}</td>
          <td style="padding:6px;border-bottom:1px solid #eee;">${l.mode}</td>
          <td style="padding:6px;border-bottom:1px solid #eee; text-align:right">${fmt(l.distanceKm, 0)} km</td>
          <td style="padding:6px;border-bottom:1px solid #eee; text-align:right">${fmt(l.durationHrs, 1)} h</td>
        </tr>`
      )
      .join("");

    const altsHtml =
      data.analysis.alternatives && data.analysis.alternatives.length
        ? data.analysis.alternatives
            .map((a) => `<li><strong>${a.label}</strong> — ${a.rationale}</li>`)
            .join("")
        : "<li>No alternatives suggested.</li>";

    const newsHtml =
      data.news && data.news.length
        ? data.news
            .map(
              (n) =>
                `<li>[${n.source}] <a href="${n.url}" target="_blank" rel="noopener noreferrer">${n.title}</a> — ${new Date(
                  n.publishedAt
                ).toLocaleString()}</li>`
            )
            .join("")
        : "<li>No relevant news found.</li>";

    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Route Summary - ${data.shipment.reference ?? data.shipment.id}</title>
<meta name="viewport" content="width=device-width, initial-scale=1" />
</head>
<body style="font-family: system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; color: #111; padding: 20px;">
  <h1 style="margin:0 0 6px 0;">Route Summary</h1>
  <div style="color:#555; margin-bottom: 12px;">Shipment ${data.shipment.reference ?? data.shipment.id} — ${
      data.shipment.originName ?? "Origin"
    } → ${data.shipment.destinationName ?? "Destination"}</div>

  <h2 style="margin: 12px 0 6px 0;">Candidate: ${data.route.label}</h2>
  <div style="color:#333; margin-bottom: 8px;">
    Totals: ${fmt(data.route.totals?.distanceKm, 0)} km • ${fmt(data.route.totals?.timeHrs, 1)} h ${
      typeof data.route.totals?.costUsd === "number" ? `• $${Math.round(data.route.totals.costUsd).toLocaleString()}` : ""
    }
  </div>

  <table cellspacing="0" cellpadding="0" style="border-collapse:collapse; width:100%; margin: 10px 0 16px 0;">
    <thead>
      <tr>
        <th style="text-align:left; padding:6px; border-bottom:2px solid #222;">#</th>
        <th style="text-align:left; padding:6px; border-bottom:2px solid #222;">Origin</th>
        <th style="text-align:left; padding:6px; border-bottom:2px solid #222;">Destination</th>
        <th style="text-align:left; padding:6px; border-bottom:2px solid #222;">Mode</th>
        <th style="text-align:right; padding:6px; border-bottom:2px solid #222;">Distance</th>
        <th style="text-align:right; padding:6px; border-bottom:2px solid #222;">Duration</th>
      </tr>
    </thead>
    <tbody>${legsHtml}</tbody>
  </table>

  <h3 style="margin: 12px 0 6px 0;">Analysis</h3>
  <div style="margin-bottom:6px;">Risk score: <strong>${data.analysis.riskScore}/100</strong>${
      typeof data.analysis.insuranceEstimateUsd === "number"
        ? ` — Insurance est.: <strong>$${Math.round(data.analysis.insuranceEstimateUsd).toLocaleString()}</strong>`
        : ""
    }</div>
  <div style="white-space:pre-wrap; border-left:3px solid #ddd; padding-left:10px; color:#333; margin-bottom: 10px;">${
    data.analysis.narrativeSummary || "No narrative provided."
  }</div>

  <h3 style="margin: 12px 0 6px 0;">Alternatives</h3>
  <ul>${altsHtml}</ul>

  <h3 style="margin: 12px 0 6px 0;">Relevant news</h3>
  <ul>${newsHtml}</ul>

  <div style="margin-top:14px; color:#666; font-size: 12px;">Generated by LogiPilot — print this page to PDF for sharing.</div>
</body>
</html>`;

    const filename =
      `route-summary-${(data.shipment.reference || data.shipment.id).replace(/[^a-z0-9_-]+/gi, "-")}-${data.route.label
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/gi, "-")}.html`;

    // If the client requests a PDF (Accept header or ?format=pdf), try to render server-side with puppeteer.
    const wantPdf =
      (req.headers.get("accept") || "").includes("application/pdf") ||
      req.nextUrl.searchParams.get("format") === "pdf";

    if (wantPdf) {
      try {
        // Dynamically import puppeteer at runtime to avoid bundling for edge/light environments.
        const { default: puppeteer } = await import("puppeteer");

        const browser = await puppeteer.launch({
          headless: true,
          args: ["--no-sandbox", "--disable-setuid-sandbox"],
        });
        const page = await browser.newPage();
        await page.setContent(html, { waitUntil: "networkidle0" });
        const pdfBuffer: Uint8Array = await page.pdf({ printBackground: true, format: "A4" });
        await browser.close();

        const pdfName = filename.replace(/\.html$/i, ".pdf");
        const pdfBlob = new Blob([pdfBuffer], { type: "application/pdf" });
        return new NextResponse(pdfBlob, {
          status: 200,
          headers: {
            "Content-Type": "application/pdf",
            "Content-Disposition": `attachment; filename="${pdfName}"`,
            "Cache-Control": "no-store",
          },
        });
      } catch {
        // Fall through to HTML JSON response on any failure (keeps feature working without puppeteer).
      }
    }

    return NextResponse.json({ html, filename }, { status: 200 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Export error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
