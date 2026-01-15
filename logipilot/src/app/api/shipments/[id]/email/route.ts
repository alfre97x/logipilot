import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";

// Draft and optionally send an RFQ email to suppliers for a given candidate route.
// Body: { routeId: string, recipients: string[], subject?: string, note?: string }
// Behavior:
//  - Calls /api/shipments/[id]/export to get an HTML summary of the candidate
//  - Builds an email subject/body
//  - If SMTP_* env vars exist and nodemailer is installed, attempts to send
//  - Otherwise returns { draft } so the client can copy/send manually
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: shipmentId } = await context.params;
    const body = (await req.json()) as {
      routeId?: string;
      recipients?: string[];
      subject?: string;
      note?: string;
    };

    if (!body?.routeId) {
      return NextResponse.json({ error: "Missing routeId" }, { status: 400 });
    }

    // Ensure the provided route belongs to this shipment and ACTIVATE it so it shows in Operations.
    // This makes the "send email" action sufficient to move the shipment to Operations even if
    // the client did not separately call select-route.
    try {
      const route = await prisma.routeOption.findUnique({
        where: { id: body.routeId },
        select: { id: true, shipmentId: true },
      });
      if (!route || route.shipmentId !== shipmentId) {
        return NextResponse.json({ error: "Route does not belong to shipment" }, { status: 400 });
      }
      await prisma.shipment.update({
        where: { id: shipmentId },
        data: { selectedRouteId: body.routeId, status: "ACTIVE" },
      });
    } catch {
      // Do not fail the email operation purely because activation failed
    }

    const recipients = Array.isArray(body.recipients)
      ? body.recipients.filter(Boolean)
      : [];

    // Get printable HTML summary
    const origin = req.nextUrl.origin;
    const exportUrl = new URL(`/api/shipments/${shipmentId}/export`, origin);
    const exportRes = await fetch(exportUrl.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ routeId: body.routeId }),
    });

    if (!exportRes.ok) {
      const t = await exportRes.text().catch(() => "");
      return NextResponse.json(
        { error: `Export failed: ${exportRes.status} ${t}` },
        { status: 502 }
      );
    }

    const { html, filename } = (await exportRes.json()) as {
      html: string;
      filename?: string;
    };

    const subject =
      body.subject ||
      `RFQ: Route candidate for shipment ${shipmentId} (${new Date()
        .toISOString()
        .slice(0, 10)})`;

    const textFallback = [
      subject,
      "",
      body?.note ? `Note: ${body.note}` : "",
      "",
      "A printable HTML summary is attached below. If you cannot view HTML, please request a PDF copy.",
    ]
      .filter(Boolean)
      .join("\n");

    // Attempt to send if SMTP is configured and nodemailer is available
    // Support both SMTP_* and EMAIL_SMTP_* variable names
    const host = process.env.SMTP_HOST || process.env.EMAIL_SMTP_HOST;
    const portRaw = process.env.SMTP_PORT || process.env.EMAIL_SMTP_PORT;
    const user = process.env.SMTP_USER || process.env.EMAIL_SMTP_USER;
    const pass = process.env.SMTP_PASS || process.env.EMAIL_SMTP_PASS;
    const from = process.env.SMTP_FROM || process.env.EMAIL_FROM || user;

    const smtpConfigured = !!(host && portRaw && from);
    let sent = false;
    let sendInfo: unknown = undefined;
    let errorReason: string | undefined = undefined;

    if (!smtpConfigured || recipients.length === 0) {
      errorReason = !smtpConfigured ? "SMTP not configured" : "No recipients provided";
      return NextResponse.json({
        sent: false,
        reason: errorReason,
        draft: {
          subject,
          note: body?.note || "",
          html,
          text: textFallback,
          to: recipients,
          filename: filename || "route-summary.html",
        },
      });
    }

    try {
      // Dynamically import nodemailer at runtime. If not installed, fall back to draft-only.
      // @ts-expect-error nodemailer may be optional at runtime (dev/demo without SMTP)
      const nodemailerMod = (await import("nodemailer")) as typeof import("nodemailer");
      type NodemailerLike = { createTransport: (opts: unknown) => { sendMail: (opts: unknown) => Promise<unknown> } };
      const nm: NodemailerLike =
        ((nodemailerMod as unknown as { default?: NodemailerLike }).default) ?? (nodemailerMod as unknown as NodemailerLike);

      const transporter = nm.createTransport({
        host,
        port: Number(portRaw),
        secure: Number(portRaw) === 465, // common SSL port
        auth: user && pass ? { user, pass } : undefined,
      });

      const mailOptions = {
        from,
        to: recipients.join(","),
        subject,
        text: textFallback,
        html:
          (body?.note
            ? `<div style="padding:10px; border-left:3px solid #ddd; margin-bottom:10px; color:#333"><strong>Note:</strong> ${escapeHtmlSafe(
                body.note
              )}</div>`
            : "") + html,
      };

      sendInfo = await transporter.sendMail(mailOptions);
      sent = true;
    } catch (err: unknown) {
      errorReason =
        (err instanceof Error ? err.message : "Failed to send email") +
        " (Is nodemailer installed and SMTP configured?)";
      sent = false;
    }

    return NextResponse.json({
      sent,
      info: sent ? sendInfo : undefined,
      reason: sent ? undefined : errorReason,
      draft: sent
        ? undefined
        : {
            subject,
            note: body?.note || "",
            html,
            text: textFallback,
            to: recipients,
            filename: filename || "route-summary.html",
          },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Email error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * Escape text for safe insertion into HTML content.
 */
function escapeHtmlSafe(s: string) {
  return s
    .replaceAll("&", "&")
    .replaceAll("<", "<")
    .replaceAll(">", ">")
    .replaceAll('"', '"')
    .replaceAll("'", "&#039;");
}

function escapeHtml(s: string) {
  return escapeHtmlSafe(s);
}
