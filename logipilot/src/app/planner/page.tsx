"use client";

import React, { useMemo, useState, useEffect, useRef } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

type Mode = "SEA" | "AIR" | "ROAD";
type Place = { name: string; code?: string | null; latitude: number; longitude: number };
type SpecField = { label: string; value?: string; missing?: boolean };

type PlannerSpec = {
  reference?: string;
  origin?: Place;
  destination?: Place;
  incoterms?: string;
  commodity?: string;
  containerType?: string;
  weightKg?: number;
  volumeM3?: number;
  hazardous?: boolean;
  valueUsd?: number;
  earliestPickup?: string;
  latestDelivery?: string;
  modesPreferred?: Mode[];
  priority?: "cost" | "time" | "balanced";
  constraints?: {
    avoidRegions?: string[];
    maxTranshipments?: number;
    sla?: "soft" | "hard";
  };
};

type PlannerResponse = {
  spec?: PlannerSpec;
  missingFields?: string[];
  questions?: string[];
  notes?: string[];
  message?: string;
};

// Types for inline map + routes (avoid any)
type GeoLine =
  | { type: "LineString"; coordinates: [number, number][] }
  | { type: "MultiLineString"; coordinates: [number, number][][] };

type LegView = {
  geometryGeojson?: GeoLine | null | undefined;
  mode?: Mode | string;
  distanceKm?: number;
  durationHrs?: number;
  originName?: string;
  destinationName?: string;
  plannedDeparture?: string;
  plannedArrival?: string;
};

type RouteView = {
  id?: string;
  label?: string;
  legs: LegView[];
  totals?: { costUsd?: number; timeHrs?: number; distanceKm?: number };
  totalCostUsd?: number;
  totalTimeHrs?: number;
  totalDistanceKm?: number;
};

type ApiLeg = {
  mode?: Mode | string;
  distanceKm?: number;
  durationHrs?: number;
  fuelKg?: number;
  costUsd?: number;
  riskScore?: number;
  geometryGeojson?: unknown;
  plannedDeparture?: string | Date | null;
  plannedArrival?: string | Date | null;
  origin?: { name?: string | null } | null;
  destination?: { name?: string | null } | null;
};

function isGeoLine(u: unknown): u is GeoLine {
  if (!u || typeof u !== "object") return false;
  const t = (u as { type?: unknown }).type;
  return t === "LineString" || t === "MultiLineString";
}

function ChatBubble({ sender, text }: { sender: "user" | "system"; text: string }) {
  const isUser = sender === "user";
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
      <div
        style={{
          width: 28,
          height: 28,
          borderRadius: 6,
          background: isUser ? "#1e293b" : "#0b1220",
          border: "1px solid #1f2937",
          color: "#cbd5e1",
          display: "grid",
          placeItems: "center",
          fontSize: 12,
        }}
        aria-hidden
      >
        {isUser ? "U" : "L"}
      </div>
      <div
        style={{
          background: "#0b1220",
          border: "1px solid #1f2937",
          color: "#e2e8f0",
          borderRadius: 12,
          padding: "8px 10px",
          maxWidth: 560,
        }}
      >
        {text}
      </div>
    </div>
  );
}

export default function PlannerStandalonePage() {
  // Conversation + input
  const [description, setDescription] = useState(""); // free-text shipment description
  const [fileText, setFileText] = useState<string>(""); // MVP: txt/md read client-side
  const [messages, setMessages] = useState<Array<{ sender: "user" | "system"; text: string }>>([]);

  // Analysis result
  const [spec, setSpec] = useState<PlannerSpec | undefined>(undefined);
  const [missing, setMissing] = useState<string[]>([]);
  const [questions, setQuestions] = useState<string[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [analyzing, setAnalyzing] = useState(false);

  // Edit fields inline for a few core values
  const [editMode, setEditMode] = useState(false);

  // Create + routes
  const [creating, setCreating] = useState(false);
  const [createMsg, setCreateMsg] = useState<string>("");
  const [reply, setReply] = useState("");
  const [shipmentId, setShipmentId] = useState<string | null>(null);
  const [routes, setRoutes] = useState<RouteView[]>([]);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);
  const [analyzingRouteId, setAnalyzingRouteId] = useState<string | null>(null);
  const [analyses, setAnalyses] = useState<
    Record<
      string,
      {
        analysis: {
          riskScore: number;
          insuranceEstimateUsd?: number;
          narrativeSummary: string;
          alternatives?: Array<{
            label: string;
            rationale: string;
            action?: { type: string; originPort?: { name: string } };
          }>;
        };
        news: Array<{ id?: string; source: string; title: string; url: string; publishedAt: string }>;
        totals?: { distanceKm?: number; timeHrs?: number; costUsd?: number };
        legs?: Array<{
          mode: string;
          originName?: string;
          destinationName?: string;
          distanceKm?: number;
          durationHrs?: number;
        }>;
      }
    >
  >({});

  const [emailModal, setEmailModal] = useState<{ open: boolean; routeId?: string; emails: string; note: string }>({
    open: false,
    routeId: undefined,
    emails: "",
    note: "",
  });

  const chips = useMemo(() => {
    const out: string[] = [];
    if (missing.includes("incoterms")) out.push("Which Incoterms?");
    if (missing.includes("containerType")) out.push("Container type?");
    if (missing.includes("weightKg")) out.push("Weight (kg)?");
    if (missing.includes("latestDelivery")) out.push("Latest delivery?"); // relative days or date
    return out.length ? out : ["Which Incoterms?", "Container type?", "Latest delivery?"];
  }, [missing]);

  const specList: SpecField[] = useMemo(() => {
    return [
      { label: "Mode(s)", value: (spec?.modesPreferred || []).join(", ") || "SEA" },
      {
        label: "Origin",
        value: spec?.origin
          ? `${spec.origin.name} (${spec.origin.latitude.toFixed(4)}, ${spec.origin.longitude.toFixed(4)})`
          : "",
        missing: !spec?.origin,
      },
      {
        label: "Destination",
        value: spec?.destination
          ? `${spec.destination.name} (${spec.destination.latitude.toFixed(4)}, ${spec.destination.longitude.toFixed(4)})`
          : "",
        missing: !spec?.destination,
      },
      { label: "Incoterms", value: spec?.incoterms || "", missing: !spec?.incoterms },
      { label: "Container", value: spec?.containerType || "" },
      { label: "Weight (kg)", value: spec?.weightKg != null ? String(spec.weightKg) : "" },
      { label: "Value (USD)", value: spec?.valueUsd != null ? String(spec.valueUsd) : "" },
      { label: "Earliest pickup", value: spec?.earliestPickup || "" },
      { label: "Latest delivery", value: spec?.latestDelivery || "" },
      { label: "Priority", value: spec?.priority || "balanced" },
    ];
  }, [spec]);

  function appendMessage(sender: "user" | "system", text: string) {
    setMessages((m) => [...m, { sender, text }]);
  }

  async function handleAnalyze(msgsOverride?: Array<{ sender: "user" | "system"; text: string }>) {
    const combined = [description.trim(), fileText ? `\n\nAttached:\n${fileText}` : ""].join("").trim();
    if (!combined || combined.length < 3) {
      appendMessage("system", "Please provide a short shipment description.");
      return;
    }
    setAnalyzing(true);
    setCreateMsg(""); // clear any past create status
    try {
      appendMessage("user", combined.slice(0, 2000));
      const res = await fetch("/api/llm/planner", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: combined,
          messages: (msgsOverride ?? messages).map((m) => ({ role: m.sender, content: m.text })),
        }),
      });
      if (!res.ok) {
        appendMessage("system", `Planner error: ${res.status}`);
        return;
      }
      const data: PlannerResponse = await res.json();
      if (data.message) appendMessage("system", data.message);
      setSpec(data.spec);
      setMissing(data.missingFields || []);
      setQuestions(data.questions || []);
      setNotes(data.notes || []);
    } catch {
      appendMessage("system", "Planner request failed.");
    } finally {
      setAnalyzing(false);
    }
  }

  // Load shipment with routes and normalize leg geometry
  async function loadRoutes(id: string): Promise<number> {
    try {
      const res = await fetch(`/api/shipments/${id}`, { cache: "no-store" });
      if (!res.ok) return 0;
      const js = await res.json();
      const jsRoutes = (js?.shipment?.routes ?? []) as unknown[];
      const mapped: RouteView[] = jsRoutes.map((rUnknown) => {
        const rObj =
          (rUnknown as {
            legs?: unknown[];
            totalCostUsd?: number;
            totalTimeHrs?: number;
            totalDistanceKm?: number;
            totals?: { costUsd?: number; timeHrs?: number; distanceKm?: number };
          }) || {};
        const legsUnknown = (rObj.legs as unknown[]) ?? [];
        const legs: LegView[] = legsUnknown.map((legUnknown) => {
          const legObj = (legUnknown as ApiLeg) || {};
          const raw = legObj.geometryGeojson;
          let g: GeoLine | null | undefined;
          if (typeof raw === "string") {
            try {
              const parsed = JSON.parse(raw) as unknown;
              if (isGeoLine(parsed)) g = parsed;
            } catch {
              g = undefined;
            }
          } else if (isGeoLine(raw)) {
            g = raw;
          }
          if (!g && spec?.origin && spec?.destination) {
            g = {
              type: "LineString",
              coordinates: [
                [spec.origin.longitude, spec.origin.latitude],
                [spec.destination.longitude, spec.destination.latitude],
              ],
            };
          }
          return {
            geometryGeojson: g,
            mode: legObj.mode,
            distanceKm: legObj.distanceKm,
            durationHrs: legObj.durationHrs,
            originName: legObj.origin?.name ?? undefined,
            destinationName: legObj.destination?.name ?? undefined,
            plannedDeparture:
              typeof legObj.plannedDeparture === "string"
                ? legObj.plannedDeparture
                : legObj.plannedDeparture instanceof Date
                ? legObj.plannedDeparture.toISOString()
                : undefined,
            plannedArrival:
              typeof legObj.plannedArrival === "string"
                ? legObj.plannedArrival
                : legObj.plannedArrival instanceof Date
                ? legObj.plannedArrival.toISOString()
                : undefined,
          };
        });
        return {
          id: (rObj as { id?: string }).id,
          label: (rObj as { label?: string }).label,
          legs,
          totals: rObj.totals as { costUsd?: number; timeHrs?: number; distanceKm?: number } | undefined,
          totalCostUsd: rObj.totalCostUsd as number | undefined,
          totalTimeHrs: rObj.totalTimeHrs as number | undefined,
          totalDistanceKm: rObj.totalDistanceKm as number | undefined,
        };
      });
      setRoutes(mapped);
      return mapped.length;
    } catch {
      return 0;
    }
  }

  // Tiny helpers to draw GeoJSON lines as SVG path
  function getAllCoords(legs: LegView[]): [number, number][][] {
    const out: [number, number][][] = [];
    for (const leg of legs || []) {
      const g = leg?.geometryGeojson;
      if (!g) continue;
      if (g.type === "LineString" && Array.isArray(g.coordinates)) {
        out.push(g.coordinates as [number, number][]);
      } else if (g.type === "MultiLineString" && Array.isArray(g.coordinates)) {
        for (const ls of g.coordinates) out.push(ls as [number, number][]);
      }
    }
    return out;
  }
  function bounds(coords: [number, number][][]) {
    let minX = 180, minY = 90, maxX = -180, maxY = -90;
    for (const seg of coords) {
      for (const [x, y] of seg) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
    if (minX === 180) return { minX: -10, minY: -10, maxX: 10, maxY: 10 };
    return { minX, minY, maxX, maxY };
  }
  function buildPathD(legs: LegView[], width = 560, height = 220, pad = 10) {
    const segs = getAllCoords(legs);
    const b = bounds(segs);
    const w = Math.max(1, b.maxX - b.minX);
    const h = Math.max(1, b.maxY - b.minY);
    const sx = (width - 2 * pad) / w;
    const sy = (height - 2 * pad) / h;
    const s = Math.min(sx, sy);
    const tx = (width - s * w) / 2 - s * b.minX;
    const ty = (height - s * h) / 2 - s * b.minY;
    const parts: string[] = [];
    for (const seg of segs) {
      for (let i = 0; i < seg.length; i++) {
        const [lon, lat] = seg[i];
        const x = s * lon + tx;
        const y = height - (s * lat + ty); // flip Y
        parts.push((i === 0 ? "M" : "L") + x.toFixed(1) + " " + y.toFixed(1));
      }
    }
    return { d: parts.join(" "), width, height };
  }

  const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

  async function handleEnrich(routeId: string) {
    if (!shipmentId) return;
    setAnalyzingRouteId(routeId);
    try {
      const res = await fetch(`/api/shipments/${shipmentId}/enrich`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ routeId }),
      });
      if (!res.ok) {
        console.error("Enrich failed", await res.text().catch(() => ""));
        return;
      }
      const data = (await res.json()) as {
        analysis: {
          riskScore: number;
          insuranceEstimateUsd?: number;
          narrativeSummary: string;
          alternatives?: Array<{
            label: string;
            rationale: string;
            action?: { type: string; originPort?: { name: string } };
          }>;
        };
        news: Array<{ id?: string; source: string; title: string; url: string; publishedAt: string }>;
        route?: {
          totals?: { distanceKm?: number; timeHrs?: number; costUsd?: number };
          legs?: Array<{
            mode: string;
            originName?: string;
            destinationName?: string;
            distanceKm?: number;
            durationHrs?: number;
          }>;
        };
      };
      setAnalyses((m) => ({
        ...m,
        [routeId]: {
          analysis: data.analysis,
          news: data.news ?? [],
          totals: data.route?.totals,
          legs: data.route?.legs,
        },
      }));
    } catch (e) {
      console.error(e);
    } finally {
      setAnalyzingRouteId(null);
    }
  }

  function getActionFromAlternative(
    alt: { label?: string; action?: unknown }
  ): { type: string; originPort?: { name: string } } | null {
    if (
      alt &&
      alt.action &&
      typeof alt.action === "object" &&
      !Array.isArray(alt.action) &&
      "type" in (alt.action as Record<string, unknown>)
    ) {
      return alt.action as { type: string; originPort?: { name: string } };
    }
    if (typeof alt?.label === "string") {
      const lbl = alt.label.toLowerCase();
      if (lbl.startsWith("origin port swap")) {
        const idx = alt.label.indexOf(":");
        if (idx >= 0) {
          const rest = alt.label.slice(idx + 1).trim();
          const first = rest.split(",")[0]?.trim();
          if (first) return { type: "origin_port_swap", originPort: { name: first } };
        }
      }
    }
    return null;
  }

  async function handleApplyAlternative(alt: { label?: string; action?: unknown }) {
    if (!shipmentId) return;

    // Build a valid action payload. Accept either proper object from analyst or coerce from label.
    let payloadAction: { type: string; originPort?: { name: string } } | null = null;

    if (alt && alt.action && typeof alt.action === "object" && !Array.isArray(alt.action) && "type" in (alt.action as Record<string, unknown>)) {
      payloadAction = alt.action as { type: string; originPort?: { name: string } };
    } else if (typeof alt?.label === "string") {
      const lbl = alt.label.toLowerCase();
      if (lbl.startsWith("origin port swap")) {
        // Parse first port name after ":" and before ","
        const idx = alt.label.indexOf(":");
        if (idx >= 0) {
          const rest = alt.label.slice(idx + 1).trim();
          const first = rest.split(",")[0]?.trim();
          if (first) payloadAction = { type: "origin_port_swap", originPort: { name: first } };
        }
      }
    }

    if (!payloadAction) {
      setCreateMsg("This alternative isn't actionable yet. Try another one.");
      return;
    }

    try {
      const res = await fetch(`/api/shipments/${shipmentId}/alternatives/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: payloadAction }),
      });
      if (!res.ok) {
        console.error("Apply alternative failed", await res.text().catch(() => ""));
        setCreateMsg("Apply alternative failed. Please try a different alternative.");
        return;
      }
      await loadRoutes(shipmentId);
      setCreateMsg("Alternative generated as a new candidate.");
    } catch (e) {
      console.error(e);
      setCreateMsg("Unexpected error applying alternative.");
    }
  }

  // Download server-side PDF when available, fallback to HTML file
  async function handleExport(routeId: string) {
    if (!shipmentId) return;
    try {
      const res = await fetch(`/api/shipments/${shipmentId}/export?format=pdf`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/pdf, application/json",
        },
        body: JSON.stringify({ routeId }),
      });
      if (!res.ok) {
        console.error("Export failed", await res.text().catch(() => ""));
        return;
      }
      const ct = res.headers.get("content-type") || "";
      if (ct.includes("application/pdf")) {
        const blob = await res.blob();
        const cd = res.headers.get("content-disposition") || "";
        const m = /filename="([^"]+)"/i.exec(cd || "");
        const filename = m?.[1] || "route-summary.pdf";
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } else {
        const data = (await res.json()) as { html: string; filename?: string };
        const blob = new Blob([data.html], { type: "text/html;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = data.filename || "route-summary.html";
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      }
    } catch (e) {
      console.error(e);
    }
  }

  // Open in-app modal to collect RFQ recipients and optional note
  function handleSendRfqPrompt(routeId: string) {
    if (!shipmentId) return;
    setEmailModal({ open: true, routeId, emails: "", note: "" });
  }
  
  // Send RFQ from modal, then export summary and navigate to Operations
  async function handleEmailSend() {
    if (!shipmentId || !emailModal.routeId) return;
    const recipients = (emailModal.emails || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await fetch(`/api/shipments/${shipmentId}/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ routeId: emailModal.routeId, recipients, note: emailModal.note || undefined }),
      });
      await handleExport(emailModal.routeId);
      setEmailModal({ open: false, routeId: undefined, emails: "", note: "" });
      window.location.assign("/operations");
    } catch (e) {
      console.error(e);
    }
  }

  async function onFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;

    const name = f.name.toLowerCase();
    const isText = /\.(txt|md)$/.test(name);
    const isPdf = name.endsWith(".pdf");
    const isDocx = name.endsWith(".docx");

    try {
      if (isText) {
        const text = await f.text();
        setFileText(text || "");
        appendMessage("system", `Attached text '${f.name}' (${text.length} chars).`);
        return;
      }

      if (isPdf || isDocx) {
        const fd = new FormData();
        fd.append("files", f);
        const res = await fetch("/api/llm/ingest", {
          method: "POST",
          body: fd,
        });
        if (!res.ok) {
          appendMessage("system", `File ingest failed (${res.status}).`);
          return;
        }
        const data = (await res.json()) as { mergedText?: string; texts?: Array<{ name: string; text: string }> };
        const merged = data?.mergedText || "";
        setFileText(merged);
        appendMessage("system", `Attached ${isPdf ? "PDF" : "DOCX"} '${f.name}' (${merged.length} chars).`);
        return;
      }

      appendMessage("system", "Unsupported file type. Please upload .txt, .md, .pdf, or .docx.");
    } catch {
      appendMessage("system", "Failed to read/ingest the file.");
    }
  }

  function updateSpecField<K extends keyof PlannerSpec>(key: K, value: PlannerSpec[K]) {
    setSpec((s) => ({ ...(s || {}), [key]: value }));
  }

  function canCreate(): boolean {
    if (!spec) return false;
    const required: (keyof PlannerSpec)[] = ["origin", "destination"];
    const isMissing = <K extends keyof PlannerSpec>(s: PlannerSpec, key: K): boolean => {
      const v = s[key];
      return v == null || (typeof v === "string" && v.trim() === "");
    };
    return required.every((k) => !isMissing(spec, k));
  }

  async function handleCreateAndGenerate() {
    if (!spec) return;
    if (!canCreate()) {
      setCreateMsg("Missing required fields. Refine description and Analyze again, or Edit fields.");
      return;
    }
    const origin = spec.origin!;
    const destination = spec.destination!;

    setCreating(true);
    setCreateMsg(""); // reset

    try {
      const modesStr = spec.modesPreferred && spec.modesPreferred.length ? spec.modesPreferred.join(",") : "SEA,ROAD";

      // Build CreateShipment payload (server provides defaults for some)
      const payload = {
        tenantId: "default",
        reference: spec.reference || undefined,
        origin: {
          name: origin.name,
          type: "GENERIC" as const,
          code: origin.code || undefined,
          latitude: origin.latitude,
          longitude: origin.longitude,
        },
        destination: {
          name: destination.name,
          type: "GENERIC" as const,
          code: destination.code || undefined,
          latitude: destination.latitude,
          longitude: destination.longitude,
        },
        incoterms: spec.incoterms,
        commodity: spec.commodity || "General cargo",
        containerType: spec.containerType || "40GP",
        weightKg: spec.weightKg ?? 1000,
        volumeM3: spec.volumeM3,
        hazardous: spec.hazardous ?? false,
        valueUsd: spec.valueUsd ?? 0,
        earliestPickup: spec.earliestPickup || undefined,
        latestDelivery: spec.latestDelivery || undefined,
        modesPreferred: modesStr,
        priority: spec.priority || "balanced",
        currency: "USD",
      };

      const res = await fetch("/api/shipments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        setCreateMsg(`Create shipment failed: ${res.status} ${txt}`);
        return;
      }
      const created = await res.json();
      const shipmentId: string | undefined = created?.shipment?.id;
      if (!shipmentId) {
        setCreateMsg("Shipment created but response missing id.");
        return;
      }
      setShipmentId(shipmentId);
      setCreateMsg("Shipment created. Generating routes…");

      // Clear current routes before generating
      setRoutes([]);
      setSelectedIdx(null);

      const r = await fetch("/api/shipments/route", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shipmentId, count: 3 }),
      });
      if (!r.ok) {
        const t2 = await r.text().catch(() => "");
        setCreateMsg(`Routes generation failed: ${r.status} ${t2}`);
        return;
      }

      // Try to use routes returned by the generator immediately
      const createdResp = await r.json().catch(() => null as unknown);
      const createdRoutesRaw = ((createdResp as { routes?: unknown[] } | null)?.routes ?? []) as unknown[];
      if (createdRoutesRaw.length > 0) {
        const mappedNow: RouteView[] = createdRoutesRaw.map((rUnknown) => {
          const rObj = (rUnknown as Record<string, unknown>) || {};
          const legsUnknown = (rObj["legs"] as unknown[]) ?? [];
          const legs: LegView[] = legsUnknown.map((legUnknown) => {
            const legObj = (legUnknown as ApiLeg) || {};
            const raw = legObj.geometryGeojson;
            let g: GeoLine | null | undefined;
            if (typeof raw === "string") {
              try {
                const parsed = JSON.parse(raw as string) as unknown;
                if (isGeoLine(parsed)) g = parsed;
              } catch {
                g = undefined;
              }
            } else if (isGeoLine(raw)) {
              g = raw;
            }
            if (!g && spec?.origin && spec?.destination) {
              g = {
                type: "LineString",
                coordinates: [
                  [spec.origin.longitude, spec.origin.latitude],
                  [spec.destination.longitude, spec.destination.latitude],
                ],
              };
            }
            return {
              geometryGeojson: g,
              mode: legObj.mode,
              distanceKm: legObj.distanceKm,
              durationHrs: legObj.durationHrs,
              originName: legObj.origin?.name ?? undefined,
              destinationName: legObj.destination?.name ?? undefined,
              plannedDeparture:
                typeof legObj.plannedDeparture === "string"
                  ? legObj.plannedDeparture
                  : legObj.plannedDeparture instanceof Date
                  ? legObj.plannedDeparture.toISOString()
                  : undefined,
              plannedArrival:
                typeof legObj.plannedArrival === "string"
                  ? legObj.plannedArrival
                  : legObj.plannedArrival instanceof Date
                  ? legObj.plannedArrival.toISOString()
                  : undefined,
            };
          });
          const totals = {
            costUsd: (rObj["totalCostUsd"] as number | undefined) ?? undefined,
            timeHrs: (rObj["totalTimeHrs"] as number | undefined) ?? undefined,
            distanceKm: (rObj["totalDistanceKm"] as number | undefined) ?? undefined,
          };
          return {
            id: (rObj as { id?: string }).id,
            label: (rObj as { label?: string }).label,
            legs,
            totals,
            totalCostUsd: totals.costUsd,
            totalTimeHrs: totals.timeHrs,
            totalDistanceKm: totals.distanceKm,
          };
        });
        setRoutes(mappedNow);
        setSelectedIdx(0);
        setCreateMsg(`Found ${mappedNow.length} routes.`);
        await loadRoutes(shipmentId);
        return;
      }

      // Poll for routes up to 6 times to account for async persistence
      let n = 0;
      for (let i = 0; i < 6; i++) {
        n = await loadRoutes(shipmentId);
        if (n > 0) break;
        setCreateMsg(`Waiting for routes… (${i + 1}/6)`);
        await sleep(700);
      }
      if (n > 0) {
        setSelectedIdx(0);
        setCreateMsg(`Found ${n} routes.`);
      } else {
        // Final client-side fallback route so user sees a preview even if persistence lags or generation failed
        if (spec?.origin && spec?.destination) {
          const fallback: RouteView = {
            legs: [
              {
                geometryGeojson: {
                  type: "LineString",
                  coordinates: [
                    [spec.origin.longitude, spec.origin.latitude],
                    [spec.destination.longitude, spec.destination.latitude],
                  ],
                },
              },
            ],
            totals: undefined,
            totalCostUsd: undefined,
            totalTimeHrs: undefined,
            totalDistanceKm: undefined,
          };
          setRoutes([fallback]);
          setSelectedIdx(0);
          setCreateMsg("No routes returned yet; showing a provisional straight-line preview.");
        } else {
          setCreateMsg("No routes found yet. Try again in a moment.");
        }
      }
    } catch {
      setCreateMsg("Unexpected error creating shipment or generating routes.");
    } finally {
      setCreating(false);
    }
  }

  async function handleReplySend() {
    const content = reply.trim();
    if (!content) return;
    const nextMsgs: Array<{ sender: "user" | "system"; text: string }> = [
      ...messages,
      { sender: "user", text: content },
    ];
    setMessages(nextMsgs);
    setReply("");
    await handleAnalyze(nextMsgs);
  }

  return (
    <section className="card" style={{ gridColumn: "1 / -1", width: "100%" }}>
      {/* Top header showing page title */}
      <div className="card-header" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div>
          <div className="card-title">AI Planner</div>
          <div className="card-subtitle">
            Provide a description (and optional text file). I’ll clarify, extract a spec, then create a draft and generate routes.
          </div>
        </div>
        <div className="pill-soft">Standalone</div>
      </div>

      {/* Input panel */}
      <div className="card" style={{ marginTop: 10 }}>
        <div className="card-header" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div className="card-title">Describe your shipment</div>
          <div className="pill-soft" style={{ marginLeft: "auto" }}>{analyzing ? "Analyzing…" : "Ready"}</div>
        </div>
        <div style={{ display: "grid", gap: 8, padding: 12 }}>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Example: Ship 40HC machinery from Shanghai to Rotterdam. Value $50k. Delivery within 20 days. Avoid Red Sea."
            rows={4}
            style={{
              width: "100%",
              resize: "vertical",
              background: "#0f172a",
              color: "#e2e8f0",
              border: "1px solid #334155",
              borderRadius: 8,
              padding: 8,
              outline: "none",
            }}
          />
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <label className="pill-soft" htmlFor="planner-file">Attach .txt/.md/.pdf/.docx</label>
            <input id="planner-file" type="file" accept=".txt,.md,.pdf,.docx" onChange={onFileChange} />
            <button className="primary-btn" onClick={() => handleAnalyze()} disabled={analyzing}>
              {analyzing ? "Analyzing…" : "Analyze"}
            </button>
          </div>
        </div>
      </div>

      {/* Q&A / Conversation */}
      <div className="card" style={{ marginTop: 10 }}>
        <div className="card-header" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div className="card-title">Conversation</div>
        </div>
        <div style={{ padding: 12, display: "grid", gap: 8 }}>
          {messages.length === 0 && <div className="pill-soft">No messages yet. Write a description and click Analyze.</div>}
          {messages.map((m, i) => <ChatBubble key={i} sender={m.sender} text={m.text} />)}
          {questions.length > 0 && (
            <div style={{ display: "grid", gap: 6 }}>
              <div className="section-label">Clarifying questions</div>
              <ul style={{ margin: 0, paddingLeft: 16 }}>
                {questions.map((q, idx) => (
                  <li key={idx} style={{ color: "#e2e8f0" }}>{q}</li>
                ))}
              </ul>
              <div className="pill-soft">Tip: Add answers to the description above and click Analyze again.</div>
            </div>
          )}
          {notes.length > 0 && (
            <div style={{ display: "grid", gap: 6 }}>
              <div className="section-label">Notes</div>
              <ul style={{ margin: 0, paddingLeft: 16 }}>
                {notes.map((n, idx) => (
                  <li key={idx} style={{ color: "#e2e8f0" }}>{n}</li>
                ))}
              </ul>
            </div>
          )}

          <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
            <div className="section-label">Reply</div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <textarea
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                rows={2}
                placeholder="Answer clarifying questions here…"
                style={{
                  flex: "1 1 320px",
                  minWidth: 280,
                  background: "#0f172a",
                  color: "#e2e8f0",
                  border: "1px solid #334155",
                  borderRadius: 8,
                  padding: 8,
                  outline: "none",
                }}
              />
              <button className="primary-btn" onClick={handleReplySend} disabled={analyzing}>
                {analyzing ? "Analyzing…" : "Reply & Analyze"}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Extracted Spec */}
      <div className="card" style={{ marginTop: 10 }}>
        <div className="card-header" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div className="card-title">Extracted Spec</div>
          <div style={{ marginLeft: "auto" }}>
            <button
              className="ghost-btn"
              onClick={() => setEditMode((v) => !v)}
              title="Toggle edit fields (some core fields only)"
            >
              {editMode ? "Done" : "Edit fields"}
            </button>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, padding: 12 }}>
          {specList.map((f) => (
            <div
              key={f.label}
              style={{
                border: "1px solid " + (f.missing ? "#7c2d12" : "#1f2937"),
                background: f.missing ? "rgba(124,45,18,0.15)" : "transparent",
                borderRadius: 8,
                padding: 8,
              }}
            >
              <div style={{ fontSize: 12, color: "#94a3b8" }}>{f.label}</div>
              {!editMode ? (
                <div style={{ fontWeight: 600, color: f.missing ? "#fca5a5" : "#e2e8f0" }}>{f.value ? f.value : "—"}</div>
              ) : (
                <SpecEditorField label={f.label} spec={spec} onChange={updateSpecField} />
              )}
            </div>
          ))}
        </div>

        <div style={{ display: "flex", gap: 8, padding: 12 }}>
          <button
            className="primary-btn"
            onClick={handleCreateAndGenerate}
            disabled={creating || !canCreate()}
            title={!canCreate() ? "Missing required fields" : "Create shipment and generate routes"}
          >
            {creating ? "Working…" : "Confirm → Create Shipment & Generate Routes"}
          </button>
          {!canCreate() && (
            <div className="pill-soft" style={{ color: "#f59e0b" }}>
              Missing: {missing.join(", ") || "—"}
            </div>
          )}
          {createMsg && <div className="pill-soft">{createMsg}</div>}
        </div>
      </div>
      {/* Generated Routes inline preview */}
      {routes.length > 0 && (
        <div className="card" style={{ marginTop: 10 }}>
          <div className="card-header" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div className="card-title">Generated routes</div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "280px 1fr", gap: 10, padding: 12 }}>
            {/* Routes list */}
            <div style={{ display: "grid", gap: 8 }}>
              {routes.map((r, i) => {
                const sel = i === (selectedIdx ?? -1);
                const open = i === (expandedIdx ?? -1);
                const cost = r.totalCostUsd ?? r.totals?.costUsd ?? undefined;
                const timeH = r.totalTimeHrs ?? r.totals?.timeHrs ?? undefined;
                const dist = r.totalDistanceKm ?? r.totals?.distanceKm ?? undefined;
                return (
                  <div key={i} style={{ border: "1px solid #1f2937", borderRadius: 8, overflow: "hidden" }}>
                    <button
                      className="ghost-btn"
                      style={{
                        width: "100%",
                        textAlign: "left",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        borderColor: sel ? "rgba(129,140,248,0.9)" : undefined,
                        background: sel ? "rgba(30,41,59,0.9)" : undefined,
                      }}
                      onClick={() => {
                        setSelectedIdx(i);
                        setExpandedIdx(open ? null : i);
                      }}
                      aria-expanded={open}
                    >
                      <div>
                        Candidate {i + 1}
                        <div style={{ fontSize: 12, color: "#9ca3af" }}>
                          {cost != null ? ` • $${Math.round(cost).toLocaleString()}` : ""}{" "}
                          {timeH != null ? ` • ${Math.round(timeH)}h` : ""}{" "}
                          {dist != null ? ` • ${Math.round(dist)} km` : ""}
                        </div>
                      </div>
                      <div aria-hidden style={{ fontSize: 16, transform: open ? "rotate(90deg)" : "none" }}>▸</div>
                    </button>
                    <div className="tag-row" style={{ padding: "6px 10px", borderTop: "1px solid #1f2937" }}>
                      <button
                        className="ghost-btn"
                        onClick={() => {
                          const rid = (routes[i] && routes[i].id) || undefined;
                          if (!shipmentId || !rid) return;
                          handleEnrich(rid);
                        }}
                        disabled={routes[i]?.id ? analyzingRouteId === routes[i]?.id : true}
                        title="Analyze risk, alternatives and news"
                      >
                        {routes[i]?.id && analyzingRouteId === routes[i]?.id ? "Analyzing…" : "Enrich & analyze"}
                      </button>
                      <button
                        className="ghost-btn"
                        onClick={() => {
                          const rid = (routes[i] && routes[i].id) || undefined;
                          if (!shipmentId || !rid) return;
                          handleSendRfqPrompt(rid);
                        }}
                        title="Send RFQ email and generate PDF"
                      >
                        Choose alternative
                      </button>
                    </div>
                    {open && (
                      <div style={{ padding: 10, background: "rgba(2,6,23,0.35)", borderTop: "1px solid #1f2937" }}>
                        <LegTimeline
                          legs={r.legs || []}
                          fallbackOriginName={spec?.origin?.name}
                          fallbackDestinationName={spec?.destination?.name}
                        />
                      </div>
                    )}
                    {r.id && analyses[r.id] && (
                      <div style={{ marginLeft: 8, border: "1px solid #1f2937", borderRadius: 8, padding: 10, background: "rgba(2,6,23,0.35)" }}>
                        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
                          <div style={{ fontWeight: 700, color: "#e2e8f0" }}>Analysis</div>
                          <div className="tag-row">
                            <button className="ghost-btn" onClick={() => r.id && handleExport(r.id)} title="Download printable summary">
                              Download PDF
                            </button>
                          </div>
                        </div>
                        <div style={{ color: "#9ca3af", fontSize: 12, marginTop: 4 }}>
                          Risk: <strong>{analyses[r.id].analysis.riskScore}/100</strong>
                          {typeof analyses[r.id].analysis.insuranceEstimateUsd === "number" ? (
                            <> • Insurance est.: <strong>${Math.round(analyses[r.id].analysis.insuranceEstimateUsd!).toLocaleString()}</strong></>
                          ) : null}
                        </div>
                        <div style={{ whiteSpace: "pre-wrap", color: "#cbd5e1", marginTop: 6 }}>
                          {analyses[r.id].analysis.narrativeSummary}
                        </div>
                        <div style={{ marginTop: 8 }}>
                          <div style={{ color: "#94a3b8", fontSize: 12, marginBottom: 4 }}>Alternatives</div>
                          <ul style={{ margin: 0, paddingLeft: 16, color: "#e2e8f0" }}>
                            {(analyses[r.id].analysis.alternatives ?? []).length > 0 ? (
                              analyses[r.id].analysis.alternatives!.map((a, idx) => (
                                <li key={idx} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                  <span><strong>{a.label}</strong> — {a.rationale}</span>
                                  {getActionFromAlternative(a) ? (
                                    <button
                                      className="ghost-btn"
                                      onClick={() => handleApplyAlternative(a)}
                                      title="Generate a new candidate route from this alternative"
                                    >
                                      Generate candidate
                                    </button>
                                  ) : null}
                                </li>
                              ))
                            ) : (
                              <li>None</li>
                            )}
                          </ul>
                        </div>
                        <div style={{ marginTop: 8 }}>
                          <div style={{ color: "#94a3b8", fontSize: 12, marginBottom: 4 }}>Relevant news</div>
                          <ul style={{ margin: 0, paddingLeft: 16 }}>
                            {(analyses[r.id].news ?? []).length > 0 ? (
                              analyses[r.id].news.map((n, idx) => (
                                <li key={n.id ?? idx}>
                                  <a href={n.url} target="_blank" rel="noreferrer" style={{ color: "#93c5fd", textDecoration: "none" }}>
                                    [{n.source}] {n.title}
                                  </a>{" "}
                                  <span style={{ color: "#64748b", fontSize: 12 }}>{new Date(n.publishedAt).toLocaleString()}</span>
                                </li>
                              ))
                            ) : (
                              <li style={{ color: "#94a3b8" }}>No items</li>
                            )}
                          </ul>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Map preview */}
            <div style={{ border: "1px solid #1f2937", borderRadius: 10, padding: 8 }}>
              {selectedIdx != null && routes[selectedIdx] ? (
                (() => {
                  const legs = routes[selectedIdx].legs || [];
                  return (<MapPreview legs={legs} />);
                })()
              ) : (
                <div className="pill-soft">Select a route to preview the map.</div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* In-app RFQ modal */}
      {emailModal.open && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.5)",
            display: "grid",
            placeItems: "center",
            zIndex: 50,
          }}
        >
          <div
            className="card"
            style={{ width: 520, background: "#0b1220", border: "1px solid #1f2937", borderRadius: 10, padding: 12 }}
          >
            <div className="card-header" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <div className="card-title">Send RFQ</div>
              <button
                className="ghost-btn"
                onClick={() => setEmailModal({ open: false, routeId: undefined, emails: "", note: "" })}
                aria-label="Close"
              >
                Close
              </button>
            </div>
            <div style={{ display: "grid", gap: 8, padding: 8 }}>
              <label style={{ fontSize: 12, color: "#94a3b8" }}>Recipients (comma-separated)</label>
              <input
                className="field-input"
                placeholder="a@company.com, b@company.com"
                value={emailModal.emails}
                onChange={(e) => setEmailModal((m) => ({ ...m, emails: e.target.value }))}
              />
              <label style={{ fontSize: 12, color: "#94a3b8" }}>Note (optional)</label>
              <textarea
                className="field-input"
                rows={3}
                placeholder="Add a short note for suppliers (optional)"
                value={emailModal.note}
                onChange={(e) => setEmailModal((m) => ({ ...m, note: e.target.value }))}
              />
              <div className="tag-row" style={{ justifyContent: "flex-end" }}>
                <button
                  className="ghost-btn"
                  onClick={() => setEmailModal({ open: false, routeId: undefined, emails: "", note: "" })}
                >
                  Cancel
                </button>
                <button className="primary-btn" onClick={handleEmailSend} disabled={!emailModal.emails.trim()}>
                  Send & Download
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function MapPreview({ legs }: { legs: LegView[] }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;

    if (!mapRef.current) {
      mapRef.current = new maplibregl.Map({
        container: containerRef.current,
        style: "https://demotiles.maplibre.org/style.json",
        center: [0, 20],
        zoom: 1.2,
        attributionControl: { compact: true },
      });
    }

    const map = mapRef.current!;
    const features: {
      type: "Feature";
      geometry: { type: "LineString"; coordinates: [number, number][] };
      properties: Record<string, unknown>;
    }[] = [];
    const bounds = new maplibregl.LngLatBounds();

    for (const leg of legs || []) {
      const g = leg?.geometryGeojson;
      if (!g) continue;
      if (g.type === "LineString" && Array.isArray(g.coordinates)) {
        features.push({
          type: "Feature",
          geometry: { type: "LineString", coordinates: g.coordinates },
          properties: {},
        });
        for (const [lon, lat] of g.coordinates) bounds.extend([lon, lat]);
      } else if (g.type === "MultiLineString" && Array.isArray(g.coordinates)) {
        for (const ls of g.coordinates) {
          features.push({
            type: "Feature",
            geometry: { type: "LineString", coordinates: ls },
            properties: {},
          });
          for (const [lon, lat] of ls) bounds.extend([lon, lat]);
        }
      }
    }

    const fc: { type: "FeatureCollection"; features: typeof features } = {
      type: "FeatureCollection",
      features,
    };
    const sourceId = "route-src";
    const layerId = "route-layer";

    const ensureLayer = () => {
      if (map.getSource(sourceId)) {
        (map.getSource(sourceId) as maplibregl.GeoJSONSource).setData(fc);
      } else {
        map.addSource(sourceId, { type: "geojson", data: fc });
        map.addLayer({
          id: layerId,
          type: "line",
          source: sourceId,
          paint: { "line-color": "#60a5fa", "line-width": 3 },
        });
      }
      if (!bounds.isEmpty()) {
        map.fitBounds(bounds, { padding: 30, animate: true, maxZoom: 6 });
      }
    };

    if (map.isStyleLoaded()) {
      ensureLayer();
    } else {
      const onLoad = () => {
        ensureLayer();
        map.off("load", onLoad);
      };
      map.on("load", onLoad);
    }
  }, [legs]);

  return (
    <div
      ref={containerRef}
      style={{ width: "100%", height: 260, borderRadius: 10, overflow: "hidden" }}
    />
  );
}

/**
 * Vertical roadmap of legs for an expanded candidate
 */
function LegTimeline({
  legs,
  fallbackOriginName,
  fallbackDestinationName,
}: {
  legs: LegView[];
  fallbackOriginName?: string;
  fallbackDestinationName?: string;
}) {
  const modeBadge = (m?: string) => {
    const bg =
      m === "SEA" ? "#1d4ed8" : m === "AIR" ? "#7c3aed" : m === "ROAD" ? "#059669" : "#4b5563";
    const label = m ?? "—";
    return (
      <span
        style={{
          background: bg,
          color: "white",
          fontSize: 11,
          borderRadius: 6,
          padding: "2px 6px",
          marginLeft: 6,
        }}
      >
        {label}
      </span>
    );
  };

  const fmtNum = (n?: number, d = 0) => (typeof n === "number" ? n.toFixed(d) : "—");

  return (
    <div style={{ display: "grid", gap: 10 }}>
      {legs.map((leg, idx) => {
        const isLast = idx === legs.length - 1;
        const on = leg.originName || (idx === 0 ? fallbackOriginName : undefined) || "Origin";
        const dn = leg.destinationName || (isLast ? fallbackDestinationName : undefined) || "Destination";
        return (
          <div key={idx} style={{ display: "grid", gridTemplateColumns: "14px 1fr", gap: 10 }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
              <div
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 999,
                  background: "#60a5fa",
                  marginTop: 2,
                }}
              />
              {!isLast && <div style={{ width: 2, flex: 1, background: "#334155", marginTop: 4 }} />}
            </div>
            <div>
              <div style={{ color: "#e2e8f0", fontWeight: 600 }}>
                {on} → {dn}
                {modeBadge(typeof leg.mode === "string" ? leg.mode : undefined)}
              </div>
              <div style={{ color: "#9ca3af", fontSize: 12 }}>
                {leg.distanceKm != null ? `${fmtNum(leg.distanceKm, 0)} km` : "—"} •{" "}
                {leg.durationHrs != null ? `${fmtNum(leg.durationHrs, 1)} h` : "—"}
              </div>
              {(leg.plannedDeparture || leg.plannedArrival) && (
                <div style={{ color: "#94a3b8", fontSize: 11, marginTop: 2 }}>
                  {leg.plannedDeparture ? `ETD ${new Date(leg.plannedDeparture).toLocaleString()}` : ""}
                  {leg.plannedDeparture && leg.plannedArrival ? " → " : ""}
                  {leg.plannedArrival ? `ETA ${new Date(leg.plannedArrival).toLocaleString()}` : ""}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Editor for a subset of fields
 */
function SpecEditorField({
  label,
  spec,
  onChange,
}: {
  label: string;
  spec?: PlannerSpec;
  onChange: <K extends keyof PlannerSpec>(key: K, value: PlannerSpec[K]) => void;
}) {
  const inputStyle: React.CSSProperties = {
    width: "100%",
    background: "#0f172a",
    color: "#e2e8f0",
    border: "1px solid #334155",
    borderRadius: 6,
    padding: "6px 8px",
    outline: "none",
  };

  if (label === "Incoterms") {
    return (
      <input
        defaultValue={spec?.incoterms || ""}
        placeholder="e.g. FOB"
        style={inputStyle}
        onChange={(e) => onChange("incoterms", e.target.value)}
      />
    );
  }
  if (label === "Container") {
    return (
      <input
        defaultValue={spec?.containerType || ""}
        placeholder="e.g. 40HC"
        style={inputStyle}
        onChange={(e) => onChange("containerType", e.target.value)}
      />
    );
  }
  if (label === "Weight (kg)") {
    return (
      <input
        type="number"
        defaultValue={spec?.weightKg != null ? String(spec.weightKg) : ""}
        placeholder="e.g. 12000"
        style={inputStyle}
        onChange={(e) => onChange("weightKg", Number(e.target.value))}
      />
    );
  }
  if (label === "Value (USD)") {
    return (
      <input
        type="number"
        defaultValue={spec?.valueUsd != null ? String(spec.valueUsd) : ""}
        placeholder="e.g. 100000"
        style={inputStyle}
        onChange={(e) => onChange("valueUsd", Number(e.target.value))}
      />
    );
  }
  if (label === "Earliest pickup") {
    return (
      <input
        type="datetime-local"
        defaultValue={spec?.earliestPickup ? new Date(spec.earliestPickup).toISOString().slice(0, 16) : ""}
        style={inputStyle}
        onChange={(e) => onChange("earliestPickup", e.target.value ? new Date(e.target.value).toISOString() : undefined)}
      />
    );
  }
  if (label === "Latest delivery") {
    return (
      <input
        type="datetime-local"
        defaultValue={spec?.latestDelivery ? new Date(spec.latestDelivery).toISOString().slice(0, 16) : ""}
        style={inputStyle}
        onChange={(e) => onChange("latestDelivery", e.target.value ? new Date(e.target.value).toISOString() : undefined)}
      />
    );
  }
  if (label === "Priority") {
    return (
      <select
        defaultValue={spec?.priority || "balanced"}
        style={inputStyle}
        onChange={(e) => onChange("priority", e.target.value as PlannerSpec["priority"])}
      >
        <option value="cost">cost</option>
        <option value="time">time</option>
        <option value="balanced">balanced</option>
      </select>
    );
  }

  // Non-editable / advanced fields
  return <div style={{ fontWeight: 600, color: "#94a3b8" }}>—</div>;
}
