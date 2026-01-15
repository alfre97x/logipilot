/* AIS Stream → LegTrackingStatus updater (Stage 2)
   - Reads AISSTREAM_API_KEY from env (.env.local)
   - Watches LegTrackingStatus (mode='SEA') to determine MMSIs to follow
   - Connects to AIS Stream websocket and tries to parse incoming messages
   - Writes lastLat/lastLon/lastSeenAt back to DB for matching trackingId (MMSI)
   - Falls back gracefully if the provider schema changes (best-effort parsing)
*/
const path = require("path");
const WebSocket = require("ws");
const { PrismaClient } = require("@prisma/client");

// Load .env.local if present
try {
  require("dotenv").config({ path: path.resolve(__dirname, "../../.env.local") });
} catch {}

const prisma = new PrismaClient({ errorFormat: "minimal" });

const AIS_TOKEN = process.env.AISSTREAM_API_KEY || process.env.AIS_STREAM_API_KEY || "";
const WS_URL = `wss://stream.aisstream.io/v0/stream?token=${encodeURIComponent(AIS_TOKEN)}`;

// Refresh which MMSIs we follow every N seconds
const REFRESH_MS = 10 * 1000;
// If a position update is older than this, we keep it but UI may fall back to simulation
const STALE_MS = 4 * 3600 * 1000;

// Keep current desired MMSI subscription set
let currentMmsis = new Set();
let ws = null;
let shuttingDown = false;

function isNumericMmsi(s) {
  if (!s) return false;
  const n = String(s).trim();
  return /^\d{7,10}$/.test(n); // MMSI is typically 9 digits; allow len 7-10 just in case
}

// Try to extract fields from various provider message shapes (best effort)
function extractAisFix(msg) {
  // Common nested candidates
  const candidates = [
    msg,
    msg?.message,
    msg?.data,
    msg?.payload,
    msg?.PositionReport,
    msg?.position,
  ];

  let lat = null;
  let lon = null;
  let mmsi = null;
  let ts = Date.now();

  for (const c of candidates) {
    if (!c || typeof c !== "object") continue;
    if (c.mmsi != null) mmsi = c.mmsi;
    if (c.MMSI != null) mmsi = c.MMSI;
    if (c.shipMMSI != null) mmsi = c.shipMMSI;
    if (c.lat != null) lat = c.lat;
    if (c.latitude != null) lat = c.latitude;
    if (c.Latitude != null) lat = c.Latitude;
    if (c.lon != null) lon = c.lon;
    if (c.longitude != null) lon = c.longitude;
    if (c.Longitude != null) lon = c.Longitude;
    if (c.timestamp != null) {
      const t = Date.parse(c.timestamp);
      if (!Number.isNaN(t)) ts = t;
    }
    if (lat != null && lon != null && mmsi != null) break;
  }

  // Some feeds use arrays [lon,lat]
  if ((lat == null || lon == null) && Array.isArray(msg?.coordinates) && msg.coordinates.length >= 2) {
    lon = Number(msg.coordinates[0]);
    lat = Number(msg.coordinates[1]);
  }

  // Ensure numbers
  lat = lat != null ? Number(lat) : null;
  lon = lon != null ? Number(lon) : null;

  return { mmsi: mmsi != null ? String(mmsi) : null, lat, lon, ts: Number(ts) || Date.now() };
}

async function loadTrackedMmsis() {
  const rows = await prisma.legTrackingStatus.findMany({
    where: { mode: "SEA" },
    select: { trackingId: true },
    take: 1000,
  });
  const set = new Set();
  for (const r of rows) {
    const id = r.trackingId ? String(r.trackingId).trim() : "";
    if (isNumericMmsi(id)) set.add(id);
  }
  return set;
}

function buildSubscribeMessage(mmsis) {
  // AIS Stream supports multiple subscription modes; we attempt a conservative MMSI filter payload.
  // If provider requires a different shape, incoming messages will still be parsed best-effort,
  // but we try to reduce traffic here.
  return JSON.stringify({
    // Generic subscription envelope (best-effort — provider may accept MMSI filter lists)
    // Some providers accept keys like "mmsi", "shipMMSI", "mmsiList", etc. We include a few.
    subscribe: {
      mmsi: Array.from(mmsis),
      mmsiList: Array.from(mmsis),
      shipMMSI: Array.from(mmsis),
    },
    types: ["positionReport", "PositionReport", "position", "all"],
  });
}

function ensureSocket(mmsis) {
  if (!AIS_TOKEN) {
    console.warn("[AIS] AISSTREAM_API_KEY not set. Worker will idle.");
    return;
  }

  // If no MMSIs to follow, ensure socket is closed and wait until we have at least one
  if (!mmsis || mmsis.size === 0) {
    if (ws && ws.readyState !== WebSocket.CLOSED) {
      try { ws.close(); } catch {}
    }
    // Don't connect until we have at least one MMSI to track
    return;
  }

  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    // Try to refresh subscription live
    try {
      const payload = buildSubscribeMessage(mmsis);
      ws.send(payload);
      console.log("[AIS] Refreshed subscription:", mmsis.size, "MMSIs");
    } catch (e) {
      console.warn("[AIS] Failed to refresh subscription; reconnecting soon:", e?.message);
      try { ws.close(); } catch {}
    }
    return;
  }

  console.log("[AIS] Connecting websocket:", WS_URL);
  ws = new WebSocket(WS_URL, { perMessageDeflate: false });

  ws.on("open", () => {
    try {
      const payload = buildSubscribeMessage(mmsis);
      ws.send(payload);
      console.log("[AIS] Subscribed to", mmsis.size, "MMSIs");
    } catch (e) {
      console.warn("[AIS] Subscription send error:", e?.message);
    }
  });

  ws.on("message", async (data) => {
    try {
      const text = Buffer.isBuffer(data) ? data.toString("utf8") : String(data);
      // Some providers send NDJSON, others JSON array/event
      const lines = text.split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        let obj = null;
        try { obj = JSON.parse(line); } catch { /* ignore */ }
        if (!obj || typeof obj !== "object") continue;
        const { mmsi, lat, lon, ts } = extractAisFix(obj);
        if (!mmsi || lat == null || lon == null) continue;
        if (!currentMmsis.has(mmsi)) continue; // only update items we track

        // Update all tracking rows with this trackingId (multiple shipments could reference same MMSI in demos)
        await prisma.legTrackingStatus.updateMany({
          where: { trackingId: mmsi, mode: "SEA" },
          data: { lastLat: lat, lastLon: lon, lastSeenAt: new Date(ts) },
        });
        // console.log("[AIS] Update", mmsi, lat, lon, new Date(ts).toISOString());
      }
    } catch (e) {
      console.warn("[AIS] Message parse error:", e?.message);
    }
  });

  ws.on("error", (err) => {
    console.warn("[AIS] WebSocket error:", err?.message || err);
  });

  ws.on("close", () => {
    if (shuttingDown) return;
    console.log("[AIS] WebSocket closed. Reconnecting shortly…");
    setTimeout(() => ensureSocket(currentMmsis), 3000);
  });
}

async function main() {
  console.log("[AIS] Worker starting…");
  if (!AIS_TOKEN) {
    console.warn("[AIS] AISSTREAM_API_KEY missing — live AIS disabled. Set key in .env.local");
  }

  currentMmsis = await loadTrackedMmsis();
  console.log("[AIS] Initial MMSIs:", Array.from(currentMmsis));
  ensureSocket(currentMmsis);

  // Periodically refresh the MMSI list (add/remove subscriptions)
  setInterval(async () => {
    try {
      const latest = await loadTrackedMmsis();
      // Compare sets
      const changed =
        latest.size !== currentMmsis.size ||
        Array.from(latest).some((m) => !currentMmsis.has(m));
      if (changed) {
        currentMmsis = latest;
        console.log("[AIS] Tracked MMSIs changed:", Array.from(currentMmsis));
        ensureSocket(currentMmsis);
      }
    } catch (e) {
      console.warn("[AIS] Refresh error:", e?.message);
    }
  }, REFRESH_MS);
}

process.on("SIGINT", async () => {
  shuttingDown = true;
  try { if (ws) ws.close(); } catch {}
  try { await prisma.$disconnect(); } catch {}
  process.exit(0);
});

main().catch((e) => {
  console.error("[AIS] Fatal error:", e);
  process.exit(1);
});
