import type { Metadata } from "next";
import Link from "next/link";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import SidebarNav from "./SidebarNav";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "LogiPilot",
  description: "Multimodal logistics planner and live operations dashboard",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className={`${geistSans.variable} ${geistMono.variable} antialiased`}>
        <div className="app-shell">
          <aside className="sidebar">
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 999,
                    background:
                      "conic-gradient(from 130deg, var(--accent-1), var(--accent-2), var(--accent-3), var(--accent-1))",
                    boxShadow: "0 0 20px rgba(56, 189, 248, 0.8)",
                  }}
                />
                <div>
                  <div style={{ fontSize: "0.9rem", fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase" }}>
                    LogiPilot
                  </div>
                  <div style={{ fontSize: "0.72rem", color: "#9ca3af" }}>
                    Planner · Operations
                  </div>
                </div>
              </div>
            </div>

            <SidebarNav />

            <div>
              <div className="nav-label">Utilities</div>
              <ul className="nav-list">
                <li className="nav-item">
                  <span>✉</span>
                  <span>Exports</span>
                </li>
                <li className="nav-item">
                  <span>⚙</span>
                  <span>Settings</span>
                </li>
              </ul>
            </div>
          </aside>

          <main className="main">
            <header className="topbar">
              <div style={{ flex: 1 }}>
                <div className="topbar-title">
                  Shipment creation & planning
                </div>
                <div className="topbar-subtitle">
                  Create shipments via form or LLM planner · generate and enrich routes
                </div>
              </div>

              <form action="#" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <label htmlFor="currency" className="pill-soft">Currency</label>
                <select
                  id="currency"
                  name="currency"
                  defaultValue="USD"
                  className="pill-soft"
                  style={{ background: "rgba(15,23,42,1)", color: "#e5e7eb", border: "1px dashed rgba(148,163,184,0.7)" }}
                >
                  <option value="USD">USD</option>
                  <option value="EUR">EUR</option>
                  <option value="CHF">CHF</option>
                  <option value="AED">AED</option>
                </select>
              </form>
            </header>

            <section className="content-grid">{children}</section>
          </main>
        </div>
      </body>
    </html>
  );
}
