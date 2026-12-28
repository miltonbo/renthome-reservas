import { after, NextRequest, NextResponse } from "next/server";
import { syncAllCalendars } from "@/lib/calendar-sync";
import { prisma } from "@/lib/prisma";
import { boliviaPublicationWindow, refreshOfficialExchangeRate } from "@/lib/bcb-exchange-rate";
import { pricingRunSlot } from "@/lib/pricing-engine";
import { generateShadowPrices } from "@/lib/pricing-shadow";
import { syncAllMarketSignals } from "@/lib/pricing-market-calendar";
import { refreshPricingHistoricalCalibration } from "@/lib/pricing-history-calibration";
import { enqueuePricingAutomationRuns } from "@/lib/pricing-automation";
import { refreshPricingFeedback } from "@/lib/pricing-feedback";
import { maintainDamageEvidence } from "@/lib/damage-evidence";
import { sendSiteRepairNotices } from "@/lib/site-repair-notices";

const cron = globalThis as typeof globalThis & { deptosboCalendarCronRunning?: boolean };

/**
 * GET /api/calendar/cron?secret=xxx
 * Called by the system cron on the droplet (scripts/cron-sync.sh) every 10 min.
 * Also accepts Authorization: Bearer <CRON_SECRET> for any external scheduler.
 */
export async function GET(request: NextRequest) {
  const source = request.headers.get("user-agent") || "unknown";

  const secret = request.nextUrl.searchParams.get("secret");
  const expected = process.env.CRON_SECRET || process.env.JWT_SECRET;
  const bearerOk = request.headers.get("authorization") === `Bearer ${expected}`;

  if (!bearerOk && (!secret || secret !== expected)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (cron.deptosboCalendarCronRunning) {
    return NextResponse.json({ ok: true, skipped: true, reason: "Cron already running" }, { status: 202 });
  }
  cron.deptosboCalendarCronRunning = true;
  try {
    return await runCron(source);
  } finally {
    cron.deptosboCalendarCronRunning = false;
    after(() => maintainDamageEvidence().catch(console.error));
    after(() => sendSiteRepairNotices().catch(console.error));
  }
}

async function runCron(source: string) {
  await prisma.syncLog.create({
    data: {
      level: "info",
      message: `Cron triggered by ${source.substring(0, 80)}`,
    },
  });

  // The BCB publishes the next business day's official USD rate at 20:00
  // Bolivia time. This endpoint already runs every ten minutes, so use a
  // short post-publication window for automatic refreshes and retries. It is
  // independent of calendar auto-sync and therefore runs before that toggle.
  if (boliviaPublicationWindow()) {
    try {
      await refreshOfficialExchangeRate();
    } catch (error) {
      await prisma.syncLog.create({
        data: {
          level: "error",
          message: `BCB exchange-rate refresh failed: ${error instanceof Error ? error.message : String(error)}`,
        },
      });
    }
  }

  // Phase 2 shadow pricing: calculate recommendations three times per day,
  // independently from calendar auto-sync. The slot key makes the 10-minute
  // cron idempotent if it fires twice inside the same window.
  const pricingSlot = pricingRunSlot();
  if (pricingSlot) {
    const lastSlot = await prisma.appSettings.findUnique({ where: { key: "pricing_shadow_last_slot" } });
    if (lastSlot?.value !== pricingSlot) {
      try {
        const boliviaYear = Number(pricingSlot.slice(0, 4));
        const slotDate = new Date(`${pricingSlot.slice(0, 10)}T12:00:00.000Z`);
        const weeklyProfile = pricingSlot.endsWith("-08") && slotDate.getUTCDay() === 1;
        await syncAllMarketSignals([boliviaYear, boliviaYear + 1]);
        await refreshPricingHistoricalCalibration();
        if (weeklyProfile) await refreshPricingFeedback();
        const policyRows = await prisma.pricingPolicy.findMany({
          where: { isActive: true }, select: { propertyId: true }, distinct: ["propertyId"],
        });
        const pricingResult = await generateShadowPrices({ propertyIds: policyRows.map((row) => row.propertyId), days: 90 });
        await enqueuePricingAutomationRuns(pricingSlot, "dynamic");
        if (weeklyProfile) {
          await enqueuePricingAutomationRuns(`${pricingSlot}-profile`, "weekly_profile");
        }
        await prisma.appSettings.upsert({
          where: { key: "pricing_shadow_last_slot" }, update: { value: pricingSlot }, create: { key: "pricing_shadow_last_slot", value: pricingSlot },
        });
        await prisma.appSettings.upsert({
          where: { key: "pricing_shadow_last_result" }, update: { value: JSON.stringify(pricingResult) }, create: { key: "pricing_shadow_last_result", value: JSON.stringify(pricingResult) },
        });
      } catch (error) {
        await prisma.syncLog.create({
          data: { level: "error", message: `Shadow pricing failed: ${error instanceof Error ? error.message : String(error)}` },
        });
      }
    }
  }

  // Check if auto-sync is enabled
  const autoSetting = await prisma.appSettings.findUnique({
    where: { key: "sync_auto_enabled" },
  });
  if (autoSetting?.value === "false") {
    await prisma.syncLog.create({
      data: { level: "info", message: "Cron skipped: auto-sync disabled" },
    });
    return NextResponse.json({ ok: true, skipped: true, reason: "Auto-sync disabled" });
  }

  // Check frequency
  const freqSetting = await prisma.appSettings.findUnique({
    where: { key: "sync_frequency_minutes" },
  });
  const freqMinutes = parseInt(freqSetting?.value || "10");

  const lastRunSetting = await prisma.appSettings.findUnique({
    where: { key: "sync_last_run" },
  });
  if (lastRunSetting?.value) {
    const lastRun = new Date(lastRunSetting.value);
    const elapsed = (Date.now() - lastRun.getTime()) / 1000 / 60;
    if (elapsed < freqMinutes) {
      await prisma.syncLog.create({
        data: { level: "info", message: `Cron skipped: last run ${Math.floor(elapsed)}m ago (freq: ${freqMinutes}m)` },
      });
      return NextResponse.json({
        ok: true,
        skipped: true,
        reason: `Last run ${Math.floor(elapsed)}m ago, frequency set to ${freqMinutes}m`,
      });
    }
  }

  try {
    const result = await syncAllCalendars();

    const now = new Date().toISOString();
    await prisma.appSettings.upsert({
      where: { key: "sync_last_run" },
      update: { value: now },
      create: { key: "sync_last_run", value: now },
    });
    await prisma.appSettings.upsert({
      where: { key: "sync_last_result" },
      update: { value: JSON.stringify(result) },
      create: { key: "sync_last_result", value: JSON.stringify(result) },
    });

    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);

    await prisma.syncLog.create({
      data: { level: "error", message: `Cron error: ${msg}` },
    });

    await prisma.appSettings.upsert({
      where: { key: "sync_last_run" },
      update: { value: new Date().toISOString() },
      create: { key: "sync_last_run", value: new Date().toISOString() },
    });
    await prisma.appSettings.upsert({
      where: { key: "sync_last_result" },
      update: { value: JSON.stringify({ error: msg }) },
      create: { key: "sync_last_result", value: JSON.stringify({ error: msg }) },
    });

    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
