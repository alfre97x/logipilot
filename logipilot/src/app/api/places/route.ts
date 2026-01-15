import { NextRequest, NextResponse } from "next/server";

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const q = (searchParams.get("q") || "").trim();
    const limit = Number(searchParams.get("limit") || 5);

    if (!q || q.length < 2) {
      return NextResponse.json({ features: [] }, { status: 200 });
    }

    // Simple, keyless geocoding via Nominatim (OSM) for MVP/demo
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("q", q);
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("addressdetails", "1");
    url.searchParams.set("limit", String(Math.min(Math.max(limit, 1), 10)));
    url.searchParams.set("accept-language", "en");

    const res = await fetch(url.toString(), {
      headers: {
        "User-Agent": "LogiPilot/0.1 (demo)",
        "Accept": "application/json",
        "Accept-Language": "en"
      },
      // Avoid Next caching for live suggestions
      cache: "no-store",
    });

    if (!res.ok) {
      const text = await res.text();
      return NextResponse.json({ error: `Geocode failed: ${res.status} ${text}` }, { status: 502 });
    }

    const data: any[] = await res.json();

    const features = data.map((it) => {
      const lat = parseFloat(it.lat);
      const lon = parseFloat(it.lon);
      const display = it.display_name as string;
      const type = it.type as string | undefined;
      const cls = it.class as string | undefined;

      return {
        id: String(it.place_id),
        name: display,
        type: type || cls || "GENERIC",
        lat,
        lon,
        // Minimal GeoJSON Point for quick placement
        geometry: {
          type: "Point",
          coordinates: [lon, lat],
        },
      };
    });

    return NextResponse.json({ features }, { status: 200 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Geocode error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
