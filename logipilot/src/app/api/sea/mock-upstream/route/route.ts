import type { NextRequest } from "next/server";
import { GET as parentGET } from "../route";

/**
 * Nested handler to support /api/sea/mock-upstream/route
 * The parent handler at /api/sea/mock-upstream is implemented in ../route.ts
 * This file simply re-exports GET so VISIR_UPSTREAM_PATH=/route works.
 */
export async function GET(req: NextRequest) {
  return parentGET(req as unknown as Request);
}
