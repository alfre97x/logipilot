"use client";

import { useEffect, useMemo, useState, useCallback } from "react";
import dynamic from "next/dynamic";
import RouteNewsCarousel, { type ScoredNewsItem as RouteScoredNewsItem } from "./RouteNewsCarousel";
const LiveMap = dynamic(() => import("./LiveLeafletMap"), { ssr: false });

type NewsItem = {
  id: string;
  source: string;
  title: string;
  url: string;
  publishedAt: string;
};

type ShipmentSmall = {
  id: string;
  reference: string;
  status: string;
  selectedRouteId?: string | null;
  origin?: { name: string; latitude?: number; longitude?: number };
  destination?: { name: string; latitude?: number; longitude?: number };
};

type LineString = { type: "LineString"; coordinates: [number, number][] };
type MultiLineString = { type: "MultiLineString"; coordinates: [number, number][][] };
type LineGeometry = LineString | MultiLineString;
type ApiLeg = { geometryGeojson?: LineGeometry | null };

// extended shape for token derivation
type ApiLegExt = ApiLeg & {
  origin?: { name?: string | null; code?: string | null } | null;
  destination?: { name?: string | null; code?: string | null } | null;
};

type TrackingResponse = {
  mode: string;
  position: { lat: number; lon: number; source: string };
  eta?: string | null;
  tracking?: {
    id: string;
    mode: string;
    lastLat?: number | null;
    lastLon?: number | null;
    lastSeenAt?: string | null;
  } | null;
  geometry?: LineString;
  origin?: { lat: number; lon: number; name?: string };
  destination?: { lat: number; lon: number; name?: string };
};

// Simple equirectangular projection for preview SVG map (not for production navigation)
function projectEquirect(lon: number, lat: number, width: number, height: number) {
  const x = ((lon + 180) / 360) * width;
  const y = ((90 - lat) / 180) * height;
  return { x, y };
}
function pathFromLineString(
  line: LineString | undefined,
  width: number,
  height: number
): string | null {
  if (!line || !Array.isArray(line.coordinates) || line.coordinates.length === 0) return null;
  const pts = line.coordinates.map(([lon, lat]) => projectEquirect(lon, lat, width, height));
  return pts.map((p, i) => (i === 0 ? `M ${p.x} ${p.y}` : `L ${p.x} ${p.y}`)).join(" ");
}

// Some public MMSIs for demo purposes (live availability varies)
const MMSI_SAMPLES = [
  "244660120",
  "367043570",
  "311000047",
  "219005000",
  "257385000",
  "236111975",
  "563044300",
  "636091146",
];

// A few sample flight identifiers (call signs/ICAO idents) for demos
const FLIGHT_SAMPLES = [
  "DAL100",
  "AAL50",
  "KLM602",
  "BAW287",
  "AFR66",
  "UAE225",
  "SIA12",
  "QFA74",
];

// Rough chokepoint bounding boxes (lon/lat)
const CHOKEPOINTS: { name: string; bbox: [number, number, number, number] }[] = [
  { name: "Gibraltar", bbox: [-6.5, 35.0, -4.0, 37.0] },
  { name: "Suez Canal", bbox: [32.0, 29.0, 33.8, 31.8] },
  { name: "Bab el-Mandeb", bbox: [42.0, 11.0, 44.5, 13.5] },
  { name: "Strait of Malacca", bbox: [99.0, 1.0, 104.0, 6.5] },
  { name: "Panama Canal", bbox: [-80.1, 8.5, -79.3, 9.8] },
  { name: "Bosporus", bbox: [28.5, 40.5, 30.0, 41.5] },
  { name: "Hormuz", bbox: [56.0, 25.0, 58.0, 27.5] },
  { name: "Cape of Good Hope", bbox: [17.0, -36.0, 21.0, -33.0] },
];

function uniqueTokens(values: (string | null | undefined)[]) {
  const set = new Set<string>();
  for (const v of values) {
    const t = (v ?? "").trim();
    if (t) set.add(t);
  }
  return Array.from(set);
}

function geometryBBox(g?: LineGeometry | undefined) {
  if (!g) return null as null | { minLon: number; minLat: number; maxLon: number; maxLat: number };
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  const push = (lon: number, lat: number) => {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  };
  if (g.type === "LineString") {
    for (const [lon, lat] of g.coordinates) push(lon, lat);
  } else {
    for (const seg of g.coordinates) for (const [lon, lat] of seg) push(lon, lat);
  }
  if (!isFinite(minLon)) return null;
  return { minLon, minLat, maxLon, maxLat };
}

function bboxIntersects(a: { minLon: number; minLat: number; maxLon: number; maxLat: number }, b: [number, number, number, number]) {
  const [minLon, minLat, maxLon, maxLat] = b;
  return a.minLon <= maxLon && a.maxLon >= minLon && a.minLat <= maxLat && a.maxLat >= minLat;
}

export default function OperationsPage() {
  const [news, setNews] = useState<NewsItem[]>([]);
  const [loadingNews, setLoadingNews] = useState(false);

  const [shipments, setShipments] = useState<ShipmentSmall[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [tracking, setTracking] = useState<TrackingResponse | null>(null);
  const [trackingLoading, setTrackingLoading] = useState(false);
  const [trackingIdInput, setTrackingIdInput] = useState(""); // MMSI/IMO/Flight ident (optional)
  const [routeGeom, setRouteGeom] = useState<LineGeometry | undefined>(undefined);

  // Route-specific news state
  const [routeNews, setRouteNews] = useState<RouteScoredNewsItem[]>([]);
  const [routeNewsLoading, setRouteNewsLoading] = useState(false);
  const [routeNewsTokens, setRouteNewsTokens] = useState<{ ports: string[]; keywords: string[] }>({ ports: [], keywords: [] });

  const selectedShipment = useMemo(
    () => shipments.find((s) => s.id === selectedId) || null,
    [shipments, selectedId]
  );

  async function fetchNews() {
    setLoadingNews(true);
    try {
      const res = await fetch("/api/news", { cache: "no-store" });
      const data = (await res.json()) as { items?: NewsItem[] };
      setNews(data.items ?? []);
    } catch (e) {
      console.error(e);
    } finally {
      setLoadingNews(false);
    }
  }

  async function fetchShipmentsOps() {
    try {
      const res = await fetch("/api/shipments", { cache: "no-store" });
      const data = (await res.json()) as { shipments?: ShipmentSmall[] };
      const all: ShipmentSmall[] = data.shipments ?? [];
      // Consider a shipment "active" if it has a selectedRouteId OR its status is not a planning state.
      const filtered = all.filter(
        (s) => s.selectedRouteId != null || (s.status && !["DRAFT", "PLANNED", "QUOTED"].includes(s.status))
      );
      setShipments(filtered);
      // auto-select first if nothing selected
      if (!selectedId && filtered.length > 0) {
        setSelectedId(filtered[0].id);
      }
    } catch (e) {
      console.error(e);
    }
  }

  async function fetchTracking(id: string) {
    if (!id) return;
    setTrackingLoading(true);
    try {
      const res = await fetch(`/api/shipments/${id}/tracking`, { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as TrackingResponse | { error?: string };
        if ("error" in data) {
          setTracking(null);
        } else {
          setTracking(data as TrackingResponse);
        }
      } else {
        setTracking(null);
      }
    } catch (e) {
      console.error(e);
      setTracking(null);
    } finally {
      setTrackingLoading(false);
    }
  }

  async function setTrackingId() {
    if (!selectedId || !trackingIdInput.trim()) return;
    try {
      await fetch(`/api/shipments/${selectedId}/tracking`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trackingId: trackingIdInput.trim(), mode: "SEA" }),
      });
      // Immediately refresh
      fetchTracking(selectedId);
    } catch (e) {
      console.error(e);
    }
  }

  const assignRandomVessel = useCallback(async () => {
    if (!selectedId) return;
    const pick =
      MMSI_SAMPLES[Math.floor(Math.random() * MMSI_SAMPLES.length)] ||
      String(Math.floor(200000000 + Math.random() * 600000000));
    try {
      await fetch(`/api/shipments/${selectedId}/tracking`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trackingId: pick, mode: "SEA" }),
      });
      setTrackingIdInput(pick);
      fetchTracking(selectedId);
    } catch (e) {
      console.error(e);
    }
  }, [selectedId]);

  const assignRandomPlane = useCallback(async () => {
    if (!selectedId) return;
    const pick = FLIGHT_SAMPLES[Math.floor(Math.random() * FLIGHT_SAMPLES.length)] || `TEST${Math.floor(100 + Math.random() * 900)}`;
    try {
      await fetch(`/api/shipments/${selectedId}/tracking`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trackingId: pick, mode: "AIR" }),
      });
      setTrackingIdInput(pick);
      fetchTracking(selectedId);
    } catch (e) {
      console.error(e);
    }
  }, [selectedId]);

  // Initial load + intervals
  useEffect(() => {
    fetchNews();
    fetchShipmentsOps();
    const idNews = setInterval(fetchNews, 60_000); // refresh every minute
    const idShip = setInterval(fetchShipmentsOps, 60_000);
    return () => {
      clearInterval(idNews);
      clearInterval(idShip);
    };
  }, []);

  // Poll tracking for selected shipment
  useEffect(() => {
    if (!selectedId) return;
    fetchTracking(selectedId);
    const id = setInterval(() => fetchTracking(selectedId), 30_000);
    return () => clearInterval(id);
  }, [selectedId]);

  // Fetch selected route legs and build geometry for map; also derive route news tokens
  useEffect(() => {
    if (!selectedId) { setRouteGeom(undefined); setRouteNews([]); return; }
    (async () => {
      try {
        const res = await fetch(`/api/shipments/${selectedId}`, { cache: "no-store" });
        if (!res.ok) { setRouteGeom(undefined); setRouteNews([]); return; }
        const data = (await res.json()) as { shipment?: { origin?: { name?: string | null; code?: string | null } | null; destination?: { name?: string | null; code?: string | null } | null; selectedRoute?: { legs?: ApiLegExt[] } } };
        const legs = data?.shipment?.selectedRoute?.legs ?? [];
        const segments: [number, number][][] = [];
        const portTokens: string[] = [];
        for (const leg of legs) {
          const g = leg?.geometryGeojson;
          if (g && g.type === "LineString" && Array.isArray(g.coordinates)) {
            segments.push(g.coordinates as [number, number][]);
          } else if (g && g.type === "MultiLineString" && Array.isArray(g.coordinates)) {
            for (const seg of (g.coordinates as [number, number][][])) segments.push(seg as [number, number][]);
          }
          if (leg?.origin?.name) portTokens.push(leg.origin.name);
          if (leg?.origin?.code) portTokens.push(leg.origin.code);
          if (leg?.destination?.name) portTokens.push(leg.destination.name);
          if (leg?.destination?.code) portTokens.push(leg.destination.code);
        }
        // geometry for map
        if (segments.length === 0) {
          setRouteGeom(undefined);
        } else if (segments.length === 1) {
          setRouteGeom({ type: "LineString", coordinates: segments[0] });
        } else {
          setRouteGeom({ type: "MultiLineString", coordinates: segments });
        }
        // add overall shipment endpoints
        if (data?.shipment?.origin?.name) portTokens.push(data.shipment.origin.name);
        if (data?.shipment?.origin?.code) portTokens.push(data.shipment.origin.code);
        if (data?.shipment?.destination?.name) portTokens.push(data.shipment.destination.name);
        if (data?.shipment?.destination?.code) portTokens.push(data.shipment.destination.code);

        // chokepoint keywords via bbox overlap
        const bbox = geometryBBox(segments.length === 1 ? { type: "LineString", coordinates: segments[0] } : segments.length > 1 ? { type: "MultiLineString", coordinates: segments } : undefined);
        const cp: string[] = [];
        if (bbox) for (const c of CHOKEPOINTS) if (bboxIntersects(bbox, c.bbox)) cp.push(c.name);

        const ports = uniqueTokens(portTokens);
        const keywords = uniqueTokens(cp);
        setRouteNewsTokens({ ports, keywords });

        // fetch route news
        setRouteNewsLoading(true);
        try {
          const nr = await fetch("/api/news/route", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ports, keywords, timeWindowDays: 14 }),
          });
          const resp = (await nr.json()) as { items?: RouteScoredNewsItem[] };
          setRouteNews(resp.items ?? []);
        } catch (e) {
          console.error(e);
          setRouteNews([]);
        } finally {
          setRouteNewsLoading(false);
        }
      } catch (e) {
        console.error(e);
        setRouteGeom(undefined);
        setRouteNews([]);
      }
    })();
  }, [selectedId]);

  const refreshRouteNews = useCallback(async () => {
    const { ports, keywords } = routeNewsTokens;
    if ((ports?.length ?? 0) + (keywords?.length ?? 0) === 0) return;
    setRouteNewsLoading(true);
    try {
      const nr = await fetch("/api/news/route", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ports, keywords, timeWindowDays: 14 }),
      });
      const resp = (await nr.json()) as { items?: RouteScoredNewsItem[] };
      setRouteNews(resp.items ?? []);
    } catch (e) {
      console.error(e);
    } finally {
      setRouteNewsLoading(false);
    }
  }, [routeNewsTokens]);

  // Map drawing params
  const MAP_W = 900;
  const MAP_H = 420;
  const svgPath = useMemo(
    () => pathFromLineString(tracking?.geometry, MAP_W, MAP_H),
    [tracking]
  );
  const markerPoint = useMemo(() => {
    if (!tracking) return null;
    return projectEquirect(tracking.position.lon, tracking.position.lat, MAP_W, MAP_H);
  }, [tracking]);

  // Optional origin/destination markers (from tracking payload)
  const odPoints = useMemo(() => {
    const pts: { key: string; x: number; y: number; label: string }[] = [];
    if (tracking?.origin?.lat != null && tracking?.origin?.lon != null) {
      const p = projectEquirect(tracking.origin.lon, tracking.origin.lat, MAP_W, MAP_H);
      pts.push({ key: "origin", x: p.x, y: p.y, label: tracking.origin.name ?? "Origin" });
    }
    if (tracking?.destination?.lat != null && tracking?.destination?.lon != null) {
      const p = projectEquirect(tracking.destination.lon, tracking.destination.lat, MAP_W, MAP_H);
      pts.push({ key: "destination", x: p.x, y: p.y, label: tracking.destination.name ?? "Destination" });
    }
    return pts;
  }, [tracking]);

  return (
    <>
      <section className="card">
        <div
          className="card-header"
          style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}
        >
          <div>
            <div className="card-title">Operations dashboard</div>
            <div className="card-subtitle">
              Live tracking (simulated/AIS/OpenSky) and route-related news/advisories
            </div>
          </div>
          <div className="tag-row">
            <div className="pill-soft">{loadingNews ? "Refreshing…" : `News: ${news.length}`}</div>
          </div>
        </div>

        <div className="composer-grid" style={{ gridTemplateColumns: "minmax(0, 1fr) clamp(240px, 20vw, 300px)" }}>
          {/* Main area with mini-map for the selected shipment */}
          <div className="composer-main">
            <div className="section-label">
              {selectedShipment ? `Live map · ${selectedShipment.reference}` : "Live map"}
            </div>
            <div
              className="map-widget"
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                padding: 10,
                borderRadius: 8,
                background: "#0b1221",
                border: "1px solid rgba(255,255,255,0.06)",
              }}
            >
              {selectedShipment ? (
                <>
                  <div style={{ fontSize: "0.9rem" }}>
                    {selectedShipment.origin?.name} → {selectedShipment.destination?.name} ·{" "}
                    <span className="pill-soft">{selectedShipment.status}</span>
                  </div>

                  {/* Interactive Leaflet Map */}
                  <div style={{ width: "100%", height: MAP_H, overflow: "hidden" }}>
                    <LiveMap geometry={routeGeom ?? tracking?.geometry} position={tracking?.position ?? null} />
                  </div>

                  {/* Route-specific advisories carousel */}
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div style={{ fontSize: "0.9rem", color: "#9ca3af" }}>
                      Matched tokens: {uniqueTokens([...(routeNewsTokens.ports||[]), ...(routeNewsTokens.keywords||[])]).slice(0,6).join(", ") || "—"}
                    </div>
                    <button className="btn" onClick={refreshRouteNews}>Refresh route advisories</button>
                  </div>
                  <RouteNewsCarousel items={routeNews} loading={routeNewsLoading} />

                  <div style={{ fontSize: "0.85rem", color: "#9ca3af" }}>
                    {trackingLoading ? (
                      "Loading tracking…"
                    ) : tracking ? (
                      <>
                        Mode: {tracking.mode} · Pos: {tracking.position.lat.toFixed(4)},{" "}
                        {tracking.position.lon.toFixed(4)} ({tracking.position.source}) · ETA:{" "}
                        {tracking.eta ? new Date(tracking.eta).toLocaleString() : "—"}
                      </>
                    ) : (
                      "No tracking yet — set a tracking ID or rely on simulated progress."
                    )}
                  </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <input
                      placeholder="Tracking ID (MMSI/IMO/Flight)"
                      value={trackingIdInput}
                      onChange={(e) => setTrackingIdInput(e.target.value)}
                      className="input"
                      style={{ minWidth: 220 }}
                    />
                    <button className="btn" onClick={setTrackingId}>
                      Save tracking
                    </button>
                    <button
                      className="btn"
                      onClick={assignRandomVessel}
                      title="Pick a random real MMSI and start AIS"
                    >
                      Assign random vessel (SEA)
                    </button>
                    <button
                      className="btn"
                      onClick={assignRandomPlane}
                      title="Pick a random flight ident and track via AIR (sim/OpenSky)"
                    >
                      Assign random plane (AIR)
                    </button>
                    <div className="tag-row">
                      <div className="pill-soft">
                        AIS: {tracking?.position.source === "ais" ? "live" : "enabled"}
                      </div>
                      <div className="pill-soft">OpenSky: optional</div>
                    </div>
                  </div>
                </>
              ) : (
                <div style={{ color: "#9ca3af" }}>Select an active shipment on the right</div>
              )}
            </div>

            {/* News & advisories */}
            <div className="section-label" style={{ marginTop: 16 }}>
              News & advisories
            </div>
            <div className="event-list" style={{ maxHeight: 200, overflowY: "auto" }}>
              {(news ?? []).length === 0 ? (
                <div style={{ padding: "8px 10px", color: "#9ca3af" }}>No items</div>
              ) : (
                news.map((n) => (
                  <div key={n.id} className="event-row" style={{ alignItems: "baseline" }}>
                    <div className="event-time">{new Date(n.publishedAt).toLocaleString()}</div>
                    <div className="event-label">
                      <a
                        href={n.url}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: "#e5e7eb", textDecoration: "none" }}
                      >
                        [{n.source}] {n.title}
                      </a>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Cards: one per shipment */}
          <aside className="composer-side">
            <div className="section-label">Ongoing & past shipments</div>

            <div
              className="mission-list"
              style={{
                display: "grid",
                gridTemplateColumns: "1fr",
                gap: 8,
                maxHeight: 540,
                overflowY: "auto",
                marginBottom: 10,
              }}
            >
              {(shipments ?? []).length === 0 ? (
                <div style={{ padding: "8px 10px", color: "#9ca3af" }}>No shipments</div>
              ) : (
                shipments.map((s) => (
                  <div
                    key={s.id}
                    onClick={() => setSelectedId(s.id)}
                    className="mission-row"
                    style={{
                      cursor: "pointer",
                      borderRadius: 10,
                      border: "1px solid rgba(255,255,255,0.08)",
                      background: "#0b1221",
                      padding: 10,
                      outline: s.id === selectedId ? "1px solid rgba(99,102,241,0.6)" : "none",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <div className="mission-name">
                        {s.reference} · <span style={{ color: "#a3a3a3" }}>{s.status}</span>
                      </div>
                      {s.selectedRouteId ? (
                        <div className="pill-soft">Selected</div>
                      ) : (
                        <div className="pill-soft" style={{ opacity: 0.7 }}>
                          Unselected
                        </div>
                      )}
                    </div>
                    <div style={{ fontSize: "0.72rem", color: "#9ca3af", marginTop: 2 }}>
                      {s.origin?.name} → {s.destination?.name}
                    </div>
                    <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                      <button
                        className="btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedId(s.id);
                          assignRandomVessel();
                        }}
                        title="Assign a random AIS vessel to this shipment"
                      >
                        Track random vessel
                      </button>
                      <button
                        className="btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedId(s.id);
                          fetchTracking(s.id);
                        }}
                      >
                        Refresh position
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </aside>
        </div>
      </section>
    </>
  );
}
