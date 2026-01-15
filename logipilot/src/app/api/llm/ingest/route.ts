import { NextRequest, NextResponse } from "next/server";

// Dynamic import helpers to avoid ESM/CJS pitfalls
async function parsePdf(buf: Buffer): Promise<string> {
  try {
    type PdfParseFn = (data: Buffer) => Promise<{ text?: string }>;
    const modUnknown = (await import("pdf-parse")) as unknown;
    const pdfParse: PdfParseFn =
      typeof modUnknown === "function"
        ? (modUnknown as PdfParseFn)
        : ((modUnknown as { default?: PdfParseFn }).default as PdfParseFn);
    if (!pdfParse) return "";
    const res = await pdfParse(buf);
    return typeof res?.text === "string" ? res.text : "";
  } catch {
    return "";
  }
}

async function parseDocx(buf: Buffer): Promise<string> {
  try {
    type MammothModule = { extractRawText: (opts: { buffer: Buffer }) => Promise<{ value?: string }> };
    const modUnknown = (await import("mammoth")) as unknown as Partial<MammothModule>;
    const extract = modUnknown?.extractRawText;
    if (!extract) return "";
    const res = await extract({ buffer: buf });
    return typeof res?.value === "string" ? res.value : "";
  } catch {
    return "";
  }
}

function uint8ArrayToBuffer(u8: Uint8Array): Buffer {
  return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);
}

/**
 * POST /api/llm/ingest
 * Accepts multipart/form-data with one or more "files"
 * Returns: { texts: Array<{ name: string; type: string; size: number; text: string }>, mergedText: string }
 *
 * Supported:
 * - application/pdf        -> pdf-parse
 * - application/vnd.openxmlformats-officedocument.wordprocessingml.document -> mammoth
 * - text/plain, text/markdown -> plain text
 */
export async function POST(req: NextRequest) {
  try {
    // Parse form-data
    const form = await req.formData();
    const entries = form.getAll("files");

    if (!entries.length) {
      return NextResponse.json({ texts: [], mergedText: "" }, { status: 200 });
    }

    const out: Array<{ name: string; type: string; size: number; text: string }> = [];

    for (const entry of entries) {
      if (!(entry instanceof File)) continue;

      const file = entry as File;
      const arrayBuf = await file.arrayBuffer();
      const buf = uint8ArrayToBuffer(new Uint8Array(arrayBuf));
      const type = file.type || "";
      const name = file.name || "file";
      let text = "";

      if (type === "application/pdf" || name.toLowerCase().endsWith(".pdf")) {
        text = await parsePdf(buf);
      } else if (
        type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
        name.toLowerCase().endsWith(".docx")
      ) {
        text = await parseDocx(buf);
      } else if (type.startsWith("text/") || name.toLowerCase().endsWith(".txt") || name.toLowerCase().endsWith(".md")) {
        text = new TextDecoder("utf-8").decode(new Uint8Array(arrayBuf));
      } else {
        // Unsupported -> best-effort UTF-8
        text = new TextDecoder("utf-8").decode(new Uint8Array(arrayBuf));
      }

      out.push({
        name,
        type,
        size: file.size,
        text: text || "",
      });
    }

    const mergedText = out.map((t) => t.text).filter(Boolean).join("\n\n");
    return NextResponse.json({ texts: out, mergedText }, { status: 200 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to ingest files";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
