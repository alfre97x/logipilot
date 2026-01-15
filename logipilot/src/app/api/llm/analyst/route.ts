import { NextRequest, NextResponse } from "next/server";
import { calcRouteRisk } from "@/lib/routing";

type Mode = "SEA" | "AIR" | "ROAD";

type AnalystLeg = {
  mode: Mode | string;
  originName?: string | null;
  destinationName?: string | null;
  distanceKm?: number | null;
  durationHrs?: number | null;
};

type AnalystInput = {
  shipment?: {
    reference?: string;
    originName?: string;
    destinationName?: string;
    valueUsd?: number | null;
    incoterms?: string | null;
  };
  totals?: { distanceKm?: number | null; timeHrs?: number | null; costUsd?: number | null };
  legs: AnalystLeg[];
};

type AnalystAlt = {
  label: string;
  rationale: string;
  action?: {
    type: string;
    originPort?: { name: string };
  };
};

type AnalystOutput = {
  riskScore: number;
  insuranceEstimateUsd?: number;
  narrativeSummary: string;
  alternatives: AnalystAlt[];
  newsHints?: string[];
};

function norm(s?: string | null): string {
  return (s || "").toLowerCase();
}

function nearbyOriginPorts(originName: string): string[] {
  const o = norm(originName);

  // Northern Italy / CH / AT / DE
  if (/(milan|milano|italy|italia|turin|torino|bologna|verona|bergamo|como|lugano|ticino|switzerland|swiss)/.test(o)) {
    return ["Genoa", "La Spezia", "Trieste", "Marseille"];
  }
  if (/(france|lyon|grenoble|nice|provence|marseille)/.test(o)) {
    return ["Marseille", "Fos-sur-Mer", "Nice"];
  }
  if (/(austria|vienna|wien|salzburg|innsbruck)/.test(o)) {
    return ["Trieste", "Koper", "Venice"];
  }
  if (/(germany|munich|münchen|stuttgart|bavaria)/.test(o)) {
    return ["Genoa", "Trieste", "Hamburg"];
  }

  // East China coastal origins (common pre-carriage to Shanghai)
  if (/(shanghai|jiangsu|hangzhou|zhejiang|suzhou|ningbo|wuxi|changzhou|nantong|china)/.test(o)) {
    return ["Ningbo", "Yangshan", "Qingdao"];
  }
  // South China / Greater Bay Area
  if (/(shenzhen|guangzhou|dongguan|foshan|gzh|pearl river|gbao)/.test(o)) {
    return ["Yantian", "Shekou", "Nansha"];
  }

  // US West Coast (example)
  if (/(los angeles|la|long beach|anaheim|irvine|california|ca)/.test(o)) {
    return ["Long Beach", "Los Angeles", "Oakland"];
  }
  // US East Coast (example)
  if (/(new york|nyc|newark|new jersey|nj|connecticut|ct)/.test(o)) {
    return ["New York", "Newark", "Baltimore"];
  }

  return [];
}

function safeNum(n: unknown): number | undefined {
  if (typeof n === "number" && Number.isFinite(n)) return n;
  return undefined;
}

function fallbackAnalysis(input: AnalystInput): AnalystOutput {
  const legs = (input.legs || []).map((l) => ({
    mode: (typeof l.mode === "string" ? (l.mode.toUpperCase() as Mode) : "SEA") as Mode,
    distanceKm: safeNum(l.distanceKm) ?? 0,
    durationHrs: safeNum(l.durationHrs) ?? 0,
    fuelKg: undefined,
    costUsd: undefined,
    origin: { lat: 0, lon: 0, name: l.originName ?? undefined },
    destination: { lat: 0, lon: 0, name: l.destinationName ?? undefined },
  }));

  // Heuristic risk: use calcRouteRisk with minimal info; if it fails, fallback to 35
  let risk = 35;
  try {
    // @ts-expect-error allow calcRouteRisk typed mismatch for fallback legs payload
    const out = calcRouteRisk(legs);
    if (out && typeof out.score === "number") risk = out.score;
  } catch {
    risk = 35;
  }


  const modes = Array.from(new Set((input.legs || []).map((l) => (l.mode || "").toString().toUpperCase()))).filter(Boolean);

  // Mode-aware, risk-weighted insurance estimate (compute after modes are known)
  const value = input?.shipment?.valueUsd ?? null;
  const modeSet = new Set(modes);
  const rateByMode: Record<string, number> = { SEA: 0.0045, AIR: 0.0025, ROAD: 0.0035 };
  const baseRate =
    modeSet.size > 0
      ? Array.from(modeSet).reduce((s, m) => s + (rateByMode[m] ?? 0.003), 0) / modeSet.size
      : 0.004;
  const riskFactor = 0.8 + (typeof risk === "number" ? risk : 35) / 100;
  const insuranceEstimateUsd =
    typeof value === "number" && Number.isFinite(value) ? Math.max(50, Math.round(value * baseRate * riskFactor)) : undefined;
  const narrative = [
    `Route analysis for ${input?.shipment?.reference ?? "current shipment"} from ${input?.shipment?.originName ?? "origin"} to ${input?.shipment?.destinationName ?? "destination"}.`,
    modes.length ? `Detected mode mix: ${modes.join("/")}.\n` : "",
    `Estimated risk score: ${risk}/100${insuranceEstimateUsd ? `; indicative cargo insurance: $${insuranceEstimateUsd.toLocaleString()}` : ""}.`,
  ]
    .filter(Boolean)
    .join(" ");

  const alternatives: AnalystAlt[] = [];
  // Heuristic: if SEA + ROAD present and origin appears to be in IT/FR/CH/AT/DE regions,
  // propose closer origin seaports to reduce long road pre-carriage.
  // Try shipment.originName first; if it's generic/missing, infer from legs:
  // - destination of first ROAD leg (common pre-carriage to a port)
  // - or origin of first SEA leg
  const originNameTxt = (input?.shipment?.originName || "").toString();
  const fromRoadDest = (input.legs || []).find(
    (l) => (l.mode || "").toString().toUpperCase() === "ROAD" && !!l.destinationName
  )?.destinationName;
  const fromSeaOrigin = (input.legs || []).find(
    (l) => (l.mode || "").toString().toUpperCase() === "SEA" && !!l.originName
  )?.originName;
  const originBasis = (originNameTxt || fromRoadDest || fromSeaOrigin || "").toString();

  const altPorts = nearbyOriginPorts(originBasis);
  if (altPorts.length && modes.includes("SEA") && modes.includes("ROAD")) {
    alternatives.unshift({
      label: `Origin port swap: ${altPorts.slice(0, 3).join(", ")}`,
      rationale:
        `Shorten the road pre-carriage from ${originBasis || "origin"} by using a nearer seaport (e.g., ` +
        `${altPorts.slice(0, 3).join(", ")}), reducing transit time and risk/cost vs. distant ports.`,
      action: {
        type: "origin_port_swap",
        originPort: { name: altPorts[0] },
      },
    });
  }
  if (modes.includes("SEA") && !modes.includes("AIR")) {
    alternatives.push({
      label: "SEA + AIR hybrid",
      rationale: "Consider air for the last mile to reduce transit time on critical legs while keeping base cost controlled.",
    });
  } else if (modes.includes("AIR") && !modes.includes("SEA")) {
    alternatives.push({
      label: "AIR + ROAD consolidation",
      rationale: "Consolidate via a regional hub and switch to road to reduce cost with minor time trade-off.",
    });
  } else if (modes.includes("SEA") && modes.includes("ROAD")) {
    alternatives.push({
      label: "Port swap to decongested hub",
      rationale: "Reroute to a nearby less congested port to reduce dwell time risk and potential surcharges.",
    });
  }

  const newsHints: string[] = [];
  const o = (input?.shipment?.originName || "").toString();
  const d = (input?.shipment?.destinationName || "").toString();
  if (o) newsHints.push(o);
  if (d) newsHints.push(d);
  for (const l of input.legs || []) {
    if (l.originName) newsHints.push(l.originName);
    if (l.destinationName) newsHints.push(l.destinationName);
    if (l.mode) newsHints.push(l.mode.toString());
  }
  // Add candidate alternative ports to hints to improve news relevance
  const altPortsHints = nearbyOriginPorts(o);
  for (const p of altPortsHints) newsHints.push(p);

  return {
    riskScore: risk,
    insuranceEstimateUsd,
    narrativeSummary: narrative,
    alternatives,
    newsHints: Array.from(new Set(newsHints)).slice(0, 10),
  };
}

export async function POST(req: NextRequest) {
  try {
    const payload = (await req.json()) as AnalystInput;
    if (!payload || !Array.isArray(payload.legs)) {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }

    const apiKey = process.env.OPENAI_API_KEY;
    const model = process.env.ANALYST_MODEL || "gpt-4o-mini";

    // Always compute a safe fallback (used if no API key, or to seed the LLM prompt)
    const base = fallbackAnalysis(payload);

    if (!apiKey) {
      return NextResponse.json({ analysis: base }, { status: 200 });
    }

    // Compose a concise prompt for the analyst model
    const summaryLines: string[] = [];
    summaryLines.push(
      `Shipment: ${payload?.shipment?.reference ?? "N/A"} | From: ${payload?.shipment?.originName ?? "?"} -> ${payload?.shipment?.destinationName ?? "?"}`
    );
    if (payload?.totals?.distanceKm || payload?.totals?.timeHrs || payload?.totals?.costUsd) {
      summaryLines.push(
        `Totals: ${payload?.totals?.distanceKm ? `${Math.round(payload.totals.distanceKm)} km` : ""} ${payload?.totals?.timeHrs ? `| ${Math.round(payload.totals.timeHrs)} h` : ""} ${payload?.totals?.costUsd ? `| $${Math.round(payload.totals.costUsd)}` : ""}`
      );
    }
    summaryLines.push(`Base risk score (heuristic): ${base.riskScore}/100`);
    if (base.insuranceEstimateUsd) summaryLines.push(`Insurance (est.): $${base.insuranceEstimateUsd.toLocaleString()}`);
    summaryLines.push("Legs:");
    for (const l of payload.legs) {
      summaryLines.push(
        `- ${l.originName ?? "?"} -> ${l.destinationName ?? "?"} | ${l.mode ?? "MODE"} ${l.distanceKm ? `${Math.round(l.distanceKm)} km` : ""} ${l.durationHrs ? `~${l.durationHrs.toFixed(1)} h` : ""}`
      );
    }

    const system = [
      "You are a logistics analyst. Provide:",
      "1) Refined risk score with reasons (0-100)",
      "2) Insurance estimate (USD) & assumptions",
      "3) 1-3 actionable alternatives (label + rationale)",
      "4) Short narrative summary",
      "Return strict JSON with keys: riskScore, insuranceEstimateUsd, alternatives[{label,rationale,action?}], narrativeSummary",
    ].join("\n");

    const user = [
      "Context:",
      summaryLines.join("\n"),
      "",
      "Output JSON only.",
    ].join("\n");

    const body = {
      model,
      temperature: 0.2,
      response_format: { type: "json_object" as const },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    };

    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      // Fallback response on LLM failure
      return NextResponse.json({ analysis: base, note: `LLM error ${res.status}` }, { status: 200 });
    }

    type OpenAIChatResponse = { choices?: Array<{ message?: { content?: string } }> };
    const dataUnknown = (await res.json()) as unknown;
    const content =
      (dataUnknown && typeof dataUnknown === "object" && (dataUnknown as OpenAIChatResponse).choices?.[0]?.message?.content) ||
      undefined;

    if (!content) {
      return NextResponse.json({ analysis: base, note: "Empty LLM response" }, { status: 200 });
    }

    const parsedUnknown = JSON.parse(content as string) as unknown;
    const parsed = parsedUnknown as Partial<AnalystOutput>;

    // Coerce actionable alternatives from LLM output; if none actionable, append fallback actionable ones.
    const llmAlts = Array.isArray(parsed.alternatives) ? parsed.alternatives : [];
    function coerceActionable(alts: any[]): AnalystAlt[] {
      const out: AnalystAlt[] = [];
      for (const a of alts) {
        if (a && typeof a === "object") {
          // Already actionable
          if ((a as any).action && typeof (a as any).action === "object" && (a as any).action.type) {
            out.push(a as AnalystAlt);
            continue;
          }
          const label = ((a as any).label || "").toString();
          // Try to convert "Origin port swap: A, B, C" into an actionable instruction
          if (label.toLowerCase().startsWith("origin port swap")) {
            const idx = label.indexOf(":");
            if (idx >= 0) {
              const rest = label.slice(idx + 1).trim();
              const first = rest.split(",")[0]?.trim();
              if (first) {
                out.push({
                  label: (a as any).label,
                  rationale: (a as any).rationale,
                  action: { type: "origin_port_swap", originPort: { name: first } },
                });
                continue;
              }
            }
          }
          // Keep as-is (non-actionable guidance)
          out.push(a as AnalystAlt);
        }
      }
      return out;
    }
    let mergedAlts = coerceActionable(llmAlts);
    // If still none actionable, include fallback (usually contains a concrete port swap)
    if (!mergedAlts.some((x) => (x as any).action && (x as any).action.type)) {
      mergedAlts = [...mergedAlts, ...base.alternatives];
    }

    const merged: AnalystOutput = {
      riskScore: typeof parsed.riskScore === "number" ? parsed.riskScore : base.riskScore,
      insuranceEstimateUsd:
        typeof parsed.insuranceEstimateUsd === "number" ? parsed.insuranceEstimateUsd : base.insuranceEstimateUsd,
      narrativeSummary: parsed.narrativeSummary || base.narrativeSummary,
      alternatives: mergedAlts,
      newsHints: base.newsHints,
    };

    return NextResponse.json({ analysis: merged }, { status: 200 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Analyst error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
