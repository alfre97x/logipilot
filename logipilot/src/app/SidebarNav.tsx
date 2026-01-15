"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export default function SidebarNav() {
  const pathname = usePathname() || "/";

  const items: Array<{ href: string; label: string; icon: string }> = [
    { href: "/shipments", label: "Shipments", icon: "⌂" },
    { href: "/planner", label: "AI planner", icon: "✦" },
    { href: "/operations", label: "Operations", icon: "◎" },
  ];

  const isActive = (href: string) => {
    // Consider a nav item active when the current path starts with it
    // (so /shipments/[id] also marks Shipments)
    return pathname === href || pathname.startsWith(href + "/");
  };

  return (
    <div>
      <div className="nav-label">Main</div>
      <ul className="nav-list">
        {items.map((it) => {
          const active = isActive(it.href);
          return (
            <li key={it.href}>
              <Link
                href={it.href}
                className={`nav-item ${active ? "active" : ""}`}
                style={{ textDecoration: "none", color: "inherit" }}
              >
                <span>{it.icon}</span>
                <span>{it.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
