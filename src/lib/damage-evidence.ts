import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { prisma } from "@/lib/prisma";
import { damageExpiry, maxDamageUploadBytes } from "@/lib/damage-report";

const execute = promisify(execFile);
const directory = path.join(process.cwd(), "data", "damage-evidence");
export const validEvidenceId = (id: string) => /^[a-f0-9-]{36}$/.test(id);
export function evidenceFile(id: string, kind: string) {
  return path.join(directory, `${id}.${kind === "photo" ? "webp" : "mp4"}`);
}
const incomingFile = (id: string) => path.join(directory, `${id}.upload`);
const outputFile = (id: string) => path.join(directory, `${id}.working.mp4`);

async function removeFile(file: string) {
  try { await unlink(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

export async function removeEvidenceFiles(id: string) {
  await Promise.all([incomingFile(id), outputFile(id), evidenceFile(id, "photo"), evidenceFile(id, "video")].map(removeFile));
}

export class InvalidEvidence extends Error {}

export async function prepareDamageEvidence(files: File[]) {
  if (files.some((file) => file.size <= 0) || files.reduce((sum, file) => sum + file.size, 0) > maxDamageUploadBytes) {
    throw new InvalidEvidence("Las evidencias deben ocupar hasta 18 MB en total.");
  }
  const photos = files.filter((file) => file.type.startsWith("image/"));
  const videos = files.filter((file) => file.type.startsWith("video/"));
  if (photos.length > 5 || videos.length > 1 || photos.length + videos.length !== files.length) {
    throw new InvalidEvidence("Adjunta hasta 5 fotos y 1 video.");
  }
  if (!files.length) return [];
  await mkdir(directory, { recursive: true });
  const created: Array<{ id: string; kind: string; status: string; expiresAt: Date }> = [];
  try {
    for (const file of files) {
      const photo = file.type.startsWith("image/");
      const id = randomUUID();
      created.push({ id, kind: photo ? "photo" : "video", status: photo ? "ready" : "queued", expiresAt: damageExpiry(new Date()) });
      const bytes = Buffer.from(await file.arrayBuffer());
      if (photo) {
        try {
          const image = sharp(bytes, { limitInputPixels: 35_000_000 });
          if (!["jpeg", "png", "webp", "avif", "heif"].includes((await image.metadata()).format ?? "")) throw new Error();
          await image.rotate().resize({ width: 1800, height: 1800, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toFile(evidenceFile(id, "photo"));
        } catch { throw new InvalidEvidence("No se pudo leer una de las fotos. Usa JPG, PNG o WebP."); }
      } else {
        await writeFile(incomingFile(id), bytes);
        try {
          const { stdout } = await execute(process.env.DAMAGE_FFPROBE || "ffprobe", [
            "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_type,width,height:format=duration",
            "-of", "json", incomingFile(id),
          ], { timeout: 12_000, windowsHide: true });
          const info = JSON.parse(stdout);
          const duration = Number(info.format?.duration);
          const video = info.streams?.[0];
          if (!video || !Number.isFinite(duration) || duration <= 0 || duration > 30.5) {
            throw new InvalidEvidence("El video debe durar hasta 30 segundos.");
          }
          if (video.width > 4096 || video.height > 4096) {
            throw new InvalidEvidence("Usa un video grabado en 4K o una resolución menor.");
          }
        } catch (error) {
          if (error instanceof InvalidEvidence) throw error;
          if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new InvalidEvidence("El procesamiento de video no está disponible en este servidor.");
          throw new InvalidEvidence("No se pudo leer el video. Prueba con un archivo MP4 o MOV.");
        }
      }
    }
    return created;
  } catch (error) {
    await Promise.allSettled(created.map(({ id }) => removeEvidenceFiles(id)));
    throw error;
  }
}

let lastOrphanSweep = 0;

async function purgeOrphanedEvidence(now: Date) {
  const hour = 60 * 60_000;
  if (now.getTime() - lastOrphanSweep < hour) return;
  lastOrphanSweep = now.getTime();
  let files;
  try { files = await readdir(directory, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  const candidates = new Set<string>();
  for (const file of files) {
    const id = file.name.split(".")[0];
    if (!file.isFile() || !validEvidenceId(id) || !/\.(upload|webp|mp4)$/.test(file.name)) continue;
    const info = await stat(path.join(directory, file.name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (info && now.getTime() - info.mtimeMs > 24 * hour) candidates.add(id);
  }
  const ids = [...candidates];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    const retained = await prisma.damageEvidence.findMany({ where: { id: { in: batch } }, select: { id: true } });
    const retainedIds = new Set(retained.map(({ id }) => id));
    await Promise.all(batch.filter((id) => !retainedIds.has(id)).map(removeEvidenceFiles));
  }
}

const evidenceWorker = globalThis as typeof globalThis & { deptosboEvidenceMaintenance?: Promise<void> };

export function maintainDamageEvidence() {
  return evidenceWorker.deptosboEvidenceMaintenance ??= processDamageEvidence().finally(() => {
    delete evidenceWorker.deptosboEvidenceMaintenance;
  });
}

async function processDamageEvidence() {
  const now = new Date();
  const stale = new Date(now.getTime() - 4 * 60_000);
  await prisma.damageEvidence.updateMany({
    where: { status: "processing", processingAt: { lt: stale } },
    data: { status: "queued", processingAt: null },
  });
  const expired = await prisma.damageEvidence.findMany({
    where: { status: { not: "processing" }, OR: [{ expiresAt: { lte: now } }, { removedAt: { not: null } }, { report: { deletedAt: { not: null } } }] },
    take: 100,
  });
  for (const { id } of expired) {
    await removeEvidenceFiles(id);
    await prisma.damageEvidence.deleteMany({ where: { id } });
  }
  await purgeOrphanedEvidence(now);
  const video = await prisma.damageEvidence.findFirst({
    where: { kind: "video", status: "queued", expiresAt: { gt: now }, removedAt: null, report: { deletedAt: null } },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!video) return;
  const claimed = await prisma.$executeRaw`
    UPDATE "DamageEvidence" SET "status" = 'processing', "processingAt" = ${now.toISOString()}
    WHERE "id" = ${video.id} AND "status" = 'queued' AND "removedAt" IS NULL
      AND EXISTS (SELECT 1 FROM "DamageReport" WHERE "id" = "DamageEvidence"."reportId" AND "deletedAt" IS NULL)
      AND NOT EXISTS (SELECT 1 FROM "DamageEvidence" WHERE "status" = 'processing')
  `;
  if (claimed !== 1) return;
  try {
    await execute(process.env.DAMAGE_FFMPEG || "ffmpeg", [
      "-nostdin", "-v", "error", "-y", "-threads", "1", "-filter_threads", "1", "-i", incomingFile(video.id),
      "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1",
      "-vf", "scale=1280:1280:force_original_aspect_ratio=decrease:force_divisible_by=2",
      "-r", "30", "-c:v", "libx264", "-threads", "1", "-preset", "fast", "-crf", "25",
      "-maxrate", "1500k", "-bufsize", "3000k", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", outputFile(video.id),
    ], { timeout: 150_000, windowsHide: true, maxBuffer: 128 * 1024 });
    await rename(outputFile(video.id), evidenceFile(video.id, "video"));
    await prisma.damageEvidence.updateMany({ where: { id: video.id }, data: { status: "ready", processingAt: null } });
  } catch {
    await removeFile(outputFile(video.id));
    await prisma.damageEvidence.updateMany({ where: { id: video.id }, data: { status: "failed", processingAt: null } });
  } finally {
    await removeFile(incomingFile(video.id));
  }
}
