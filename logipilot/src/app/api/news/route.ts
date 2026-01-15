import { NextResponse } from "next/server";
import axios from "axios";
import * as cheerio from "cheerio";
import type { Element as DomElement } from "domhandler";

type NewsItem = {
  id: string;
  source: string;
  title: string;
  url: string;
  publishedAt: string;
};

async function fetchNewsApi(): Promise<NewsItem[]> {
  const key = process.env.NEWSAPI_KEY;
  if (!key) return [];
  // Basic query focusing on logistics/ports disruptions worldwide
  const url = `https://newsapi.org/v2/everything?q=logistics%20OR%20shipping%20OR%20port%20delay%20OR%20strike%20OR%20canal&language=en&sortBy=publishedAt&pageSize=10&apiKey=${key}`;
  try {
    const { data } = await axios.get(url, { timeout: 8000 });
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

async function fetchHapagLloyd(): Promise<NewsItem[]> {
  const list = (process.env.HAPAGLLOYD_ADVISORIES_URLS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const urls = list.length
    ? list
    : ["https://www.hapag-lloyd.com/en/services-information/news.html"];

  const results: NewsItem[] = [];
  for (const url of urls) {
    try {
      const { data } = await axios.get(url, { timeout: 8000 });
      const $ = cheerio.load(data);
      // Try to read common list structures on HL news pages; fallback to anchors
      $("a").each((_i: number, el: DomElement) => {
        const href = $(el).attr("href");
        const title = $(el).text().trim();
        if (!href || !title) return;
        // Heuristic: keep items that look like advisory/news links
        if (title.length < 6) return;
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
      // ignore this source on error
    }
  }
  // de-duplicate by url
  const seen = new Set<string>();
  return results.filter((n) => {
    if (seen.has(n.url)) return false;
    seen.add(n.url);
    return true;
  }).slice(0, 20);
}

export async function GET() {
  // Fetch both sources in parallel; tolerate failures
  const [news, hapag] = await Promise.allSettled([fetchNewsApi(), fetchHapagLloyd()]);
  const a = news.status === "fulfilled" ? news.value : [];
  const b = hapag.status === "fulfilled" ? hapag.value : [];
  const items = [...a, ...b]
    .sort((x, y) => +new Date(y.publishedAt) - +new Date(x.publishedAt))
    .slice(0, 25);

  // Fallback seed if nothing is available
  const fallback: NewsItem[] = [
    {
      id: "fallback-1",
      source: "LogiPilot",
      title: "No news API keys configured — showing placeholder advisory",
      url: "https://www.hapag-lloyd.com/en/services-information/news.html",
      publishedAt: new Date().toISOString(),
    },
  ];

  return NextResponse.json({ items: items.length ? items : fallback });
}
