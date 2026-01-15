"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

type Geometry = {
  type: "LineString" | "MultiLineString";
  coordinates: number[][] | number[][][];
};

type Place = {
  id: string;
  name: string;
  type: string;
  lat: number;
  lon: number;
  geometry: { type: "Point"; coordinates: [number, number] };
};

type RouteFeature = {
  type: "Feature";
  geometry: Geometry;
  properties: { mode: string };
};

type RouteFeatureCollection = {
  type: "FeatureCollection";
  features: RouteFeature[];
};

type ShipmentRoute = {
  id: string;
  label: string;
  index: number;
  totalCostUsd: number;
  totalTimeHrs: number;
  totalDistanceKm: number;
  riskScore: number;
  co2Kg?: number | null;
  legs: {
    id: string;
    mode: string;
    distanceKm: number;
    durationHrs: number;
    costUsd: number;
    geometryGeojson?: Geometry | null;
    plannedDeparture?: string | null;
    plannedArrival?: string | null;
    origin?: { name?: string | null } | null;
    destination?: { name?: string | null } | null;
  }[];
};

type Shipment = {
  id: string;
  reference: string;
  status: string;
  createdAt?: string;
  currency: string;
  origin: { name: string; code?: string | null; latitude: number; longitude: number };
  destination: { name: string; code?: string | null; latitude: number; longitude: number };
  routes?: ShipmentRoute[];
  selectedRoute?: ShipmentRoute | null;
};

type CreateForm = {
  tenantId: string;
  reference: string;
  origin: {
    name: string;
    type: "PORT" | "AIRPORT" | "HUB" | "GENERIC";
    code?: string;
    latitude: number;
    longitude: number;
  };
  destination: {
    name: string;
    type: "PORT" | "AIRPORT" | "HUB" | "GENERIC";
    code?: string;
    latitude: number;
    longitude: number;
  };
  incoterms?: string;
  commodity: string;
  containerType: string;
  weightKg: number;
  volumeM3?: number;
  hazardous: boolean;
  valueUsd?: number;
  earliestPickup?: string;
  latestDelivery?: string;
  modesPreferred: string;
  priority: "cost" | "time" | "balanced";
  currency: string;
  clientId?: string;
};

export default function ShipmentsPage() {
  const [loading, setLoading] = useState(false);
  const [list, setList] = useState<Shipment[]>([]);
  const [creating, setCreating] = useState(false);
  const [genLoadingId, setGenLoadingId] = useState<string | null>(null);
  const [selectingId, setSelectingId] = useState<string | null>(null);
  const [activeShipment, setActiveShipment] = useState<Shipment | null>(null);
  const [analyzingRouteId, setAnalyzingRouteId] = useState<string | null>(null);
  const [analyses, setAnalyses] = useState<Record<
    string,
    {
      analysis: {
        riskScore: number;
        insuranceEstimateUsd?: number;
        narrativeSummary: string;
        alternatives?: Array<{ label: string; rationale: string; action?: { type: string; originPort?: { name: string } } }>;
      };
      news: Array<{ id?: string; source: string; title: string; url: string; publishedAt: string }>;
      totals?: { distanceKm?: number; timeHrs?: number; costUsd?: number };
      legs?: Array<{ mode: string; originName?: string; destinationName?: string; distanceKm?: number; durationHrs?: number }>;
    }
  >>({});
  
  const [emailModal, setEmailModal] = useState<{ open: boolean; routeId?: string; emails: string; note: string }>({
    open: false,
    routeId: undefined,
    emails: "",
    note: "",
  });
  
  // Suggestions state
  const [originSugs, setOriginSugs] = useState<Place[]>([]);
  const [destSugs, setDestSugs] = useState<Place[]>([]);
  const [showOriginSugs, setShowOriginSugs] = useState(false);
  const [showDestSugs, setShowDestSugs] = useState(false);
  const originTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const destTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Map refs
  const mapRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<maplibregl.Map | null>(null);

  const [form, setForm] = useState<CreateForm>({
    tenantId: "default",
    reference: "",
    origin: {
      name: "Origin",
      type: "GENERIC",
      code: "",
      latitude: 31.2304, // Shanghai sample
      longitude: 121.4737,
    },
    destination: {
      name: "Destination",
      type: "GENERIC",
      code: "",
      latitude: 51.9244, // Rotterdam sample
      longitude: 4.4777,
    },
    incoterms: "FOB",
    commodity: "Machinery",
    containerType: "40GP",
    weightKg: 10000,
    volumeM3: 28,
    hazardous: false,
    valueUsd: 50000,
    earliestPickup: undefined,
    latestDelivery: undefined,
    modesPreferred: "SEA,ROAD",
    priority: "balanced",
    currency: "USD",
  });

  const currency = useMemo(() => form.currency || "USD", [form.currency]);
  const pastList = useMemo(
    () => list.filter((s) => s.status && !["DRAFT", "PLANNED", "QUOTED"].includes(s.status)),
    [list]
  );

  async function fetchShipments(): Promise<Shipment[]> {
    setLoading(true);
    try {
      const res = await fetch("/api/shipments", { cache: "no-store" });
      const data = await res.json();
      const raw: Shipment[] = Array.isArray(data.shipments) ? (data.shipments as Shipment[]) : [];
      // Oldest first so new shipments appear last
      raw.sort((a, b) => {
        const ta = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
        const tb = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
        return ta - tb; // oldest first (newest last)
      });
      setList(raw);
      return raw;
    } catch (e) {
      console.error(e);
      setList([]);
      return [];
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchShipments();
  }, []);

  // Enrich & analyze a candidate route
  async function handleAnalyze(routeId: string) {
    if (!activeShipment?.id) return;
    setAnalyzingRouteId(routeId);
    try {
      const res = await fetch(`/api/shipments/${activeShipment.id}/enrich`, {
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
          legs?: Array<{ mode: string; originName?: string; destinationName?: string; distanceKm?: number; durationHrs?: number }>;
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
    if (!activeShipment?.id) return;

    const payloadAction = getActionFromAlternative(alt);

    if (!payloadAction) {
      console.error("Alternative not actionable:", alt);
      return;
    }

    try {
      const res = await fetch(`/api/shipments/${activeShipment.id}/alternatives/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: payloadAction }),
      });
      if (!res.ok) {
        console.error("Apply alternative failed", await res.text().catch(() => ""));
        return;
      }
      // Refresh current shipment list and active shipment to show the new candidate
      const updated = await fetchShipments();
      setActiveShipment(updated.find((s) => s.id === activeShipment.id) || null);
    } catch (e) {
      console.error(e);
    }
  }

  // Download server-side PDF when available, fallback to HTML file
  async function handleExport(routeId: string) {
    if (!activeShipment?.id) return;
    try {
      const res = await fetch(`/api/shipments/${activeShipment.id}/export?format=pdf`, {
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
        const m = /filename="([^"]+)"/i.exec(cd);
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
    if (!activeShipment?.id) return;
    setEmailModal({ open: true, routeId, emails: "", note: "" });
  }
  
  // Send RFQ from modal, then export summary and navigate to Operations
  async function handleEmailSend() {
    if (!activeShipment?.id || !emailModal.routeId) return;
    const recipients = (emailModal.emails || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await fetch(`/api/shipments/${activeShipment.id}/email`, {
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

  async function createShipment(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await fetch("/api/shipments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      if (!res.ok) throw new Error(await res.text());
      const created = await res.json();
      const sid: string | undefined = created?.shipment?.id;
      setActiveShipment(created.shipment);
      await fetchShipments();

      // Auto-plan UX: immediately generate routes and select the first one
      if (sid) {
        try {
          await generateRoutes(sid);
          const updated = await fetchShipments();
          const sh = updated.find((s) => s.id === sid);
          const firstRouteId = sh?.routes?.[0]?.id;
          if (firstRouteId) {
            await selectRoute(sid, firstRouteId);
          }
        } catch (autoErr) {
          console.error("Auto-plan after create failed", autoErr);
          // Non-fatal: user can still trigger actions manually
        }
      }
    } catch (e) {
      console.error(e);
      alert("Failed to create shipment");
    } finally {
      setCreating(false);
    }
  }

  async function generateRoutes(id: string) {
    setGenLoadingId(id);
    try {
      const res = await fetch("/api/shipments/route", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shipmentId: id, count: 3 }),
      });
      if (!res.ok) throw new Error(await res.text());
      const updated = await fetchShipments();
      setActiveShipment(updated.find((s) => s.id === id) || null);
    } catch (e) {
      console.error(e);
      alert("Failed to generate routes");
    } finally {
      setGenLoadingId(null);
    }
  }

  async function selectRoute(shipmentId: string, routeId: string) {
    setSelectingId(shipmentId);
    try {
      const res = await fetch(`/api/shipments/${shipmentId}/select-route`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ routeId, status: "PLANNED" }),
      });
      if (!res.ok) throw new Error(await res.text());
      const updated = await fetchShipments();
      setActiveShipment(updated.find((s) => s.id === shipmentId) || null);
    } catch (e) {
      console.error(e);
      alert("Failed to select route");
    } finally {
      setSelectingId(null);
    }
  }

  // Helper: select all text in inputs on focus (applies to entire form via onFocusCapture)
  function handleFocusCapture(e: React.FocusEvent) {
    const t = e.target as HTMLInputElement;
    if (t && t.tagName === "INPUT") t.select();
  }

  async function fetchPlaces(q: string, setter: (f: Place[]) => void) {
    try {
      const res = await fetch(`/api/places?q=${encodeURIComponent(q)}&limit=5`, { cache: "no-store" });
      const data = await res.json();
      setter(Array.isArray(data.features) ? (data.features as Place[]) : []);
    } catch {
      setter([]);
    }
  }

  // Helper: show "City, Country" instead of full place name
  function formatCityCountry(full?: string) {
    if (!full) return "";
    const parts = full.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) return `${parts[0]}, ${parts[parts.length - 1]}`;
    return full;
  }

  // Simple haversine for UI-only checks (km)
  function toRad(d: number) {
    return (d * Math.PI) / 180;
  }
  function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number) {
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  // Build features for map from selected route or fallback single line O->D
  function buildFeaturesFromRoute(): RouteFeatureCollection {
    const feats: RouteFeature[] = [];
    const route = activeShipment?.selectedRoute;
    if (route && route.legs?.length) {
      for (const leg of route.legs) {
        const geom = leg?.geometryGeojson;
        if (geom && (geom.type === "LineString" || geom.type === "MultiLineString")) {
          feats.push({ type: "Feature", geometry: geom, properties: { mode: leg.mode } });
        }
      }
    }
    if (feats.length === 0 && activeShipment?.origin && activeShipment?.destination) {
      feats.push({
        type: "Feature",
        geometry: {
          type: "LineString",
          coordinates: [
            [activeShipment.origin.longitude, activeShipment.origin.latitude],
            [activeShipment.destination.longitude, activeShipment.destination.latitude],
          ],
        },
        properties: { mode: "COMBINED" },
      });
    }
    return { type: "FeatureCollection", features: feats };
  }

  // Initialize/refresh MapLibre when selected route changes
  useEffect(() => {
    if (!mapRef.current) return;
    if (!activeShipment?.selectedRoute && !activeShipment) return;

    // Recreate map each time for simplicity
    if (mapInstanceRef.current) {
      mapInstanceRef.current.remove();
      mapInstanceRef.current = null;
    }
    const map = new maplibregl.Map({
      container: mapRef.current,
      style: "https://demotiles.maplibre.org/style.json",
      center: [0, 20],
      zoom: 2,
    });
    mapInstanceRef.current = map;

    map.on("load", () => {
      const fc = buildFeaturesFromRoute();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      map.addSource("route", { type: "geojson", data: fc } as any);
      map.addLayer({
        id: "route-line",
        type: "line",
        source: "route",
        paint: { "line-color": "#00e0ff", "line-width": 3 },
      });

      // Fit bounds
      const bounds = new maplibregl.LngLatBounds();
      for (const f of fc.features) {
        const g = f.geometry;
        const coords =
          g.type === "LineString" ? g.coordinates : g.type === "MultiLineString" ? g.coordinates.flat(1) : [];
        for (const c of coords) bounds.extend(c as [number, number]);
      }
      if (!bounds.isEmpty()) {
        map.fitBounds(bounds, { padding: 40 });
      } else if (activeShipment?.origin && activeShipment?.destination) {
        map.fitBounds(
          [
            [activeShipment.origin.longitude, activeShipment.origin.latitude],
            [activeShipment.destination.longitude, activeShipment.destination.latitude],
          ],
          { padding: 40 }
        );
      }
    });

    return () => {
      map.remove();
      mapInstanceRef.current = null;
    };
  }, [activeShipment?.selectedRoute, activeShipment?.id]);

  return (
    <>
      <section
        className="card"
        style={{ gridColumn: "1 / -1" }}
      >
        <div className="card-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <div className="card-title">Shipment creation</div>
            <div className="card-subtitle">Enter basic parameters or use defaults for a quick demo</div>
          </div>
          <div className="tag-row">
            <div className="pill-soft">Currency: {currency}</div>
            <div className="pill-soft">Modes: {form.modesPreferred}</div>
          </div>
        </div>

        <form onSubmit={createShipment} className="composer-grid" onFocusCapture={handleFocusCapture}>
          <div className="composer-main">
            <div className="section-label">Origin</div>
            <div className="field-row" style={{ display: "flex", gap: 8 }}>
              <div style={{ flex: 1 }}>
                <input
                  className="field-input"
                  placeholder="Name"
                  value={form.origin.name}
                  onChange={(e) => {
                    const val = e.target.value;
                    setForm({ ...form, origin: { ...form.origin, name: val } });
                    setShowOriginSugs(true);
                    if (originTimer.current) clearTimeout(originTimer.current);
                    originTimer.current = setTimeout(() => {
                      if (val.trim().length >= 2) fetchPlaces(val, setOriginSugs);
                      else setOriginSugs([]);
                    }, 250);
                  }}
                />
                {showOriginSugs && originSugs.length > 0 && (
                  <div style={{ background: "rgba(20,20,25,0.9)", borderRadius: 8, marginTop: 4, maxHeight: 180, overflowY: "auto" }}>
                    {originSugs.map((p) => (
                      <div
                        key={p.id}
                        className="event-row"
                        style={{ cursor: "pointer" }}
                        onClick={() => {
                          setForm({
                            ...form,
                            origin: { ...form.origin, name: p.name, code: "", latitude: p.lat, longitude: p.lon },
                          });
                          setShowOriginSugs(false);
                        }}
                      >
                        <div className="event-label">{p.name}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <input
                className="field-input"
                placeholder="Code (UN/LOCODE / IATA)"
                value={form.origin.code || ""}
                onChange={(e) => setForm({ ...form, origin: { ...form.origin, code: e.target.value } })}
              />
            </div>
            <div className="field-row" style={{ display: "flex", gap: 8 }}>
              <input
                className="field-input"
                placeholder="Latitude"
                type="number"
                step="0.0001"
                value={form.origin.latitude}
                onChange={(e) => setForm({ ...form, origin: { ...form.origin, latitude: parseFloat(e.target.value) } })}
              />
              <input
                className="field-input"
                placeholder="Longitude"
                type="number"
                step="0.0001"
                value={form.origin.longitude}
                onChange={(e) => setForm({ ...form, origin: { ...form.origin, longitude: parseFloat(e.target.value) } })}
              />
            </div>

            <div className="section-label">Destination</div>
            <div className="field-row" style={{ display: "flex", gap: 8 }}>
              <div style={{ flex: 1 }}>
                <input
                  className="field-input"
                  placeholder="Name"
                  value={form.destination.name}
                  onChange={(e) => {
                    const val = e.target.value;
                    setForm({ ...form, destination: { ...form.destination, name: val } });
                    setShowDestSugs(true);
                    if (destTimer.current) clearTimeout(destTimer.current);
                    destTimer.current = setTimeout(() => {
                      if (val.trim().length >= 2) fetchPlaces(val, setDestSugs);
                      else setDestSugs([]);
                    }, 250);
                  }}
                />
                {showDestSugs && destSugs.length > 0 && (
                  <div style={{ background: "rgba(20,20,25,0.9)", borderRadius: 8, marginTop: 4, maxHeight: 180, overflowY: "auto" }}>
                    {destSugs.map((p) => (
                      <div
                        key={p.id}
                        className="event-row"
                        style={{ cursor: "pointer" }}
                        onClick={() => {
                          setForm({
                            ...form,
                            destination: { ...form.destination, name: p.name, code: "", latitude: p.lat, longitude: p.lon },
                          });
                          setShowDestSugs(false);
                        }}
                      >
                        <div className="event-label">{p.name}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <input
                className="field-input"
                placeholder="Code (UN/LOCODE / IATA)"
                value={form.destination.code || ""}
                onChange={(e) => setForm({ ...form, destination: { ...form.destination, code: e.target.value } })}
              />
            </div>
            <div className="field-row" style={{ display: "flex", gap: 8 }}>
              <input
                className="field-input"
                placeholder="Latitude"
                type="number"
                step="0.0001"
                value={form.destination.latitude}
                onChange={(e) => setForm({ ...form, destination: { ...form.destination, latitude: parseFloat(e.target.value) } })}
              />
              <input
                className="field-input"
                placeholder="Longitude"
                type="number"
                step="0.0001"
                value={form.destination.longitude}
                onChange={(e) => setForm({ ...form, destination: { ...form.destination, longitude: parseFloat(e.target.value) } })}
              />
            </div>
          </div>

          <div className="composer-side">
            <div className="section-label">Cargo & policy</div>
            <div className="field-row" style={{ display: "flex", gap: 8 }}>
              <input
                className="field-input"
                placeholder="Commodity"
                value={form.commodity}
                onChange={(e) => setForm({ ...form, commodity: e.target.value })}
              />
              <input
                className="field-input"
                placeholder="Container type"
                value={form.containerType}
                onChange={(e) => setForm({ ...form, containerType: e.target.value })}
              />
            </div>
            <div className="field-row" style={{ display: "flex", gap: 8 }}>
              <input
                className="field-input"
                placeholder="Weight (kg)"
                type="number"
                value={form.weightKg}
                onChange={(e) => setForm({ ...form, weightKg: parseFloat(e.target.value) })}
              />
              <input
                className="field-input"
                placeholder="Value (USD)"
                type="number"
                value={form.valueUsd || 0}
                onChange={(e) => setForm({ ...form, valueUsd: parseFloat(e.target.value) })}
              />
            </div>

            <div className="section-label">Scheduling</div>
            <div className="field-row" style={{ display: "flex", gap: 8 }}>
              <input
                className="field-input"
                type="datetime-local"
                placeholder="Departure (local)"
                value={form.earliestPickup ? new Date(form.earliestPickup).toISOString().slice(0, 16) : ""}
                onChange={(e) => {
                  const v = e.target.value; // e.g., 2025-12-10T08:30
                  const iso = v ? new Date(v).toISOString() : undefined;
                  setForm({ ...form, earliestPickup: iso });
                }}
              />
              <input
                className="field-input"
                type="datetime-local"
                placeholder="Latest delivery (local)"
                value={form.latestDelivery ? new Date(form.latestDelivery).toISOString().slice(0, 16) : ""}
                onChange={(e) => {
                  const v = e.target.value; // e.g., 2025-12-10T08:30
                  const iso = v ? new Date(v).toISOString() : undefined;
                  setForm({ ...form, latestDelivery: iso });
                }}
              />
            </div>


          </div>
          <div style={{ gridColumn: "1 / -1", marginTop: 16, display: "flex", justifyContent: "center", gap: 8 }}>
            <button className="primary-btn" type="submit" disabled={creating}>
              {creating ? "Creating…" : "Create shipment"}
            </button>
          </div>
        </form>

        {activeShipment && (
          <div className="card" style={{ marginTop: 10 }}>
            <div className="card-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <div className="card-title">Current shipment</div>
                <div className="card-subtitle">
                  {activeShipment.reference} · {activeShipment.status}
                </div>
              </div>
              <div className="tag-row">
                <div className="pill-soft">
                  {formatCityCountry(activeShipment.origin?.name)} → {formatCityCountry(activeShipment.destination?.name)}
                </div>
              </div>
            </div>

            <div className="tag-row" style={{ marginBottom: 8 }}>
              <button
                className="primary-btn"
                onClick={() => activeShipment && generateRoutes(activeShipment.id)}
                disabled={genLoadingId === activeShipment.id}
                title="Generate 2–3 route candidates"
              >
                {genLoadingId === activeShipment.id ? "Generating…" : "Generate routes"}
              </button>
            </div>

            {activeShipment.routes && activeShipment.routes.length > 0 && (
              <div style={{ display: "grid", gap: 8 }}>
                <div className="section-label">Route candidates</div>
                {activeShipment.routes.slice(0, 3).map((r) => {
                  const modes = Array.from(new Set((r.legs || []).map((l) => l.mode))).join("/");
                  return (
                    <div key={r.id} style={{ display: "grid", gap: 4 }}>
                      <div className="mission-row" style={{ gridTemplateColumns: "1.2fr 0.8fr 0.6fr 0.8fr 0.8fr 0.8fr 0.8fr" }}>
                        <div className="mission-name">{r.label}</div>
                        <div className="pill-soft">{activeShipment.currency} {r.totalCostUsd.toFixed(0)}</div>
                        <div className="pill-soft">{modes || "—"}</div>
                        <div className="pill-soft">{r.totalTimeHrs.toFixed(1)} h</div>
                        <div>
                          <button
                            className="ghost-btn"
                            onClick={() => selectRoute(activeShipment.id, r.id)}
                            disabled={selectingId === activeShipment.id}
                            title="Select this route"
                          >
                            {selectingId === activeShipment.id ? "Selecting…" : "Select"}
                          </button>
                        </div>
                        <div>
                          <button
                            className="ghost-btn"
                            onClick={() => handleAnalyze(r.id)}
                            disabled={analyzingRouteId === r.id}
                            title="Analyze risk, insurance, alternatives and news"
                          >
                            {analyzingRouteId === r.id ? "Analyzing…" : "Enrich & analyze"}
                          </button>
                        </div>
                        <div>
                          <button
                            className="ghost-btn"
                            onClick={() => handleSendRfqPrompt(r.id)}
                            title="Send RFQ email and generate PDF"
                          >
                            Choose alternative
                          </button>
                        </div>
                      </div>
                      <div className="tag-row" style={{ marginLeft: 8 }}>
                        {(r.legs || []).map((leg) => (
                          <div key={leg.id} className="pill-soft">
                            {leg.mode} {leg.durationHrs.toFixed(1)} h
                          </div>
                        ))}
                      </div>

                      {analyses[r.id] && (
                        <div style={{ marginLeft: 8, border: "1px solid #1f2937", borderRadius: 8, padding: 10, background: "rgba(2,6,23,0.35)" }}>
                          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
                            <div style={{ fontWeight: 700, color: "#e2e8f0" }}>Analysis</div>
                            <div className="tag-row">
                              <button className="ghost-btn" onClick={() => handleExport(r.id)} title="Download printable summary">
                                Download PDF
                              </button>
                              <button className="ghost-btn" disabled title="Email RFQ (coming soon)">
                                Email RFQ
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
                {(() => {
                  const o = activeShipment.origin, d = activeShipment.destination;
                  const distKm = o && d ? haversineKm(o.latitude, o.longitude, d.latitude, d.longitude) : 0;
                  const hasRoadOnly = (activeShipment.routes || []).some(rr => (rr.legs || []).length === 1 && rr.legs?.[0]?.mode === "ROAD");
                  if (!hasRoadOnly && distKm > 1200) {
                    return (
                      <div className="pill-soft" style={{ marginLeft: 8, color: "#f59e0b" }}>
                        Road not available for intercontinental routing.
                      </div>
                    );
                  }
                  return null;
                })()}
              </div>
            )}

            {activeShipment.selectedRoute && (
              <div style={{ marginTop: 10 }}>
                <div className="section-label">Selected route</div>
                <div ref={mapRef} className="map-widget" />
                <div style={{ marginTop: 10 }}>
                  {(() => {
                    const legsSel = activeShipment.selectedRoute?.legs ?? [];
                    const lastIdx = legsSel.length - 1;
                    return (
                      <div style={{ display: "grid", gap: 10 }}>
                        {legsSel.map((leg, idx) => (
                          <div key={leg.id} style={{ display: "grid", gridTemplateColumns: "14px 1fr", gap: 10 }}>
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
                              {idx !== lastIdx && (
                                <div style={{ width: 2, flex: 1, background: "#334155", marginTop: 4 }} />
                              )}
                            </div>
                            <div>
                              <div style={{ color: "#e2e8f0", fontWeight: 600 }}>
                                {(leg.origin?.name ?? (idx === 0 ? activeShipment.origin?.name : undefined) ?? "Origin")} →{" "}
                                {(leg.destination?.name ??
                                  (idx === lastIdx ? activeShipment.destination?.name : undefined) ??
                                  "Destination")}
                                <span
                                  style={{
                                    background:
                                      leg.mode === "SEA"
                                        ? "#1d4ed8"
                                        : leg.mode === "AIR"
                                        ? "#7c3aed"
                                        : leg.mode === "ROAD"
                                        ? "#059669"
                                        : "#4b5563",
                                    color: "white",
                                    fontSize: 11,
                                    borderRadius: 6,
                                    padding: "2px 6px",
                                    marginLeft: 6,
                                  }}
                                >
                                  {leg.mode}
                                </span>
                              </div>
                              <div style={{ color: "#9ca3af", fontSize: 12 }}>
                                {isFinite(leg.distanceKm) ? `${leg.distanceKm.toFixed(0)} km` : "—"} •{" "}
                                {isFinite(leg.durationHrs) ? `${leg.durationHrs.toFixed(1)} h` : "—"}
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
                        ))}
                      </div>
                    );
                  })()}
                </div>
              </div>
            )}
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
  
      <section
        className="card"
        style={{ gridColumn: "2 / 3", marginTop: 10, display: "none" }}
      >
        <div className="card-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <div className="card-title">Ongoing & past shipments</div>
            <div className="card-subtitle">Active or completed shipments (drafts are hidden)</div>
          </div>
          <div className="pill-soft">{loading ? "Loading…" : `${pastList.length} items`}</div>
        </div>

        <div className="mission-list" style={{ maxHeight: 360, overflowY: "auto" }}>
          {pastList.map((s) => (
            <div key={s.id} className="mission-row" style={{ gridTemplateColumns: "1.4fr 0.8fr 0.8fr 0.8fr" }}>
              <div>
                <div className="mission-name">
                  {s.reference} · {s.status}
                </div>
                <div style={{ fontSize: "0.72rem", color: "#9ca3af" }}>
                  {s.origin.name} → {s.destination.name}
                </div>
              </div>
              <div>
                <button
                  className="primary-btn"
                  onClick={() => generateRoutes(s.id)}
                  disabled={genLoadingId === s.id}
                  title="Generate 2–3 route candidates"
                >
                  {genLoadingId === s.id ? "Generating…" : "Generate routes"}
                </button>
              </div>
              <div>
                {s.routes && s.routes.length > 0 ? (
                  <div className="tag-row">
                    {s.routes.slice(0, 3).map((r) => (
                      <div key={r.id} className="pill-soft">
                        {r.label} · {s.currency} {r.totalCostUsd.toFixed(0)} · {r.totalTimeHrs.toFixed(1)} h
                      </div>
                    ))}
                  </div>
                ) : (
                  <span className="pill-soft">No routes</span>
                )}
              </div>
              <div>
                {s.routes && s.routes.length > 0 ? (
                  <button
                    className="ghost-btn"
                    onClick={() => {
                      const rid = s.routes?.[0]?.id;
                      if (rid) selectRoute(s.id, rid);
                    }}
                    disabled={selectingId === s.id}
                    title="Select first candidate"
                  >
                    {selectingId === s.id ? "Selecting…" : "Select first"}
                  </button>
                ) : (
                  <span className="pill-soft">—</span>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
