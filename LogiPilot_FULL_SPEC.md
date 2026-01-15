# LogiPilot – Full Functional & Technical Specification
Version: MVP v1.0 – November 2025

Author: LogiPilot contributors
Status: MVP scope and architecture

1. Executive Summary
LogiPilot is a multimodal logistics planning and live operations platform for sea, air, and road. It provides:
- Shipment creation via structured form or LLM planner that ingests RFQs and documents
- Multimodal route generation with cost, time, fuel, CO₂, and risk estimation
- “Enrich/Optimize” flow that refreshes advisories, weather, and schedules; proposes quantified improvements
- Live tracking for booked shipments: AIS (sea) and OpenSky (air); road trackers later
- PDF quotes and email dispatch
- Operations dashboard with weather-alert overlays and a live right-side news pane, including Hapag-Lloyd advisories stream

MVP goals (must be functional):
- Next.js 14 app (App Router), glassmorphism UI, Google auth
- LLM planner and optimizer connected (OpenAI)
- Route estimators for sea/air/road; costs/CO₂/risk computed
- AIS and OpenSky tracking pipelines with SSE updates
- Schedules provider integration via adapters (DCSA OVS / Maersk OCS / CMA CGM OCS), with realistic mock fallback
- “Enrich” behavior active; optimizer variants selectable
- Weather warnings overlay relevant to tracked routes
- Operations dashboard includes a right-side live news section (general + Hapag-Lloyd advisories)

2. User Journeys
2.1 Shipment Creation (Dashboard)
- Form mode:
  - Fields: origin, destination (ports/airports/inland with autocomplete + geocoding), incoterms, commodity, container type, weight/volume, hazardous flags, shipment value, time windows (earliest pickup, latest delivery), preferred modes (multi-select, ranked), constraints (max transhipments, avoid polygons/regions, cost-time slider), insurance options.
- LLM Planner mode:
  - Input: RFQ text/attachments; planner extracts structured spec; asks concise clarifying questions; presents a “Proposed shipment spec” card → user confirms → creates shipment.
- Generate Routes:
  - Backend returns 2–3+ candidates; each route card shows:
    - Map polylines per leg (colored by mode), leg breakdown (mode, O/D, distance, base duration), typical carriers if known
    - Costs: transport, surcharges, insurance recommendation; CO₂ estimate
    - Risk: overall 0–100 and decomposition (weather, congestion, security)
    - Actions: Select route, Enrich/Optimize, Compare

2.2 Enrich/Optimize Flow
- Updates advisories, weather alerts, optionally schedules changes
- LLM Optimizer proposes 1–3 variants with quantified deltas (±cost/±time/±CO₂/±risk)
- “Before vs After” UI with charts; user can accept a variant as a new route candidate

2.3 Route Selection & Output
- User provides shipper/consignee, client company, emails, and carrier contacts/endpoint refs
- Generates PDF quote & routing sheet; send email(s) to client and carriers
- Status transitions: PLANNED → QUOTED → BOOKED

2.4 Operations Dashboard
- Live global map for BOOKED shipments
  - Sea legs: AIS vessel markers via aisstream.io
  - Air legs: OpenSky aircraft positions
  - Weather alerts overlay (relevant to tracked routes)
- Right-side live news pane:
  - Headlines filtered by origin/destination/route corridor (NewsAPI.org/GDELT)
  - Hapag-Lloyd advisories stream (service/port delays, disruptions)
- Shipment list with filters; per-shipment view with leg timeline, live overlays, risk alerts, and history

3. Non-Functional Requirements
- Latency targets:
  - Route generation: ≤ 3 s for 2–3 options
  - Planner extraction: ≤ 6 s
  - SSE tracking latency: ≤ 3 s after provider event
- Availability: 99% for UI/API; workers auto-recover in ≤ 60 s
- Security: OAuth2 login (Google), RBAC (admin/operator/read-only), rate limiting, CORS restricted
- Multi-tenant ready: tenantId on core entities; row-level filtering in code

4. Technology Stack
Frontend
- Next.js 14 (App Router), React 18, TypeScript
- MapLibre GL (with OSM tiles)
- Glassmorphism CSS (provided classes): sidebar, topbar, card, tag-row, pill-soft, primary-btn, map-widget, composer-grid, etc.
- State/query: React Query (TanStack) for API, Zustand or Context for UI state
- Charts: lightweight (e.g., Recharts) for deltas

Backend
- Next.js route handlers under /api/*
- Node.js 20, TypeScript
- Prisma ORM (Postgres + PostGIS)
- SSE for real-time tracking streams
- Background workers (Node processes) for AIS/OpenSky/Copernicus/Advisories
- Scheduler (Railway cron or worker loop)

Database
- Postgres (Railway) with PostGIS enabled
- Prisma migrations via CI/CD

External Services
- Geocoding: Google Maps/Places API (selected)
- Road routing: GraphHopper (self-hosted on Railway)
- AIS: aisstream.io (WebSocket)
- Air tracking: OpenSky Network (REST polling)
- Weather: OpenWeather (alerts + winds); later StormGlass optional
- LLM: OpenAI (GPT-4.1-mini default; GPT-4.1 optional)
- Email: SMTP provider (Resend/SendGrid/Mailgun)
- Copernicus: Sentinel Hub APIs (optional)
- News: NewsAPI.org; Hapag-Lloyd advisories pages (scrape/ingest)
- Currency FX: exchangerate.host (ECB) or similar

Deployment
- UI/API: Vercel
- DB, Workers, GraphHopper: Railway (or Fly.io for workers)
- Secrets via environment variables; no secrets in repo

5. Architecture Overview
- BFF/API gateway: Next.js route handlers
- Services (logical modules, same codebase in MVP):
  - Shipment Service
  - Routing & Estimation Service (sea/air/road)
  - Cost & CO₂ Service
  - Risk Intelligence Service (weather alerts, advisories, avoid regions)
  - Schedules Service (adapter-based: DCSA OVS / Maersk OCS / CMA CGM OCS; mock fallback)
  - LLM Orchestration (Planner, Optimizer)
  - Tracking Service (AIS/OpenSky) with SSE
  - News & Advisories Service (NewsAPI.org + Hapag-Lloyd ingestor)
  - Documents & Email Service
  - Copernicus Service (optional)
- Workers:
  - AIS Worker (WS consumer → DB → SSE)
  - OpenSky Worker (poller → DB → SSE)
  - Advisories Worker (Hapag-Lloyd pages + curated ports → DB)
  - Weather Alerts Worker (optional prefetch) or on-demand API
  - Copernicus Worker (optional)

6. Data Model (Prisma)
Key notes:
- Added tenantId, currency, and provider logging
- Added NewsItem and Advisory models
- geometryWkt strings for route legs; GeoJSON cached in JSONB for UI

```prisma
// schema.prisma
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

enum ShipmentStatus {
  DRAFT
  PLANNED
  QUOTED
  BOOKED
  IN_TRANSIT
  DELIVERED
  CANCELLED
}

model Shipment {
  id              String   @id @default(cuid())
  tenantId        String
  reference       String
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  originId        String
  destinationId   String
  origin          Location @relation("ShipmentOrigin", fields: [originId], references: [id])
  destination     Location @relation("ShipmentDestination", fields: [destinationId], references: [id])

  incoterms       String?
  commodity       String
  containerType   String
  weightKg        Float
  volumeM3        Float?
  hazardous       Boolean  @default(false)
  valueUsd        Float?

  earliestPickup  DateTime?
  latestDelivery  DateTime?

  modesPreferred  String          // CSV or JSON (SEA,AIR,ROAD with preference)
  priority        String          // "cost" | "time" | "balanced"

  currency        String  @default("USD")
  status          ShipmentStatus @default(DRAFT)

  selectedRouteId String?
  selectedRoute   RouteOption?  @relation("SelectedRoute", fields: [selectedRouteId], references: [id])

  clientId        String?
  client          ClientCompany? @relation(fields: [clientId], references: [id])

  routes          RouteOption[]
  trackingLegs    LegTrackingStatus[]
  copernicusJobs  CopernicusJob[]
}

model Location {
  id        String @id @default(cuid())
  tenantId  String
  name      String
  type      String                 // PORT/AIRPORT/HUB/GENERIC
  code      String?                // UN/LOCODE or IATA/ICAO
  latitude  Float
  longitude Float
}

model RouteOption {
  id              String   @id @default(cuid())
  shipmentId      String
  shipment        Shipment  @relation(fields: [shipmentId], references: [id])
  label           String
  index           Int
  totalCostUsd    Float
  totalTimeHrs    Float
  totalDistanceKm Float
  riskScore       Float
  co2Kg           Float?
  providerNotes   String?
  isOptimized     Boolean @default(false)
  legs            RouteLeg[]
}

model RouteLeg {
  id             String   @id @default(cuid())
  routeId        String
  route          RouteOption @relation(fields: [routeId], references: [id])

  mode           String                 // SEA/AIR/ROAD
  originId       String
  destinationId  String
  origin         Location @relation("LegOrigin", fields: [originId], references: [id])
  destination    Location @relation("LegDestination", fields: [destinationId], references: [id])

  carrierName    String?
  distanceKm     Float
  durationHrs    Float
  fuelKg         Float?
  costUsd        Float
  riskScore      Float

  geometryWkt    String?
  geometryGeojson Json?
  plannedDeparture DateTime?
  plannedArrival   DateTime?
}

model LegTrackingStatus {
  id           String @id @default(cuid())
  tenantId     String
  shipmentId   String
  legId        String?
  trackingId   String
  mode         String
  lastLat      Float?
  lastLon      Float?
  lastSeenAt   DateTime?
  eta          DateTime?
  delayMinutes Int?
}

model CopernicusJob {
  id           String @id @default(cuid())
  tenantId     String
  shipmentId   String
  createdAt    DateTime @default(now())
  status       String                // REQUESTED, PROCESSING, DONE, ERROR
  aoiWkt       String
  timeFrom     DateTime
  timeTo       DateTime
  collection   String
  resultUrl    String?
}

model ClientCompany {
  id        String @id @default(cuid())
  tenantId  String
  name      String
  email     String?
  vatNumber String?
  address   String?
}

model ProviderLog {
  id         String   @id @default(cuid())
  tenantId   String
  provider   String   // DCSA_OVS, MAERSK_OCS, CMA_CGM_OCS, AIS, OPENSKY, OPENWEATHER, NEWSAPI, HAPAG_LLOYD, etc.
  requestId  String?
  status     String
  latencyMs  Int?
  createdAt  DateTime @default(now())
  message    String?
}

model NewsItem {
  id         String   @id @default(cuid())
  tenantId   String
  source     String   // NEWSAPI, HAPAG_LLOYD, CUSTOM_RSS
  title      String
  url        String
  publishedAt DateTime
  regions    String?  // CSV tags (country codes, ports)
  ports      String?  // CSV UN/LOCODEs
  modes      String?  // Relevant modes
}

model Advisory {
  id          String   @id @default(cuid())
  tenantId    String
  source      String   // HAPAG_LLOYD, PORT_AUTHORITY, IHO_NAV
  title       String
  url         String
  publishedAt DateTime
  severity    String?
  category    String?  // congestion, strike, weather, regulation
  locationRef String?  // UN/LOCODE or region
  summary     String?
}
```

Indexes
- Add B-tree indexes on foreign keys (shipmentId, routeId, clientId)
- Add indexes on (tenantId), (mode), (publishedAt desc)
- Consider GIST indexes later if we store geometry columns

7. Routing & Estimation (MVP)
7.1 Road (GraphHopper)
- Hosted on Railway; truck profile via custom_model (speed caps, penalties)
- Input: origin/destination coords; returns distance and duration
- Retry with basic fallbacks; log latency to ProviderLog

7.2 Sea (Great-circle + dwell)
- Distance: haversine; speed ~ 17 kts; convert with 1 kt = 1.852 km/h
- Dwell: configurable port handling constants; congestion multiplier from advisories
- Future adapter: VISIR2/WeatherRoutingTool behind SeaSimulationService interface

7.3 Air (Great-circle + OpenAP)
- Distance: great-circle
- Base speed: 850–900 km/h; adjust with winds aloft (OpenWeather)
- OpenAP-based fuel and performance estimates by inferred aircraft class
- Aircraft type inference:
  - From similar OpenSky historical O/D when available; else by distance threshold mapping (narrow/widebody cargo)

7.4 Costs & CO₂
- Per-leg costUsd = base(distance × kmRate or fuelKg × price) + fees (port/airport) + surcharges (risk, congestion)
- CO₂: either per-mode factor × distance or fuelKg × emission factor
- Configurable tariff tables per port/airport/region

7.5 Risk Scoring
- Overall 0–100; baseline 20; add contributions:
  - Weather alerts in corridor
  - Port congestion/advisories (e.g., Hapag-Lloyd, port authority)
  - Security or special zones (avoid polygons)
- Decomposition: weather, congestion, security/regulatory

8. Schedules Providers
8.1 Adapter Pattern
- Providers implement interface:
  - searchSchedules(params: { mode, originCode, destCode, dateFrom, dateTo }): ScheduleResult[]
  - Params use UN/LOCODE (ports) and IATA/ICAO (airports)
- Providers:
  - DCSA OVS (Digital Container Shipping Association): if reachable via carrier(s)
  - Maersk OCS: Maersk Ocean Commercial Schedules API
  - CMA CGM OCS
- Mock fallback:
  - Realistic seeded results with timestamps and carriers; tagged provider="MOCK"

8.2 UI
- On route cards or a “See schedules” drawer: show available sailings with carrier, ETD/ETA, service name; show a provider tag (DCSA/MAERSK/CMA/Mock)

9. Tracking
9.1 AIS (Sea)
- aisstream.io WebSocket
- Worker subscribes; filters MMSI/IMO of our legs; writes positions with timestamps; echoes events to active SSE streams
- Backoff on disconnect; ProviderLog entries

9.2 OpenSky (Air)
- Poll /states/all every 10–20 s (auth if possible)
- Filter icao24 by our tracked legs; write latest state (lat/lon/alt/heading/ts)
- SSE streaming for relevant shipments

9.3 Road
- Placeholder device feed interface; mock a few updates; later connect telematics/GPS providers

10. Weather, Risk & Advisories
10.1 Weather
- OpenWeather Alerts endpoint; derive overlays near the route’s buffered corridor
- Winds aloft: OpenWeather to adjust air estimates

10.2 Advisories & Hapag-Lloyd Stream
- Advisories Worker scrapes/ingests Hapag-Lloyd service advisories pages (e.g., port delays, service suspensions). Normalize to Advisory model with source=HAPAG_LLOYD
- Curated list of port authority advisories where feasible
- IHO navigation warnings index for discovery (future); selected feeds as available
- Correlate advisories to shipments by matching port codes, country/region keywords

10.3 News Aggregation
- /api/news proxies NewsAPI.org (keyword filters by O/D/regions) and merges with Hapag-Lloyd advisories
- Right-side pane in Operations dashboard lists time-ordered headlines with source badges; clicking opens source

11. LLM Orchestration
11.1 Planner
- Input: RFQ text or OCR text; optional fileId
- Tools:
  - geocode(name) → Google Maps/Places; returns resolved Location object
  - validate_incoterms(value)
  - check_dates(window)
- Output: strict JSON shipment spec; missing fields list; clarifying questions (≤ 3 concise)
- UI: Chat-style with quick-reply chips; can auto-fill form on confirm

11.2 Optimizer (“Enrich”)
- Input: route option + cost/risk breakdowns + latest weather/advisories/schedules deltas
- Output: up to 3 variants; each has change set (e.g., shift departure 12h, alternate transshipment port), quantified deltas, and rationale
- Accept variant appends a new RouteOption with isOptimized=true

12. API Endpoints
12.1 Shipments
- POST /api/shipments
  - body: { tenantId, reference?, origin, destination, fields… }
  - returns: Shipment with id
- GET /api/shipments?status=&q=&clientId=
- GET /api/shipments/[id]
- POST /api/shipments/route
  - body: { shipmentId, constraints?, preference?, currency? }
  - returns: [RouteOption] with legs, totals, cost/risk/CO₂
- POST /api/shipments/[id]/select-route
  - body: { routeId, status?: "PLANNED" | "QUOTED" }

12.2 LLM
- POST /api/llm/planner
  - body: { text | fileId, defaults? }
  - returns: { spec, missingFields, questions }
- POST /api/llm/optimizer
  - body: { routeOptionId | routeOption, hints? }
  - returns: { variants: [{ changes[], deltas, explanation }] }

12.3 Tracking (SSE)
- GET /api/tracking/ais-stream?shipmentId=… | tenantId=…
- GET /api/tracking/opensky?shipmentId=…

12.4 Schedules
- GET /api/carrier-schedules/search?mode=SEA&origin=CN_SGH&destination=NL_RTM&from=2025-02-01
  - returns provider-tagged results or mock with provider="MOCK"

12.5 Weather & News
- GET /api/weather/alerts?bbox=… | ?routeId=… → summarized alerts
- GET /api/news?shipmentId=… | ?q=… → headlines merged with Hapag-Lloyd advisories

12.6 PDF & Email
- POST /api/shipments/[id]/export-pdf → signed URL or streamed response
- POST /api/shipments/[id]/send-quote → sends email with PDF attachment/link

12.7 Copernicus (optional)
- POST /api/shipments/[id]/copernicus-request → creates CopernicusJob (REQUESTED)

12.8 Auth
- NextAuth (Auth.js) with Google OAuth
- Middleware enforcing tenantId on requests

13. UI Structure (Next.js App Router)
```
app/
  layout.tsx
  globals.css        // glassmorphism CSS (provided)
  shipments/
    page.tsx         // create/list shipments; tabs: Form | Planner Chat
    [id]/
      page.tsx       // detail view: routes, enrich, PDF/email, copernicus, live tracking
  operations/
    page.tsx         // live dashboard: map + list + right-side news pane
api/
  shipments/
  llm/
  tracking/
  carrier-schedules/
  weather/
  news/
src/
  components/        // RouteCard, ComparePanel, EnrichOverlay, PlannerChat, Map, NewsPane
  lib/               // routing, cost, risk, providers, prisma, auth, utils
  workers/           // aisWorker, openskyWorker, advisoriesWorker, copernicusWorker
```

13.1 Key Components
- RouteCard: shows cost/time/risk/CO₂, provider tags, actions
- ComparePanel: multi-select compare with small charts
- EnrichOverlay: “Before vs After” deltas
- PlannerChat: extract spec, ask clarifications, fill form
- Map: polylines per leg; live markers; weather overlays
- NewsPane (right side on /operations): merged news + Hapag-Lloyd advisories; filters by selected shipment

13.2 Currency & Units
- Topbar dropdown: USD (default) / EUR / CHF / AED
- Prices stored internally in USD; convert on UI via daily FX rates
- Units: metric (kg, km)

14. Environment Variables (.env)
- DATABASE_URL=postgresql://…
- OPENAI_API_KEY=…
- GOOGLE_MAPS_API_KEY=…
- GRAPHHOPPER_BASE_URL=https://graphhopper-service.up.railway.app
- AISSTREAM_API_KEY=…
- OPENSKY_USER=…
- OPENSKY_PASS=…
- OPENWEATHER_API_KEY=…
- NEWSAPI_KEY=…
- HAPAGLLOYD_ADVISORIES_URLS=https://www.hapag-lloyd.com/en/services-information/news.html,…
- EMAIL_SMTP_HOST=…
- EMAIL_SMTP_USER=…
- EMAIL_SMTP_PASS=…
- SENTINEL_CLIENT_ID=…          # optional
- SENTINEL_CLIENT_SECRET=…      # optional

Railway service variables (GraphHopper)
- GRAPHHOPPER_PORT=8989
- JAVA_OPTS=-Xmx4g
- Optional GH_WEB_JSON/custom_model_file for truck profile

15. Workers
15.1 AIS Worker
- Input: wss://stream.aisstream.io/v0/stream?token=API_KEY
- Behavior: subscribe; filter ships matching our shipment legs; update LegTrackingStatus and broadcast to SSE
- Backoff: exponential on disconnect
- Observability: ProviderLog + heartbeats

15.2 OpenSky Worker
- Poll: GET https://opensky-network.org/api/states/all (10–20s)
- Filter: icao24 set and airports in corridor
- Write latest positions; SSE push for subscribers

15.3 Advisories Worker (Hapag-Lloyd + curated)
- Scrape Hapag-Lloyd advisories pages (service/port delay posts)
- Parse title, url, publish date, category; map to Advisory
- Map to ports/regions where possible
- Merge into News pane and Risk scoring

15.4 Copernicus Worker (optional)
- Process REQUESTED jobs via Sentinel Hub; store resultUrl

16. Security, Auth, and Tenancy
- Auth: Google OAuth via NextAuth; tokens stored server-side
- RBAC: admin/operator/read-only
- Tenant enforcement: tenantId on all core tables; filter by session’s tenant
- Rate limits: IP + session-level for /api/llm/*, /api/carrier-schedules/*, /api/news
- Input validation: Zod schemas per endpoint
- Secrets: environment variables; rotate keys; Vercel/ Railway secret stores
- CORS: restrict to app domain

17. Observability
- Logging: pino/winston; JSON logs with requestId
- Metrics: route generation latency, SSE uptime, worker heartbeats, provider errors
- Error tracking: Sentry
- ProviderLog table for external calls (status, latency, messages)

18. MVP Acceptance Criteria (Expanded)
- Create shipment via form or LLM planner (with clarifying Qs) → returns ≥ 2 route candidates
- Each route has legs, cost/time/CO₂/risk; provider tags visible for schedule lookups
- “Enrich” produces ≥ 1 viable variant with quantified deltas; user can accept → new candidate
- Operations dashboard:
  - Live AIS and OpenSky markers for tracked legs
  - Weather alerts overlay along route corridors
  - Right-side News pane shows merged headlines and Hapag-Lloyd advisories relevant to the route
- PDF quote and email dispatch work; currency switching consistent
- Auth via Google; basic RBAC; rate limits enforced
- Deployment guides tested (local + cloud)

19. Deployment Guide
19.1 Local
- docker run -p 8989:8989 ghcr.io/graphhopper/graphhopper:latest
- pnpm install
- npx prisma generate && npx prisma migrate dev
- pnpm dev (Next.js)
- node src/workers/aisWorker.js
- node src/workers/openskyWorker.js
- node src/workers/advisoriesWorker.js

19.2 Railway (DB + Workers + GraphHopper)
- railway init && railway link
- Add Postgres; enable PostGIS:
  - CREATE EXTENSION postgis;
- Deploy GraphHopper service with JAVA_OPTS -Xmx4g and persistent volume for graph-cache
- Deploy AIS/OpenSky/Advisories workers as separate services
- Set env vars on each service

19.3 Vercel (UI/API)
- Import GitHub repo
- Add ENV variables (DATABASE_URL, OPENAI_API_KEY, GOOGLE_MAPS_API_KEY, …)
- Set GRAPHHOPPER_BASE_URL to Railway service URL
- Deploy

20. Roadmap (Post-MVP)
- VISIR2/WeatherRoutingTool integration via SeaSimulationService
- BlueSky/OpenAP full performance + fuel planning
- Carrier bookings via APIs (DCSA booking, carrier-specific)
- EDIFACT/UN/CEFACT message generation
- Historical lane performance analytics; consolidation optimizer
- Multi-agent LLM chain for complex planning
- Road telematics integrations

21. Example Algorithms (MVP)
Sea estimate
```ts
export function seaRouteEstimate(origin, destination) {
  const distanceKm = haversine(origin, destination);
  const speedKts = 17;
  const durationHrs = (distanceKm / 1.852) / speedKts;
  const fuelKg = distanceKm * 10;
  const costUsd = distanceKm * 0.22; // configurable per region
  return { mode: 'SEA', distanceKm, durationHrs, fuelKg, costUsd };
}
```

Air estimate (OpenAP-adjusted)
```ts
export function airRouteEstimate(origin, destination, windKmh = 0, aircraft = 'generic_widebody') {
  const distanceKm = haversine(origin, destination);
  const baseSpeed = 870; // km/h
  const adjSpeed = Math.max(600, baseSpeed + windKmh);
  const durationHrs = distanceKm / adjSpeed;
  const fuelKg = distanceKm * 2.8; // tuned by aircraft class
  const costUsd = distanceKm * 0.55;
  return { mode: 'AIR', distanceKm, durationHrs, fuelKg, costUsd };
}
```

Cost model
```ts
export function calcRouteCost(route, tariffs) {
  let total = 0;
  for (const leg of route.legs) {
    const fees = (tariffs.portFees[leg.origin.code] ?? 0) + (tariffs.portFees[leg.destination.code] ?? 0);
    const sur = (tariffs.riskMultipliers[leg.mode] ?? 1) * (leg.riskScore / 100);
    const legCost = leg.costUsd + fees + (leg.costUsd * sur);
    total += legCost;
  }
  return { totalUsd: total };
}
```

Risk scoring
```ts
export function calcRouteRisk(route, alerts, advisories) {
  let score = 20;
  for (const leg of route.legs) {
    const weather = alerts.filter(a => overlaps(leg.geometryGeojson, a.area)).length * 5;
    const adv = advisories.filter(x => touches(leg, x)).length * 3;
    score += (leg.riskScore ?? 0) + weather + adv;
  }
  return { score: Math.min(100, score) };
}
```

22. Compliance & Licensing
- Respect provider ToS (aisstream, OpenSky, OpenWeather, NewsAPI, Google Maps, carriers)
- Attribute OSM tiles; adhere to usage limits
- Do not store or redistribute content beyond allowed caching windows

23. Testing Strategy
- Unit tests for estimators, cost/risk math, adapters
- Integration tests for /api/shipments/route and /api/llm/*
- Smoke tests for workers connectivity (AIS/OpenSky)
- E2E happy path: create → routes → enrich → select → export → email
- Load test route generation and SSE with small scale

24. Risks & Mitigations
- Provider rate limits: caching, backoff, mock fallback
- Geocoding ambiguities: planner must ask clarifying questions; prefer codes (UN/LOCODE/IATA/ICAO)
- Weather/advisory parsing: start with reliable sources (OpenWeather + Hapag-Lloyd), evolve parsers

25. Open Items (tracked)
- Obtain/confirm API keys: Google Maps, OpenWeather, NewsAPI, aisstream.io, OpenSky (user/pass), carriers (Maersk/DCSA/CMA)
- Seed datasets for ports/airports/hubs with codes and coordinates
- Define initial tariff tables and dwell constants per region
