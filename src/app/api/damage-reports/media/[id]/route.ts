import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { prisma } from "@/lib/prisma";
import { getRentHomeCleaningContext } from "@/lib/renthome-cleaning-access";
import { damageReports } from "@/lib/damage-access";
import { evidenceFile, validEvidenceId } from "@/lib/damage-evidence";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getRentHomeCleaningContext();
  const { id } = await params;
  if (!ctx || !validEvidenceId(id)) return new Response(null, { status: 404 });
  const evidence = await prisma.damageEvidence.findFirst({
    where: { id, status: "ready", removedAt: null, expiresAt: { gt: new Date() }, report: damageReports(ctx) },
    select: { kind: true },
  });
  if (!evidence) return new Response(null, { status: 404 });
  const file = evidenceFile(id, evidence.kind);
  const metadata = await stat(file).catch(() => null);
  if (!metadata) return new Response(null, { status: 404 });
  const size = metadata.size;
  const headers = new Headers({
    "Content-Type": evidence.kind === "photo" ? "image/webp" : "video/mp4",
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  let start = 0;
  let end = size - 1;
  const range = request.headers.get("range");
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    end = match[1] && match[2] ? Math.min(end, Number(match[2])) : end;
    if (!Number.isSafeInteger(start) || start > end || start >= size) {
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
    headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  }
  headers.set("Content-Length", String(end - start + 1));
  return new Response(Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream<Uint8Array>, { headers, status: range ? 206 : 200 });
}
