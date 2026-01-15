import { NextRequest, NextResponse } from "next/server";
import axios from "axios";
import * as cheerio from "cheerio";
import type { Element as DomElement } from "domhandler";

export type NewsItem = {
  id: string;
  source: string;
  title: string;
  url: string;
  publishedAt: string;
};

export type ScoredNewsItem = NewsItem & {
  score: number; // number of matched tokens
  matchedTokens: string[];
};

type RouteNewsRequest = {
  ports?: string[];
  keywords?: string[];
  timeWindowDays?: number;
};

const normalize = (s: string) => s.toLowerCase();

async function fetchNewsApi(tokens: string[], timeWindowDays: number): Promise<NewsItem[]> {
  const key = process.env.NEWSAPI_KEY;
  if (!key || tokens.length === 0) return [];

  // Build OR query, capped to ~10-12 terms to avoid 414/poor precision
  const terms = tokens.slice(0, 12).map((t) => `"${t}"`).join(" OR ");
  const from = new Date(Date.now() - timeWindowDays * 24 * 3600 * 1000).toISOString();
  const url = `https://newsapi.org/v2/everything?q=${encodeURIComponent(terms)}&from=${encodeURIComponent(from)}&language=en&sortBy=publishedAt&pageSize=50&apiKey=${key}`;
  try {
      const { data } = await axios.get(url, {
        timeout: 8000,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
        },
      });
    const items: NewsItem[] =
      data?.articles?.map((a: { url: string; title: string; source?: { name?: string }; publishedAt?: string }) => ({
        id: a.url,
        source: a.source?.name ?? "NewsAPI",
        title: a.title,
        url: a.url,
        publishedAt: a.publishedAt ?? new Date().toISOString(),
      })) ?? [];
    return items;
  } catch {
    return [];
  }
}

async function fetchHapagLloydFiltered(_tokens: string[], _timeWindowDays: number): Promise<NewsItem[]> {
  const list = (process.env.HAPAGLLOYD_ADVISORIES_URLS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const urls = list.length ? list : [
    "https://www.hapag-lloyd.com/en/services-information/news.html",
    "https://www.hapag-lloyd.com/en/services-information/news/news-overview.html",
  ];

  const results: NewsItem[] = [];
  for (const url of urls) {
    try {
      const { data } = await axios.get(url, {
        timeout: 8000,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
        },
      });
      const $ = cheerio.load(data);
      // try common teaser structures first
      $("a").each((_i: number, el: DomElement) => {
        const href = $(el).attr("href")?.trim();
        const title = $(el).text().replace(/\s+/g, " ").trim();
        if (!href || !title || title.length < 6) return;
        if (/^javascript:|^#/.test(href)) return;
        // keep likely news/advisory links only
        if (!/hapag-lloyd\.com|^\//.test(href)) return;
        if (!/news|service|advis|update|schedule|notice/i.test(title) && !/news|service|advis|update/i.test(href)) return;
        const abs = href.startsWith("http") ? href : new URL(href, url).toString();
        results.push({
          id: abs,
          source: "HAPAG-LLOYD",
          title,
          url: abs,
          publishedAt: new Date().toISOString(),
        });
      });
    } catch {
      // ignore on error
    }
  }
  // de-duplicate by url (no filtering here; we score later)
  const seen = new Set<string>();
  return results.filter((n) => {
    if (seen.has(n.url)) return false;
    seen.add(n.url);
    return true;
  }).slice(0, 100);
}

async function fetchHapagLloydSearch(tokens: string[], _timeWindowDays: number): Promise<NewsItem[]> {
  const toks = Array.from(new Set(tokens.map((t) => normalize(t)).filter((t) => t && t.length >= 3)));
  if (toks.length === 0) return [];
  // Build up to 3 compact queries to HL site search
  const queries: string[] = [];
  for (let i = 0; i < Math.min(3, toks.length); i += 3) {
    queries.push(toks.slice(i, i + 3).join("+"));
  }
  const results: NewsItem[] = [];
  for (const q of queries) {
    const url = `https://www.hapag-lloyd.com/en/search-results.html?query=${encodeURIComponent(q)}`;
    try {
      const { data } = await axios.get(url, { timeout: 8000 });
      const $ = cheerio.load(data);
      $("a").each((_i: number, el: DomElement) => {
        const href = $(el).attr("href")?.trim();
        const title = $(el).text().replace(/\s+/g, " ").trim();
        if (!href || !title || title.length < 6) return;
        if (/^javascript:|^#/.test(href)) return;
        if (!/hapag-lloyd\.com|^\//.test(href)) return;
        if (!/news|service|advis|update|notice/i.test(title) && !/news|service|advis|update/i.test(href)) return;
        const abs = href.startsWith("http") ? href : new URL(href, url).toString();
        results.push({
          id: abs,
          source: "HAPAG-LLOYD",
          title,
          url: abs,
          publishedAt: new Date().toISOString(),
        });
      });
    } catch {
      // ignore
    }
  }
  const seen = new Set<string>();
  return results.filter((n) => {
    if (seen.has(n.url)) return false;
    seen.add(n.url);
    return true;
  }).slice(0, 50);
}

function unwrapGoogleNewsLink(href: string): string {
  try {
    const u = new URL(href);
    const param = u.searchParams.get("url");
    return param || href;
  } catch {
    return href;
  }
}

async function fetchGoogleNewsCarrier(tokens: string[], domains: string[], timeWindowDays: number): Promise<NewsItem[]> {
  const toks = Array.from(new Set(tokens.map((t) => t.trim()).filter(Boolean)));
  if (toks.length === 0) return [];
  const queries: string[] = [];
  const chunkSize = 4;
  for (let i = 0; i < toks.length; i += chunkSize) {
    const chunk = toks.slice(i, i + chunkSize).join(" OR ");
    queries.push(chunk);
  }
  const results: NewsItem[] = [];
  for (const domain of domains) {
    for (const q of queries) {
      const qstr = `site:${domain} (${q})`;
      const url = `https://news.google.com/rss/search?q=${encodeURIComponent(qstr)}&hl=en-US&gl=US&ceid=US:en`;
      try {
        const { data } = await axios.get(url, { timeout: 8000 });
        const $ = cheerio.load(data, { xmlMode: true });
        $("item").each((_i, el) => {
          const title = $(el).find("title").first().text().trim();
          const link = unwrapGoogleNewsLink($(el).find("link").first().text().trim());
          const dateStr = $(el).find("pubDate").first().text().trim();
          if (!title || !link) return;
          // Optional window filter
          let ok = true;
          if (dateStr) {
            const dt = new Date(dateStr);
            if (!isNaN(+dt)) {
              const min = Date.now() - timeWindowDays * 24 * 3600 * 1000;
              ok = +dt >= min;
            }
          }
          if (!ok) return;
          results.push({
            id: link,
            source: domain.toUpperCase(),
            title,
            url: link,
            publishedAt: dateStr || new Date().toISOString(),
          });
        });
      } catch {
        // ignore
      }
    }
  }
  // dedupe
  const seen = new Set<string>();
  return results.filter((n) => {
    if (seen.has(n.url)) return false;
    seen.add(n.url);
    return true;
  }).slice(0, 100);
}

async function fetchGoogleNewsCarrierGeneric(domains: string[], timeWindowDays: number): Promise<NewsItem[]> {
  const queries = [
    "advisory OR advisories",
    "service update OR schedule update",
    "port update OR disruption OR congestion",
  ];
  const results: NewsItem[] = [];
  for (const domain of domains) {
    for (const q of queries) {
      const qstr = `site:${domain} (${q})`;
      const url = `https://news.google.com/rss/search?q=${encodeURIComponent(qstr)}&hl=en-US&gl=US&ceid=US:en`;
      try {
        const { data } = await axios.get(url, { timeout: 8000 });
        const $ = cheerio.load(data, { xmlMode: true });
        $("item").each((_i, el) => {
          const title = $(el).find("title").first().text().trim();
          const link = unwrapGoogleNewsLink($(el).find("link").first().text().trim());
          const dateStr = $(el).find("pubDate").first().text().trim();
          if (!title || !link) return;
          let ok = true;
          if (dateStr) {
            const dt = new Date(dateStr);
            if (!isNaN(+dt)) {
              const min = Date.now() - timeWindowDays * 24 * 3600 * 1000;
              ok = +dt >= min;
            }
          }
          if (!ok) return;
          results.push({
            id: link,
            source: domain.toUpperCase(),
            title,
            url: link,
            publishedAt: dateStr || new Date().toISOString(),
          });
        });
      } catch {
        // ignore
      }
    }
  }
  const seen = new Set<string>();
  return results.filter((n) => {
    if (seen.has(n.url)) return false;
    seen.add(n.url);
    return true;
  }).slice(0, 100);
}

function expandTokens(tokens: string[]): string[] {
  const out = new Set<string>();
  for (const raw of tokens) {
    const base = normalize(raw);
    if (!base) continue;
    out.add(base);
    // split on common separators and add significant parts
    for (const part of base.split(/[\s,\/\-]+/g)) {
      if (part && part.length >= 4) out.add(part);
    }
    // simple synonyms for common phrases
    if (base.includes("new york") && base.includes("jersey")) {
      out.add("port of new york");
      out.add("port of new york and new jersey");
      out.add("ny/nj");
    }
  }
  return Array.from(out);
}

function scoreItems(items: NewsItem[], tokens: string[]): ScoredNewsItem[] {
  const uniq = new Set(expandTokens(tokens));
  return items.map((n) => {
    const title = normalize(n.title ?? "");
    const url = normalize(n.url ?? "");
    const matched: string[] = [];
    uniq.forEach((t) => {
      if (title.includes(t) || url.includes(t)) matched.push(t);
    });
    return { ...n, score: matched.length, matchedTokens: matched.sort((a, b) => a.localeCompare(b)) };
  });
}

export async function POST(req: NextRequest) {
  try {
    // Be defensive when parsing body (some clients send text/plain)
    let body: RouteNewsRequest | null = null;
    try {
      const raw = await req.text();
      body = raw ? (JSON.parse(raw) as RouteNewsRequest) : null;
    } catch {
      try {
        body = (await req.json()) as RouteNewsRequest | null;
      } catch {
        body = null;
      }
    }

    const ports = (body?.ports ?? []).filter(Boolean);
    const keywords = (body?.keywords ?? []).filter(Boolean);
    const timeWindowDays = Math.max(1, Math.min(90, body?.timeWindowDays ?? 14));

    const tokens = Array.from(new Set([...ports, ...keywords])).slice(0, 20);

    // If no tokens, return empty list (caller can show empty state)
    if (tokens.length === 0) {
      return NextResponse.json({ items: [] });
    }

    const carrierDomains = [
      "hapag-lloyd.com",
      "maersk.com",
      "cma-cgm.com",
      "msc.com",
      "one-line.com",
    ];

    const [newsRes, hlRes, hlSearchRes, gNewsCarrierRes] = await Promise.allSettled([
      fetchNewsApi(tokens, timeWindowDays),
      fetchHapagLloydFiltered(tokens, timeWindowDays),
      fetchHapagLloydSearch(tokens, timeWindowDays),
      fetchGoogleNewsCarrier(tokens, carrierDomains, timeWindowDays),
    ]);

    const base: NewsItem[] = [
      ...(newsRes.status === "fulfilled" ? newsRes.value : []),
      ...(hlRes.status === "fulfilled" ? hlRes.value : []),
      ...(hlSearchRes.status === "fulfilled" ? hlSearchRes.value : []),
      ...(gNewsCarrierRes.status === "fulfilled" ? gNewsCarrierRes.value : []),
    ];

    // If both sources yielded nothing (no API key, provider down, blocked scraping),
    // try a generic carrier fetch to still show real carrier headlines, then fallback links.
    if (base.length === 0) {
      const generic = await fetchGoogleNewsCarrierGeneric(carrierDomains, timeWindowDays);
      if (generic.length > 0) {
        const items = generic.slice(0, 15);
        return NextResponse.json({ items });
      }
      const head = tokens.slice(0, 5).join(", ");
      const q = encodeURIComponent(tokens.slice(0, 6).join(" "));
      const now = new Date().toISOString();
      const items: NewsItem[] = [
        {
          id: `fallback-hl-${now}`,
          source: "HAPAG-LLOYD",
          title: `Hapag-Lloyd advisories and updates for: ${head}`,
          url: "https://www.hapag-lloyd.com/en/services-information/news.html",
          publishedAt: now,
        },
        {
          id: `fallback-google-${now}`,
          source: "Google News",
          title: `Search news for: ${head}`,
          url: `https://news.google.com/search?q=${q}`,
          publishedAt: now,
        },
      ];
      return NextResponse.json({ items });
    }

    const scoredAll = scoreItems(base, tokens)
      .sort((a, b) => (b.score - a.score) || (+new Date(b.publishedAt) - +new Date(a.publishedAt)));

    const matched = scoredAll.filter((x) => x.score > 0).slice(0, 20);
    const items = matched.length > 0 ? matched : scoredAll.slice(0, 15);

    return NextResponse.json({ items });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Error getting route news";
    return NextResponse.json({ error: message, items: [] }, { status: 500 });
  }
}
