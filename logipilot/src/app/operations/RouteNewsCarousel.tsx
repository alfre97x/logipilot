"use client";

import React, { useMemo, useRef } from "react";

export type ScoredNewsItem = {
  id: string;
  source: string;
  title: string;
  url: string;
  publishedAt: string;
  score?: number;
  matchedTokens?: string[];
};

export default function RouteNewsCarousel({ items, loading }: { items: ScoredNewsItem[]; loading?: boolean }) {
  const scroller = useRef<HTMLDivElement | null>(null);

  const sorted = useMemo(() => {
    return [...(items ?? [])].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  }, [items]);

  const clickPrev = () => {
    if (scroller.current) scroller.current.scrollBy({ left: -380, behavior: "smooth" });
  };
  const clickNext = () => {
    if (scroller.current) scroller.current.scrollBy({ left: 380, behavior: "smooth" });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div className="section-label">Route advisories</div>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <button className="btn" onClick={clickPrev} aria-label="Previous">◀</button>
        <div
          ref={scroller}
          style={{
            overflowX: "auto",
            display: "flex",
            gap: 10,
            scrollBehavior: "smooth",
            padding: "6px 2px",
          }}
        >
          {loading ? (
            <div style={{ color: "#9ca3af", padding: 10 }}>Loading…</div>
          ) : sorted.length === 0 ? (
            <div style={{ color: "#9ca3af", padding: 10 }}>No route-specific advisories</div>
          ) : (
            sorted.map((n) => (
              <a
                key={n.id}
                href={n.url}
                target="_blank"
                rel="noreferrer"
                className="card"
                style={{
                  minWidth: 360,
                  maxWidth: 360,
                  background: "#0b1221",
                  border: "1px solid rgba(255,255,255,0.08)",
                  padding: 10,
                  borderRadius: 10,
                  textDecoration: "none",
                  color: "#e5e7eb",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                  <div className="pill-soft">{n.source}</div>
                  <div style={{ color: "#9ca3af", fontSize: "0.8rem" }}>{new Date(n.publishedAt).toLocaleString()}</div>
                </div>
                <div style={{ fontWeight: 600, lineHeight: 1.2, marginBottom: 6 }}>{n.title}</div>
                {(n.matchedTokens?.length ?? 0) > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {n.matchedTokens!.slice(0, 5).map((t) => (
                      <span key={t} className="pill-soft" style={{ fontSize: "0.75rem" }}>
                        {t}
                      </span>
                    ))}
                  </div>
                )}
              </a>
            ))
          )}
        </div>
        <button className="btn" onClick={clickNext} aria-label="Next">▶</button>
      </div>
    </div>
  );
}
