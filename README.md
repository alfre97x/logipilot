# LogiPilot

LogiPilot is a multimodal logistics planning and operations dashboard.

It supports:
- Creating shipments (origin/destination + cargo attributes)
- Generating route candidates (SEA / AIR / ROAD)
- Enriching candidates with **risk + insurance estimate + narrative + alternatives** (optional LLM)
- Generating additional candidates from suggested alternatives
- Tracking shipments in an operations dashboard (simulated by default, optional AIS worker)
- Producing a printable route summary (HTML/PDF) and drafting/sending an RFQ email (SMTP optional)

> **Repository layout**
> - `logipilot/` → Next.js application (UI + API)
> - `sea-solver/` → local SEA routing upstream (Express) used by the app’s `/api/sea/route` proxy

---

## How to use the application

### 1) Shipments (Create + Plan)
Open:
- http://localhost:3000/shipments

#### Shipment creation
On the **Shipments** page you can create a shipment using the form:
- **Origin / Destination**
  - Name + optional code
  - Lat/Lon coordinates
  - Autocomplete suggestions come from `/api/places` (Nominatim / OpenStreetMap)
- **Cargo & policy**
  - Commodity, container type, weight, value
- **Scheduling**
  - Earliest pickup / latest delivery (optional)

Click **Create shipment**.

#### Route candidate generation
After creating a shipment:
- click **Generate routes** to create up to 3 candidates.

Server endpoint:
- `POST /api/shipments/route` with `{ shipmentId, count }`

How candidates are generated:
- Uses `generateBaselineCandidates()` in `logipilot/src/lib/routing.ts`
- SEA and AIR use great-circle estimates by default
- ROAD uses GraphHopper if configured, otherwise falls back to OSRM and then a conservative heuristic
- If `VISIR_BASE_URL` is configured, SEA legs can be replaced by a more realistic polyline via `/api/sea/route`

#### Selecting a route
Each candidate has a **Select** button.

Server endpoint:
- `POST /api/shipments/[id]/select-route` with `{ routeId, status }`

Selecting a route enables downstream features like tracking and operations monitoring.

---

### 2) Alternative “AI shipment directions” (Enrich + generate new candidates)

On a route candidate, click **Enrich & analyze**.

What happens:
1. `POST /api/shipments/[id]/enrich` loads the shipment + the candidate route.
2. It calls `POST /api/llm/analyst` to produce:
   - risk score (0–100)
   - optional insurance estimate (USD)
   - narrative summary
   - 1–3 suggested alternatives
3. `/api/shipments/[id]/enrich` also calls `/api/news` and returns **relevant news** (filtered by shipment/leg hints).

**Optional LLM behavior**
- If `OPENAI_API_KEY` is set, `/api/llm/analyst` will call OpenAI.
- If not set, it returns a deterministic heuristic analysis and still provides at least one actionable alternative when possible.

#### Generating a new candidate from an alternative
In the analysis block, alternatives that are actionable show a **Generate candidate** button.

Server endpoint:
- `POST /api/shipments/[id]/alternatives/apply`

Currently implemented action:
- `origin_port_swap` → generate a new SEA-first candidate by swapping the snapped origin port.

---

### 3) Tracking (Operations dashboard)

Open:
- http://localhost:3000/operations

What you get:
- A list of shipments that are “active” (either have a selected route, or are not in planning states)
- A map with the selected route geometry
- A tracking position for the selected shipment
- A route-specific advisories/news carousel

Tracking modes:
- **Simulated (default)**
  - If the selected route has geometry + ETD/ETA, we interpolate a live position along the polyline.
- **AIS-backed (optional)**
  - If you run `npm run workers:ais` and set `AISSTREAM_API_KEY`, the worker writes positions into the database.
  - The `/api/shipments/[id]/tracking` endpoint prefers recent stored fixes.

Set tracking IDs:
- In Operations you can assign a tracking ID (MMSI/Flight ident) and save it.
- Endpoint:
  - `POST /api/shipments/[id]/tracking` with `{ trackingId, mode }`

---

## How to run locally

### Prerequisites
- Node.js 18+ (Node 20 recommended)
- npm

### 1) Install dependencies
```bash
cd logipilot
npm install
```

```bash
cd sea-solver
npm install
```

### 2) Configure environment

The Next.js app reads:
- `logipilot/.env.local` (runtime)
- `logipilot/.env` (Prisma CLI)

### 3) Generate Prisma client
```bash
cd logipilot
npm run prisma:generate
```

### 4) Start the SEA routing upstream (optional but recommended)

Option A (Docker):
```bash
docker compose up --build
```

Option B (Node):
```bash
cd sea-solver
npm start
```

### 5) Start the Next.js dev server
```bash
cd logipilot
npm run dev
```

### URLs
- Shipments: http://localhost:3000/shipments
- AI planner: http://localhost:3000/planner
- Operations: http://localhost:3000/operations

### Smoke tests
- Check the app:
  - `curl.exe -i http://localhost:3000/shipments`
- Check sea-solver:
  - `curl.exe -i http://localhost:8080/health`
- Check SEA proxy:
  - `curl.exe "http://localhost:3000/api/sea/route?origin=121.4737,31.2304&destination=4.4777,51.9244&vessel_class=panamax"`

---

## Tech stack, architecture, and services

### Frontend
- **Next.js 16** (App Router) + React
- UI pages:
  - `logipilot/src/app/shipments/page.tsx`
  - `logipilot/src/app/planner/page.tsx`
  - `logipilot/src/app/operations/page.tsx`
- Mapping:
  - MapLibre GL for route polylines on the planning screens
  - Leaflet (via `LiveLeafletMap`) for the operations view

### Backend (API)
Implemented as Next.js Route Handlers under `logipilot/src/app/api/*`.

Key endpoints:
- Shipments CRUD: `/api/shipments`, `/api/shipments/[id]`
- Route generation: `/api/shipments/route`
- Enrichment/analysis: `/api/shipments/[id]/enrich`
- Apply alternatives: `/api/shipments/[id]/alternatives/apply`
- Tracking (simulated + optional AIS): `/api/shipments/[id]/tracking`
- News/advisories:
  - `/api/news` (general)
  - `/api/news/route` (route-token scored)
- Places: `/api/places` (Nominatim)
- SEA routing proxy: `/api/sea/route` (normalizes an upstream provider)

### Database
- Prisma ORM (`logipilot/prisma/schema.prisma`)
- Local dev uses **SQLite** (`DATABASE_URL="file:./prisma/dev.db"`)

### Containers / services

#### `sea-solver` (local)
- Express service (`sea-solver/server.js`)
- Provides `GET /route?...` returning a LineString geometry + distance/duration/fuel.
- Used by the app through the proxy:
  - `logipilot/src/app/api/sea/route.ts`
  - Configure with `VISIR_UPSTREAM_URL=http://localhost:8080`.

#### AIS worker (optional)
- `logipilot/src/workers/aisWorker.js`
- Reads `AISSTREAM_API_KEY` and connects to `wss://stream.aisstream.io/...`
- Updates `LegTrackingStatus` rows in the DB.

#### AI (LLM) integration (optional)
- Planner: `POST /api/llm/planner`
  - Extracts a shipment spec from text and optionally uses OpenAI if configured.
- Analyst: `POST /api/llm/analyst`
  - Produces risk narrative + alternatives.
  - Has a deterministic fallback when `OPENAI_API_KEY` is missing.

---

## What to improve / missing work

### Gaps / inconsistencies to address
- `logipilot/package.json` includes scripts for `workers:opensky` and `workers:advisories`, but the corresponding files are not present.
- Status values are used as raw strings in some endpoints (example: email route sets status to `ACTIVE`). Consider switching to a strict enum.
- `logipilot/.env.local` is committed (per request). This is unsafe for real deployments.

### Recommended improvements
- Add tests (unit + integration) for route generation, enrichment, and tracking.
- Improve tracking to support OpenSky live ingestion similarly to AIS.
- Add proper auth (NextAuth) and tenant isolation if multi-user is required.
- Add rate limiting on `/api/llm/*` and external scrapers.
- Add proper caching and ToS-compliant fetching for news/advisories sources.

---

## Other docs
- SEA routing providers: `logipilot/docs/marine-routing-providers.md`

