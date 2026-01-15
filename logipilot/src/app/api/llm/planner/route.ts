import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

/**
 * LLM Planner with tool-assisted extraction
 * POST /api/llm/planner
 * body: { text?: string; defaults?: { incoterms?: string; priority?: "cost" | "time" | "balanced" } }
 * returns: { spec, missingFields, questions }
 *
 * Behavior:
 * - Heuristic extraction (regex-based) as baseline
 * - Optional LLM JSON extraction if OPENAI_API_KEY is configured (merged with heuristics)
 * - Tools:
 *    - geocode via internal /api/places (Nominatim) for origin/destination
 *    - validateIncoterms against canonical list
 *    - checkDates: normalize and ensure ordering
 */

const bodySchema = z.object({
  text: z.string().min(3).optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "system"]),
        content: z.string().min(1),
      })
    )
    .optional(),
  defaults: z
    .object({
      incoterms: z.string().optional(),
      priority: z.enum(["cost", "time", "balanced"]).optional(),
    })
    .optional(),
});

type Mode = "SEA" | "AIR" | "ROAD";

type Place = {
  name: string;
  code?: string | null;
  latitude: number;
  longitude: number;
};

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

type LlmEndpointPlace = { name?: string };
type LlmJson = Partial<PlannerSpec> & {
  origin?: Place | LlmEndpointPlace;
  destination?: Place | LlmEndpointPlace;
  questions?: string[];
};
function hasName(x: unknown): x is { name?: string } {
  return !!x && typeof x === "object" && "name" in (x as Record<string, unknown>);
}

const INCOTERMS = [
  "EXW",
  "FCA",
  "FAS",
  "FOB",
  "CPT",
  "CIP",
  "CFR",
  "CIF",
  "DAP",
  "DPU",
  "DDP",
] as const;
type Incoterm = typeof INCOTERMS[number];

function canonicalIncoterm(s?: string): Incoterm | undefined {
  if (!s) return;
  const up = s.trim().toUpperCase();
  const found = INCOTERMS.find((x) => x === up);
  return found ?? undefined;
}

function validateIncoterms(incoterm?: string) {
  const canon = canonicalIncoterm(incoterm);
  return {
    ok: !!canon,
    code: canon,
    input: incoterm,
  };
}

function toIso(d: Date | string | number | undefined): string | undefined {
  if (d == null) return;
  const date = d instanceof Date ? d : new Date(d);
  const t = date.getTime();
  if (Number.isNaN(t)) return;
  return new Date(t).toISOString();
}

function addDays(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

function parseRelativeOrIso(text: string): { earliestPickup?: string; latestDelivery?: string } {
  // relative phrases
  const within = text.match(/\bwithin\s+(\d{1,3})\s+days?\b/i) || text.match(/\bin\s+(\d{1,3})\s+days?\b/i);
  const byDate = text.match(/\bby\s+(\d{4}-\d{2}-\d{2})\b/i);
  const onOrFrom = text.match(/\b(?:pickup|earliest|from)\s*(?:on|:)?\s*(\d{4}-\d{2}-\d{2})\b/i);

  let earliestPickup: string | undefined;
  let latestDelivery: string | undefined;

  if (onOrFrom) {
    const d = new Date(onOrFrom[1]);
    if (!Number.isNaN(d.getTime())) earliestPickup = d.toISOString();
  }
  if (within) {
    const days = parseInt(within[1], 10);
    if (Number.isFinite(days) && days > 0 && days < 366) latestDelivery = addDays(days);
  }
  if (byDate) {
    const d = new Date(byDate[1]);
    if (!Number.isNaN(d.getTime())) latestDelivery = d.toISOString();
  }
  return { earliestPickup, latestDelivery };
}

function checkDates(earliest?: string, latest?: string) {
  const eIso = toIso(earliest);
  const lIso = toIso(latest);
  const issues: string[] = [];
  if (eIso && lIso) {
    if (new Date(eIso).getTime() > new Date(lIso).getTime()) {
      issues.push("earliestPickup_after_latestDelivery");
    }
  }
  return { earliestPickup: eIso, latestDelivery: lIso, issues };
}

function parseNumber(val?: string): number | undefined {
  if (!val) return;
  const n = Number(val.replace(/[^\d.]/g, ""));
  return Number.isFinite(n) ? n : undefined;
}

function detectModes(text: string): Mode[] | undefined {
  const t = text.toLowerCase();
  const set = new Set<Mode>();
  if (/\bsea|ocean|vessel|ship\b/.test(t)) set.add("SEA");
  if (/\bair|plane|aircraft|flight\b/.test(t)) set.add("AIR");
  if (/\broad|truck|lorry\b/.test(t)) set.add("ROAD");
  if (set.size === 0) return undefined;
  return Array.from(set.values());
}

function detectPriority(text: string): "cost" | "time" | "balanced" | undefined {
  const t = text.toLowerCase();
  if (/\bcheapest|low(?:er)? cost|budget\b/.test(t)) return "cost";
  if (/\bfaster|asap|urgent|time\b/.test(t)) return "time";
  return undefined;
}

function detectHazard(text: string): boolean | undefined {
  const t = text.toLowerCase();
  if (/\bnot\s+hazard(?:ous)?\b/.test(t)) return false;
  if (/\bhazard(?:ous)?|dangerous\b/.test(t)) return true;
  return undefined;
}

function detectContainer(text: string): string | undefined {
  const m40 = text.match(/\b(40[\'’"]?\s*(?:gp|hc|hq|rf|open\s*top)?|forty[\s-]*foot)\b/i);
  const m20 = text.match(/\b(20[\'’"]?\s*(?:gp|rf|open\s*top)?|twenty[\s-]*foot)\b/i);
  if (m40) return "40GP";
  if (m20) return "20GP";
  return undefined;
}

function detectCommodity(text: string): string | undefined {
  const m = text.match(/\b(commodity|goods|cargo|load)\s*:\s*([a-z0-9 ,\-]+)/i);
  if (m) return m[2].trim();
  if (/\bmachinery|electronics|pharma|food|textiles|chemicals\b/i.test(text)) {
    const word = text.match(/\b(machinery|electronics|pharma|food|textiles|chemicals)\b/i)?.[1];
    return word ? word.charAt(0).toUpperCase() + word.slice(1) : undefined;
  }
  return undefined;
}

function detectValueUsd(text: string): number | undefined {
  const m = text.match(/\b(value|worth|insured(?:\s*value)?)\s*[:=]?\s*\$?\s*([0-9][0-9,\.]*)\b/i);
  return parseNumber(m?.[2]);
}

function detectWeight(text: string): number | undefined {
  const m = text.match(/\b(?:weight|gross)\s*[:=]?\s*([0-9][0-9,\.]*)\s*(?:kg|kilograms?)\b/i);
  return parseNumber(m?.[1]);
}

function detectVolume(text: string): number | undefined {
  const m = text.match(/\b(?:volume|cbm|m3)\s*[:=]?\s*([0-9][0-9,\.]*)\b/i);
  return parseNumber(m?.[1]);
}

function pickOriginDest(text: string): { origin?: string; destination?: string } {
  // Pattern: "... from X to Y ..."
  const m = text.match(/\bfrom\s+([^,.;]+?)\s+to\s+([^,.;]+?)(?:[,.;\n]|$)/i);
  if (m) {
    return { origin: m[1].trim(), destination: m[2].trim() };
  }
  // Pattern: "origin: X ... destination: Y"
  const o = text.match(/\borigin\s*[:=]\s*([^,.;\n]+)/i);
  const d = text.match(/\bdestination\s*[:=]\s*([^,.;\n]+)/i);
  return { origin: o?.[1]?.trim(), destination: d?.[1]?.trim() };
}

async function geocodeViaPlaces(q: string, req: NextRequest): Promise<Place | undefined> {
  if (!q) return;
  try {
    const origin = req.nextUrl.origin;
    const url = new URL("/api/places", origin);
    url.searchParams.set("q", q);
    url.searchParams.set("limit", "1");
    const res = await fetch(url.toString(), { cache: "no-store" });
    if (!res.ok) return;
    const js = (await res.json()) as { features?: Array<{ name: string; lat: number; lon: number }> };
    const top = js.features?.[0];
    if (!top) return;
    return {
      name: top.name,
      code: null,
      latitude: top.lat,
      longitude: top.lon,
    };
  } catch {
    return;
  }
}

async function llmExtractJSON(text: string): Promise<LlmJson> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey || !text || text.length < 10) return {} as LlmJson;
  const payload = {
    model: "gpt-4o-mini",
    messages: [
      {
        role: "system",
        content:
          "You are a logistics planner. Extract a shipping request into a concise JSON object. Only respond with a strict JSON object conforming to the schema.",
      },
      {
        role: "user",
        content:
          `Extract fields from the following request and propose up to 3 clarifying questions if needed.\n\nRequest:\n"""${text}"""\n\nJSON schema (omit unknown fields):\n{\n  "origin": {"name": string},\n  "destination": {"name": string},\n  "incoterms": string,\n  "commodity": string,\n  "containerType": string,\n  "weightKg": number,\n  "volumeM3": number,\n  "hazardous": boolean,\n  "valueUsd": number,\n  "earliestPickup": string,\n  "latestDelivery": string,\n  "modesPreferred": ["SEA"|"AIR"|"ROAD"...],\n  "priority": "cost"|"time"|"balanced",\n  "questions": [string, string, string]\n}`,
      },
    ],
    temperature: 0.2,
    response_format: { type: "json_object" as const },
  };
  try {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return {} as LlmJson;
    type OpenAIChatResponse = {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const dataUnknown = (await res.json()) as unknown;
    const content =
      (dataUnknown &&
        typeof dataUnknown === "object" &&
        (dataUnknown as OpenAIChatResponse).choices?.[0]?.message?.content) ||
      undefined;
    if (!content) return {} as LlmJson;
    const parsedUnknown = JSON.parse(content) as unknown;
    if (!parsedUnknown || typeof parsedUnknown !== "object") return {} as LlmJson;
    return parsedUnknown as LlmJson;
  } catch {
    return {} as LlmJson;
  }
}

function uniqueNonEmpty(arr: (string | undefined)[], cap: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const s of arr) {
    const t = (s ?? "").trim();
    if (!t) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= cap) break;
  }
  return out;
}

export async function POST(req: NextRequest) {
  try {
    const json = await req.json();
    const parsed = bodySchema.parse(json);
    const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
    const stitched = [...messages.map((m) => m.content), parsed.text ?? ""]
      .filter((s) => typeof s === "string" && s.trim().length > 0)
      .join("\n\n")
      .trim();
    const text = stitched;

    // Heuristic extraction baseline
    const { origin: oName0, destination: dName0 } = pickOriginDest(text);
    const relDates = parseRelativeOrIso(text);
    const modes0 = detectModes(text);
    const priority0 = detectPriority(text) ?? parsed.defaults?.priority;
    const hazardous0 = detectHazard(text);
    const containerType0 = detectContainer(text);
    const commodity0 = detectCommodity(text);
    const valueUsd0 = detectValueUsd(text);
    const weightKg0 = detectWeight(text);
    const volumeM30 = detectVolume(text);

    // LLM optional extraction
    const llm: LlmJson = await llmExtractJSON(text).catch(() => ({} as LlmJson));

    // Merge names with preference: LLM then heuristic
    const originName = hasName(llm.origin) ? (llm.origin.name ?? "") : (oName0 || "");
    const destinationName = hasName(llm.destination) ? (llm.destination.name ?? "") : (dName0 || "");

    // Geocode via internal tool
    const [oGeo, dGeo] = await Promise.all([
      originName ? geocodeViaPlaces(originName, req) : Promise.resolve(undefined),
      destinationName ? geocodeViaPlaces(destinationName, req) : Promise.resolve(undefined),
    ]);

    // Dates merge + normalize
    const earliestPickup = toIso(llm.earliestPickup) ?? relDates.earliestPickup;
    const latestDelivery = toIso(llm.latestDelivery) ?? relDates.latestDelivery;
    const dateCheck = checkDates(earliestPickup, latestDelivery);

    // Priority/modes merge
    const modes = Array.isArray(llm.modesPreferred) && llm.modesPreferred.length
      ? (llm.modesPreferred as Mode[])
      : modes0;
    const priority = (llm.priority as "cost" | "time" | "balanced" | undefined) ?? priority0 ?? "balanced";

    // Incoterms (defaults -> LLM -> heuristic placeholder)
    const incotermsInput = (parsed.defaults?.incoterms ?? llm.incoterms) as string | undefined;
    const incotermsCanon = canonicalIncoterm(incotermsInput);

    // Constraints: avoid regions
    const avoidRegions: string[] = [];
    const avoidMatch = text.match(/\bavoid\s+([^.;\n]+)\b/i);
    if (avoidMatch && typeof avoidMatch[1] === "string") {
      avoidRegions.push(avoidMatch[1].trim());
    }

    const spec: PlannerSpec = {
      origin: oGeo,
      destination: dGeo,
      incoterms: incotermsCanon ?? incotermsInput,
      commodity: llm.commodity ?? commodity0,
      containerType: llm.containerType ?? containerType0,
      weightKg: llm.weightKg ?? weightKg0,
      volumeM3: llm.volumeM3 ?? volumeM30,
      hazardous: llm.hazardous ?? hazardous0,
      valueUsd: llm.valueUsd ?? valueUsd0,
      earliestPickup: dateCheck.earliestPickup,
      latestDelivery: dateCheck.latestDelivery,
      modesPreferred: modes,
      priority,
      constraints: avoidRegions.length ? { avoidRegions } : undefined,
    };

    // Compute missing fields list
    const missingFields: string[] = [];
    if (!spec.origin) missingFields.push("origin");
    if (!spec.destination) missingFields.push("destination");
    if (!spec.incoterms) missingFields.push("incoterms");
    if (!spec.containerType) missingFields.push("containerType");
    if (!spec.weightKg) missingFields.push("weightKg");
    if (!spec.valueUsd) missingFields.push("valueUsd");
    if (!spec.modesPreferred || spec.modesPreferred.length === 0) missingFields.push("modesPreferred");
    if (!spec.latestDelivery) missingFields.push("latestDelivery");

    // Build <= 3 clarifying questions (LLM suggestions + deterministic fallbacks)
    const qLLM: string[] = Array.isArray(llm.questions) ? (llm.questions as string[]) : [];
    const questions = uniqueNonEmpty(
      [
        ...qLLM,
        missingFields.includes("incoterms") ? "Which Incoterms apply (e.g., FOB, EXW, CIF)?" : undefined,
        missingFields.includes("containerType") ? "What container type (e.g., 20GP, 40GP, 40HC, reefer)?" : undefined,
        missingFields.includes("weightKg") ? "What is the total weight (kg)?" : undefined,
        missingFields.includes("latestDelivery") ? "Do you have a latest delivery date or days-from-now requirement?" : undefined,
        avoidRegions.length === 0 ? "Do you want to avoid any specific regions or ports?" : undefined,
        spec.hazardous === undefined ? "Is the cargo hazardous?" : undefined,
      ],
      3
    );

    // Validation notes
    const incotermValidation = validateIncoterms(spec.incoterms);
    const notes: string[] = [];
    if (!incotermValidation.ok && spec.incoterms) {
      notes.push(`Unrecognized Incoterms "${spec.incoterms}". Known: ${INCOTERMS.join(", ")}`);
    }
    if (dateCheck.issues.includes("earliestPickup_after_latestDelivery")) {
      notes.push("Earliest pickup is after latest delivery; please correct.");
    }

    return NextResponse.json(
      {
        spec,
        missingFields,
        questions,
        notes,
        message: "Planner extraction completed (hybrid LLM + tools + heuristics).",
      },
      { status: 200 }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Invalid request";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
