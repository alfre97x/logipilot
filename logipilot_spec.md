# LogiPilot – MVP Technical Specification
Multimodal Logistics Optimization Platform  
Version: MVP v1 – February 2025

## 1. Overview
LogiPilot is a multimodal logistics planner and real-time operations dashboard providing:

Route planning across Sea / Air / Road

Cost, time, fuel, emissions estimation

Risk scoring (weather + disruptions)

AIS (ships) & OpenSky (air) live tracking

"Enrich" route optimizer powered by an AI agent

Shipment creation via form or LLM planner

Optional carrier schedule search

Optional Copernicus (Sentinel) satellite imagery on demand

PDF quote generation & email sending

Full Next.js Glassmorphism UI (provided CSS)

2. Technology Stack
Frontend

Next.js 14 (App Router)

React 18

TypeScript

MapLibre / Leaflet

Tailwind (optional) + custom CSS (glass UI)

Backend

Next.js Route Handlers under /api/*

Node 20

Prisma ORM

Workers (Node processes) for AIS / OpenSky / Copernicus

SSE/WebSockets for real-time data

Database

Postgres + PostGIS (hosted on Railway)

Prisma migration CI/CD

External Services

GraphHopper (self-hosted routing engine)

AIS: https://aisstream.io
 (websocket)

Air tracking: OpenSky Network API

Copernicus: Sentinel Hub / CDSE APIs

Weather API: OpenWeather or StormGlass

LLM: OpenAI (GPT-4.1-mini / GPT-4.1 / GPT-o)

Email: SMTP provider (Mailgun / SendGrid / Resend)

Deployment

Frontend: Vercel

Backend API routes: same (Next.js)

Workers (background jobs): Railway or Fly.io

GraphHopper: Docker container on Railway

Database: Railway Postgres

3. MVP Scope Summary
Included

Shipment creation (form + LLM planner)

Multimodal route generation (2–3 options)

Sea/Air/Road calculation:

Distance

ETA

Fuel estimate

Cost model

Risk model

LLM "Enrich" agent

AIS + OpenSky live tracking

Copernicus snapshot on demand

Carrier slot provider stub (mock + real API-ready)

PDF quote generation

Email sender

Operations dashboard map + sidebar

Out of Scope (for now)

Full carrier booking integration (UI-ready, API later)

EDIFACT, EDI, UN/CEFACT messages

Advanced weather routing (VISIR2)

Advanced air simulation (BlueSky/OpenAP)

4. Database Schema (Prisma)
// schema.prisma

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

model Shipment {
  id              String   @id @default(cuid())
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
  valueEur        Float?

  earliestPickup  DateTime?
  latestDelivery  DateTime?

  modesPreferred  String
  priority        String

  status          ShipmentStatus @default(DRAFT)

  selectedRouteId String?
  selectedRoute   RouteOption?  @relation("SelectedRoute", fields: [selectedRouteId], references: [id])

  clientId        String?
  client          ClientCompany? @relation(fields: [clientId], references: [id])

  routes          RouteOption[]
  trackingLegs    LegTrackingStatus[]
  copernicusJobs  CopernicusJob[]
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

model Location {
  id        String @id @default(cuid())
  name      String
  type      String
  code      String?
  latitude  Float
  longitude Float
}

model RouteOption {
  id             String   @id @default(cuid())
  shipmentId     String
  shipment       Shipment @relation(fields: [shipmentId], references: [id])
  label          String
  index          Int
  totalCostEur   Float
  totalTimeHrs   Float
  totalDistanceKm Float
  riskScore      Float
  co2Kg          Float?
  isOptimized    Boolean @default(false)
  legs           RouteLeg[]
}

model RouteLeg {
  id           String   @id @default(cuid())
  routeId      String
  route        RouteOption @relation(fields: [routeId], references: [id])

  mode         String
  originId     String
  destinationId String
  origin       Location @relation("LegOrigin", fields: [originId], references: [id])
  destination  Location @relation("LegDestination", fields: [destinationId], references: [id])

  carrierName  String?
  distanceKm   Float
  durationHrs  Float
  fuelKg       Float?
  costEur      Float
  riskScore    Float
  geometryWkt  String?
}

model LegTrackingStatus {
  id           String @id @default(cuid())
  shipmentId   String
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
  shipmentId   String
  createdAt    DateTime @default(now())
  status       String
  aoiWkt       String
  timeFrom     DateTime
  timeTo       DateTime
  collection   String
  resultUrl    String?
}

model ClientCompany {
  id        String @id @default(cuid())
  name      String
  email     String?
  vatNumber String?
  address   String?
}

5. API Endpoints
5.1 Shipment Creation
POST /api/shipments

Creates a new shipment.

POST /api/shipments/route

Generates multiple route options.

POST /api/shipments/[id]/select-route

Marks selected route.

5.2 Route Optimizer (LLM)
POST /api/llm/planner

Extracts shipment spec from text.

POST /api/llm/optimizer

Suggests optimized variants.

5.3 Tracking
GET /api/tracking/ais-stream

SSE stream of AIS updates.

GET /api/tracking/opensky

SSE for aircraft positions.

Workers:

workers/aisWorker.ts

workers/openskyWorker.ts

5.4 Copernicus
POST /api/shipments/[id]/copernicus-request

Creates job for satellite snapshot.

Worker:

workers/copernicusWorker.ts

5.5 Carrier Schedules
GET /api/carrier-schedules/search

Wrapper for provider(s).

5.6 PDF & Email
POST /api/shipments/[id]/export-pdf
POST /api/shipments/[id]/send-quote
6. Frontend Structure
app/
  layout.tsx
  globals.css
  shipments/
    page.tsx            # create/list shipments
    [id]/
      page.tsx          # detail + copernicus + tracking
  operations/
    page.tsx            # live dashboard
api/
  shipments/
  llm/
  tracking/
  carrier-schedules/
src/
  components/
  lib/
  workers/

7. Workers
AIS Worker (WebSocket)

Connect to wss://stream.aisstream.io/v0/stream

Update Postgres every new position

Forward updates to SSE

OpenSky Worker

Poll /states/all every 10–20 seconds

Filter ICAO24 IDs we track

Update DB + SSE

Copernicus Worker

Poll DB for CopernicusJob.status = "REQUESTED"

Use Sentinel Hub Catalog API to search

Generate preview image through Process API

Store URL in DB

8. Deployment Guide
8.1 Railway Setup (DB + Workers + GraphHopper)
Create a Railway project
railway init
railway link

Spin up Postgres

Add → Database → Postgres

Enable PostGIS extension:

CREATE EXTENSION postgis;

Run Migrations
npx prisma generate
npx prisma migrate deploy

8.2 Run GraphHopper on Railway
Dockerfile:
FROM ghcr.io/graphhopper/graphhopper:latest


Railway Variables:

GRAPHHOPPER_PORT=8989
JAVA_OPTS=-Xmx4g

8.3 Deploy Workers

Each worker is its own Railway service:

1. AIS Worker
railway init
railway up


Env:

AISSTREAM_API_KEY=xxx
DATABASE_URL=postgres://...

2. OpenSky Worker
OPENSKY_USER=...
OPENSKY_PASS=...

3. Copernicus Worker
SENTINEL_CLIENT_ID=...
SENTINEL_CLIENT_SECRET=...

8.4 Deploy Next.js on Vercel

Push repo to GitHub

Connect Vercel → Import Repo

Add ENV variables:

DATABASE_URL=...
OPENAI_API_KEY=...
GRAPHHOPPER_BASE_URL=https://graphhopper-your-railway.app
AIS_SSE_URL=https://your-worker.railway.app/ais-sse
OPENSKY_SSE_URL=https://your-worker.railway.app/opensky-sse


Deploy

9. Step-by-Step Launch Instructions (End-to-End)
Step 1 — Clone Repo
git clone git@github.com:yourname/logipilot.git
cd logipilot

Step 2 — Install
pnpm install

Step 3 — Configure ENV

Create .env:

DATABASE_URL="postgresql://..."
OPENAI_API_KEY="..."
GRAPHHOPPER_BASE_URL="http://localhost:8989"
AISSTREAM_API_KEY="..."
OPENSKY_USER=""
OPENSKY_PASS=""
SENTINEL_CLIENT_ID=""
SENTINEL_CLIENT_SECRET=""
WEATHER_API_KEY=""
EMAIL_SMTP_HOST=""
EMAIL_SMTP_USER=""
EMAIL_SMTP_PASS=""

Step 4 — Start GraphHopper
docker run -p 8989:8989 ghcr.io/graphhopper/graphhopper:latest

Step 5 — Start Next.js
pnpm dev

Step 6 — Start Workers

AIS:

node workers/aisWorker.js


OpenSky:

node workers/openskyWorker.js


Copernicus:

node workers/copernicusWorker.js

Step 7 — Open UI

http://localhost:3000/shipments

Create shipment → run planner → generate routes → enrich → export → send.

Step 8 — Monitor Live Dashboard

http://localhost:3000/operations

You will see:

Real-time AIS ships

Real-time aircraft

Weather overlays

Risk warnings

10. UI / UX: Glassmorphism

All UI uses your provided CSS (globals.css).
Components mirror the style:

.sidebar

.topbar

.card

.composer-grid

.map-widget

.tag-row

.pill-soft

.primary-btn

Developers simply use the same class names to match the design.

11. Future Extensions (Phase 2+)

VISIR2 sea routing integration for dynamic met-ocean sailing

BlueSky/OpenAP for aircraft performance modeling

Carrier API integrations (booking, rates, capacity)

EDIFACT outputs

Historical lane performance analytics

Multi-agent LLM chain-of-thought planner

Multi-shipment consolidation optimizer

12. Appendix: Code Snippets (Core)
Sea Route Estimator (Simple)
export function seaRouteEstimate(origin, destination) {
  const distanceKm = haversine(origin, destination);
  const speedKts = 17;
  const durationHrs = (distanceKm / 1.852) / speedKts;

  return {
    mode: 'SEA',
    distanceKm,
    durationHrs,
    fuelKg: distanceKm * 10,
    costEur: distanceKm * 0.2,
  };
}

Air Route Estimator
export function airRouteEstimate(origin, destination) {
  const distanceKm = haversine(origin, destination);
  const speedKmh = 850;
  const durationHrs = distanceKm / speedKmh;

  return {
    mode: 'AIR',
    distanceKm,
    durationHrs,
    fuelKg: distanceKm * 3,
    costEur: distanceKm * 0.5,
  };
}

Cost Model
export function calcRouteCost(route) {
  let total = 0;
  for (const leg of route.legs) total += leg.costEur;
  return { total };
}

Risk Scoring
export function calcRouteRisk(route) {
  let score = 20;
  for (const leg of route.legs) score += leg.riskScore ?? 0;
  return { score };
}