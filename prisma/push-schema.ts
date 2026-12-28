import { PrismaLibSql } from "@prisma/adapter-libsql";
import { PrismaClient } from "../src/generated/prisma/client";
import "dotenv/config";
import path from "node:path";
import fs from "node:fs";
import { DEFAULT_PRICING_STRATEGY, PRICING_STRATEGY_SETTINGS_KEY } from "../src/lib/pricing-strategy";
import { cleaningPersonKey, initialCleaningPeople } from "../src/lib/cleaning-person-name";

function resolveDbConfig(): { url: string; authToken?: string; label: string } {
  const dbUrl = process.env.DATABASE_URL;
  if (dbUrl?.startsWith("file:")) {
    const rel = dbUrl.slice("file:".length);
    const abs = path.isAbsolute(rel) ? rel : path.resolve(process.cwd(), rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    return { url: `file:${abs}`, label: `local SQLite at ${abs}` };
  }
  if (process.env.TURSO_DATABASE_URL) {
    return {
      url: process.env.TURSO_DATABASE_URL,
      authToken: process.env.TURSO_AUTH_TOKEN,
      label: `Turso (${process.env.TURSO_DATABASE_URL})`,
    };
  }
  throw new Error("No database configured. Set DATABASE_URL=file:... or TURSO_DATABASE_URL.");
}

const config = resolveDbConfig();
console.log(`Pushing schema to: ${config.label}`);
const adapter = new PrismaLibSql({ url: config.url, authToken: config.authToken });
const prisma = new PrismaClient({ adapter });

const schema = `
CREATE TABLE IF NOT EXISTS "CleaningWorkAssignment" (
    "propertyId" INTEGER NOT NULL REFERENCES "Property"("id") ON DELETE CASCADE,
    "date" TEXT NOT NULL,
    "cleanerId" INTEGER NOT NULL REFERENCES "Cleaner"("id") ON DELETE RESTRICT,
    "assignedBy" INTEGER NOT NULL,
    "assignedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("propertyId", "date")
);
CREATE TABLE IF NOT EXISTS "CalendarStaySchedule" (
    "propertyId" INTEGER NOT NULL REFERENCES "Property"("id") ON DELETE CASCADE,
    "platform" TEXT NOT NULL,
    "uid" TEXT NOT NULL,
    "arrival" TEXT,
    "departure" TEXT,
    "arrivalAsap" BOOLEAN,
    PRIMARY KEY ("propertyId", "platform", "uid")
);
CREATE INDEX IF NOT EXISTS "CleaningWorkAssignment_date_idx" ON "CleaningWorkAssignment"("date");
CREATE INDEX IF NOT EXISTS "CleaningWorkAssignment_cleanerId_idx" ON "CleaningWorkAssignment"("cleanerId");
CREATE TABLE IF NOT EXISTS "CleaningTurnoverPriority" (
    "propertyId" INTEGER NOT NULL REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "date" TEXT NOT NULL,
    "priority" INTEGER NOT NULL,
    PRIMARY KEY ("propertyId", "date")
);
CREATE TABLE IF NOT EXISTS "CleaningAgendaOrder" (
    "ownerId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "date" TEXT NOT NULL,
    "keysJson" TEXT NOT NULL,
    PRIMARY KEY ("ownerId", "date")
);
CREATE TABLE IF NOT EXISTS "RentHomeManualCleaning" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "propertyId" INTEGER NOT NULL REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "date" TEXT NOT NULL,
    "time" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "cleanerId" INTEGER REFERENCES "Cleaner"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "completedAt" DATETIME,
    "cancelledAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE INDEX IF NOT EXISTS "RentHomeManualCleaning_date_cancelledAt_idx" ON "RentHomeManualCleaning"("date", "cancelledAt");
CREATE INDEX IF NOT EXISTS "RentHomeManualCleaning_completedAt_idx" ON "RentHomeManualCleaning"("completedAt");
CREATE INDEX IF NOT EXISTS "RentHomeManualCleaning_propertyId_idx" ON "RentHomeManualCleaning"("propertyId");
CREATE TABLE IF NOT EXISTS "PushSubscription" (
    "endpoint" TEXT NOT NULL PRIMARY KEY,
    "userId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "PushSubscription_userId_idx" ON "PushSubscription"("userId");
CREATE TABLE IF NOT EXISTS "CleaningTurnover" (
    "propertyId" INTEGER NOT NULL REFERENCES "Property"("id") ON DELETE CASCADE,
    "date" TEXT NOT NULL,
    "checkoutAt" DATETIME,
    "checkoutBy" INTEGER,
    "readyAt" DATETIME,
    "readyBy" INTEGER,
    PRIMARY KEY ("propertyId", "date")
);
CREATE TABLE IF NOT EXISTS "RentHomeListing" (
    "propertyId" INTEGER NOT NULL PRIMARY KEY REFERENCES "Property"("id") ON DELETE CASCADE,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "detailsJson" TEXT NOT NULL,
    "photosJson" TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS "RentHomeRequest" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "code" TEXT NOT NULL,
    "requestedPropertyId" INTEGER NOT NULL,
    "assignedPropertyId" INTEGER,
    "reservationId" INTEGER,
    "checkIn" TEXT NOT NULL,
    "checkOut" TEXT NOT NULL,
    "guests" INTEGER NOT NULL,
    "guestName" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "totalMinor" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "RentHomeRequest_code_key" ON "RentHomeRequest"("code");
CREATE UNIQUE INDEX IF NOT EXISTS "RentHomeRequest_reservationId_key" ON "RentHomeRequest"("reservationId");
CREATE INDEX IF NOT EXISTS "RentHomeRequest_requestedPropertyId_state_idx" ON "RentHomeRequest"("requestedPropertyId", "state");
CREATE TABLE IF NOT EXISTS "RentHomeRequestUnit" (
    "requestId" INTEGER NOT NULL REFERENCES "RentHomeRequest"("id") ON DELETE CASCADE,
    "propertyId" INTEGER NOT NULL,
    "guests" INTEGER NOT NULL,
    "totalMinor" INTEGER NOT NULL,
    "reservationId" INTEGER,
    PRIMARY KEY ("requestId", "propertyId")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RentHomeRequestUnit_reservationId_key" ON "RentHomeRequestUnit"("reservationId");

CREATE TABLE IF NOT EXISTS "User" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "username" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'user',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS "User_username_key" ON "User"("username");

CREATE TABLE IF NOT EXISTS "AppSettings" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "AppSettings_key_key" ON "AppSettings"("key");

CREATE TABLE IF NOT EXISTS "Property" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Property_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "Reservation" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL,
    "checkIn" DATETIME NOT NULL,
    "checkOut" DATETIME NOT NULL,
    "platform" TEXT NOT NULL DEFAULT 'airbnb',
    "linkedEventUid" TEXT,
    "linkedEventPlatform" TEXT,
    "linkedEventRole" TEXT,
    "nightlyPrice" REAL,
    "totalPrice" REAL,
    "guaranteeAmount" REAL,
    "hasParking" INTEGER NOT NULL DEFAULT 0,
    "parkingNightlyPrice" REAL,
    "parkingTotalPrice" REAL,
    "note" TEXT,
    "extensionOfId" INTEGER,
    "propertyId" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Reservation_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "Guest" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "fullName" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "dateOfBirth" TEXT NOT NULL,
    "yearsOld" INTEGER NOT NULL,
    "dateOfIssue" TEXT NOT NULL,
    "expiryDate" TEXT NOT NULL,
    "passportNumber" TEXT NOT NULL,
    "issuedBy" TEXT NOT NULL,
    "visaNumber" TEXT NOT NULL DEFAULT '',
    "visaFrom" TEXT NOT NULL DEFAULT '',
    "visaTo" TEXT NOT NULL DEFAULT '',
    "hasVisa" INTEGER NOT NULL DEFAULT 0,
    "firstName" TEXT NOT NULL DEFAULT '',
    "lastName" TEXT NOT NULL DEFAULT '',
    "citizenshipCode" TEXT NOT NULL DEFAULT '',
    "gender" TEXT NOT NULL DEFAULT '',
    "parentId" INTEGER,
    "reservationId" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Guest_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "Reservation" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
`;

async function main() {
  const statements = schema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of statements) {
    await prisma.$executeRawUnsafe(stmt);
    console.log("OK:", stmt.substring(0, 60) + "...");
  }

  const manualCleaningColumns = await prisma.$queryRawUnsafe<Array<{ name: string }>>('PRAGMA table_info("RentHomeManualCleaning")');
  if (!manualCleaningColumns.some(({ name }) => name === "priority")) {
    await prisma.$executeRawUnsafe('ALTER TABLE "RentHomeManualCleaning" ADD COLUMN "priority" INTEGER NOT NULL DEFAULT 0');
  }

  const damageSchema = [
    `CREATE TABLE IF NOT EXISTS "DamageReport" (
      "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
      "propertyId" INTEGER NOT NULL REFERENCES "Property"("id") ON DELETE CASCADE,
      "authorId" INTEGER REFERENCES "User"("id") ON DELETE SET NULL,
      "incidentDate" TEXT NOT NULL, "description" TEXT NOT NULL,
      "reservationId" INTEGER, "calendarEventId" INTEGER, "guestName" TEXT, "channel" TEXT,
      "status" TEXT NOT NULL DEFAULT 'reported',
      "paymentStatus" TEXT NOT NULL DEFAULT 'pending',
      "repairStatus" TEXT NOT NULL DEFAULT 'pending',
      "resolutionNote" TEXT, "resolvedAt" DATETIME, "deletedAt" DATETIME,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS "DamageEvidence" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "reportId" INTEGER NOT NULL REFERENCES "DamageReport"("id") ON DELETE CASCADE,
      "kind" TEXT NOT NULL, "status" TEXT NOT NULL,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "expiresAt" DATETIME NOT NULL,
      "processingAt" DATETIME, "removedAt" DATETIME
    )`,
    'CREATE INDEX IF NOT EXISTS "DamageReport_propertyId_deletedAt_createdAt_idx" ON "DamageReport"("propertyId","deletedAt","createdAt")',
    'CREATE INDEX IF NOT EXISTS "DamageReport_authorId_deletedAt_idx" ON "DamageReport"("authorId","deletedAt")',
    'CREATE INDEX IF NOT EXISTS "DamageEvidence_reportId_idx" ON "DamageEvidence"("reportId")',
    'CREATE INDEX IF NOT EXISTS "DamageEvidence_status_expiresAt_idx" ON "DamageEvidence"("status","expiresAt")',
  ];
  for (const statement of damageSchema) await prisma.$executeRawUnsafe(statement);
  const damageColumns = await prisma.$queryRawUnsafe<Array<{ name: string }>>('PRAGMA table_info("DamageReport")');
  for (const [name, type] of [["siteRepairRequestedAt", "DATETIME"], ["siteRepairCheckoutDate", "TEXT"], ["siteRepairAssignee", "TEXT"], ["siteRepairNotifiedDate", "TEXT"]]) {
    if (!damageColumns.some((column) => column.name === name)) {
      await prisma.$executeRawUnsafe(`ALTER TABLE "DamageReport" ADD COLUMN "${name}" ${type}`);
    }
  }

  // Calendar sync tables
  const calendarSchema = `
CREATE TABLE IF NOT EXISTS "CalendarLink" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "propertyId" INTEGER NOT NULL,
    "platform" TEXT NOT NULL,
    "icalExportUrl" TEXT NOT NULL,
    "bufferBefore" INTEGER NOT NULL DEFAULT 1,
    "bufferAfter" INTEGER NOT NULL DEFAULT 1,
    "lastFetchedAt" DATETIME,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CalendarLink_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "CalendarEvent" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "propertyId" INTEGER NOT NULL,
    "calendarLinkId" INTEGER,
    "platform" TEXT NOT NULL,
    "uid" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "startDate" TEXT NOT NULL,
    "endDate" TEXT NOT NULL,
    "bookingReviewStatus" TEXT NOT NULL DEFAULT 'pending',
    "bookingReviewedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CalendarEvent_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CalendarEvent_calendarLinkId_fkey" FOREIGN KEY ("calendarLinkId") REFERENCES "CalendarLink" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "CalendarEvent_calendarLinkId_uid_key" ON "CalendarEvent"("calendarLinkId", "uid");
CREATE INDEX IF NOT EXISTS "CalendarEvent_propertyId_platform_idx" ON "CalendarEvent"("propertyId", "platform");
CREATE INDEX IF NOT EXISTS "CalendarEvent_platform_startDate_idx" ON "CalendarEvent"("platform", "startDate");

CREATE TABLE IF NOT EXISTS "SyncLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "propertyId" INTEGER,
    "level" TEXT NOT NULL DEFAULT 'info',
    "message" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`;

  const calendarStatements = calendarSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of calendarStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // Migrations: add new columns if missing
  const migrations = [
    `CREATE TABLE IF NOT EXISTS "OwnerReportRate" (
      "reservationId" INTEGER NOT NULL PRIMARY KEY REFERENCES "Reservation"("id") ON DELETE CASCADE,
      "nightlyMinor" INTEGER NOT NULL,
      "currency" TEXT NOT NULL,
      "updatedAt" DATETIME NOT NULL
    )`,
    `ALTER TABLE "Reservation" ADD COLUMN "platform" TEXT NOT NULL DEFAULT 'airbnb'`,
    `ALTER TABLE "Guest" ADD COLUMN "firstName" TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE "Guest" ADD COLUMN "lastName" TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE "Guest" ADD COLUMN "citizenshipCode" TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE "Guest" ADD COLUMN "gender" TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE "Guest" ADD COLUMN "visaNumber" TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE "Guest" ADD COLUMN "visaFrom" TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE "Guest" ADD COLUMN "visaTo" TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE "Guest" ADD COLUMN "hasVisa" INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE "Guest" ADD COLUMN "parentId" INTEGER`,
    `ALTER TABLE "Property" ADD COLUMN "minNights" INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE "Property" ADD COLUMN "checkInTime" TEXT NOT NULL DEFAULT '14:00'`,
    `ALTER TABLE "Property" ADD COLUMN "checkOutTime" TEXT NOT NULL DEFAULT '11:00'`,
    `ALTER TABLE "Property" ADD COLUMN "bookingWindow" INTEGER NOT NULL DEFAULT 365`,
    `ALTER TABLE "Reservation" ADD COLUMN "linkedEventUid" TEXT`,
    // Durable identity + semantics for a synced-event relationship.
    // linkedEventUid alone is not globally unique, and inferring claim vs
    // extension from today's date overlap becomes unsafe if a platform later
    // changes the source event's range.
    `ALTER TABLE "Reservation" ADD COLUMN "linkedEventPlatform" TEXT`,
    `ALTER TABLE "Reservation" ADD COLUMN "linkedEventRole" TEXT`,
    `CREATE INDEX IF NOT EXISTS "Reservation_propertyId_linkedEventPlatform_linkedEventUid_idx" ON "Reservation"("propertyId", "linkedEventPlatform", "linkedEventUid")`,
    `ALTER TABLE "Property" ADD COLUMN "updatedAt" DATETIME`,
    `ALTER TABLE "Reservation" ADD COLUMN "updatedAt" DATETIME`,
    `ALTER TABLE "Guest" ADD COLUMN "updatedAt" DATETIME`,
    `ALTER TABLE "Property" ADD COLUMN "userId" INTEGER NOT NULL DEFAULT 1`,
    `CREATE INDEX IF NOT EXISTS "Property_userId_idx" ON "Property"("userId")`,
    `ALTER TABLE "CalendarLink" ADD COLUMN "failureCount" INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE "CalendarEvent" ADD COLUMN "calendarLinkId" INTEGER`,
    `UPDATE "CalendarEvent"
     SET "calendarLinkId" = (
       SELECT "CalendarLink"."id"
       FROM "CalendarLink"
       WHERE "CalendarLink"."propertyId" = "CalendarEvent"."propertyId"
         AND "CalendarLink"."platform" = "CalendarEvent"."platform"
       ORDER BY "CalendarLink"."createdAt" ASC, "CalendarLink"."id" ASC
       LIMIT 1
     )
     WHERE "calendarLinkId" IS NULL`,
    `DROP INDEX IF EXISTS "CalendarEvent_propertyId_platform_uid_key"`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "CalendarEvent_calendarLinkId_uid_key" ON "CalendarEvent"("calendarLinkId", "uid")`,
    `CREATE INDEX IF NOT EXISTS "CalendarEvent_propertyId_platform_idx" ON "CalendarEvent"("propertyId", "platform")`,
    `ALTER TABLE "CalendarEvent" ADD COLUMN "bookingReviewStatus" TEXT NOT NULL DEFAULT 'pending'`,
    `ALTER TABLE "CalendarEvent" ADD COLUMN "bookingReviewedAt" DATETIME`,
    `CREATE INDEX IF NOT EXISTS "CalendarEvent_platform_startDate_idx" ON "CalendarEvent"("platform", "startDate")`,
    `ALTER TABLE "User" ADD COLUMN "alertsDismissedAt" DATETIME`,
    `ALTER TABLE "User" ADD COLUMN "lastLoginAt" DATETIME`,
    `ALTER TABLE "User" ADD COLUMN "suspendedAt" DATETIME`,
    `ALTER TABLE "Property" ADD COLUMN "feedToken" TEXT`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "Property_feedToken_key" ON "Property"("feedToken")`,
    `ALTER TABLE "User" ADD COLUMN "email" TEXT`,
    `ALTER TABLE "User" ADD COLUMN "googleId" TEXT`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "User_googleId_key" ON "User"("googleId")`,
    // Existing rows default to 1 (has a password). New Google-sign-in
    // accounts are inserted with 0 by findOrCreateUserForGoogle.
    `ALTER TABLE "User" ADD COLUMN "hasPassword" INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE "User" ADD COLUMN "founderNumber" INTEGER`,
    `ALTER TABLE "User" ADD COLUMN "founderPricingGrantedAt" DATETIME`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "User_founderNumber_key" ON "User"("founderNumber")`,
    // Durable URL slug for the public iCal feed. Minted at property
    // creation (or onboarding-draft creation) and never changes — Airbnb /
    // Booking import URLs the user pasted somewhere stay valid even
    // after rename or signup transition. See src/lib/slugify.ts.
    `ALTER TABLE "Property" ADD COLUMN "feedSlug" TEXT`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "Property_feedSlug_key" ON "Property"("feedSlug")`,
    `ALTER TABLE "OnboardingDraft" ADD COLUMN "feedSlug" TEXT`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "OnboardingDraft_feedSlug_key" ON "OnboardingDraft"("feedSlug")`,
    // RT-20.3 tick 2 — cross-locale link for the blog. Posts that
    // translate the same article share a translationGroupId; null when
    // the post has no sibling.
    `ALTER TABLE "BlogPost" ADD COLUMN "translationGroupId" INTEGER`,
    `CREATE INDEX IF NOT EXISTS "BlogPost_translationGroupId_idx" ON "BlogPost"("translationGroupId")`,
    // RT-25.3 — per-property master toggle for cleaning logic. When 0,
    // useCalendarData skips buffer/sameDayCleaning/potentialCleaning/
    // unbookable computation and the cleaning schedule hides the
    // property; conflict detection still runs.
    `ALTER TABLE "Property" ADD COLUMN "cleaningEnabled" INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE "Property" ADD COLUMN "isPaused" INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE "Property" ADD COLUMN "financialOperator" TEXT NOT NULL DEFAULT 'milton'`,
    `ALTER TABLE "Property" ADD COLUMN "financialModel" TEXT NOT NULL DEFAULT 'operator_split'`,
    `ALTER TABLE "Property" ADD COLUMN "managementFeeBps" INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE "Property" ADD COLUMN "managementFixedFeeMinor" INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE "Property" ADD COLUMN "managementFixedFeeCurrency" TEXT NOT NULL DEFAULT 'BOB'`,
    `ALTER TABLE "Property" ADD COLUMN "managementBeneficiary" TEXT NOT NULL DEFAULT 'deysi'`,
    `ALTER TABLE "Property" ADD COLUMN "bookingCommissionPayer" TEXT NOT NULL DEFAULT 'operator'`,
    `ALTER TABLE "Property" ADD COLUMN "monthlyRentMinor" INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE "Property" ADD COLUMN "monthlyServicesMinor" INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE "Property" ADD COLUMN "monthlyMaintenanceMinor" INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE "Property" ADD COLUMN "monthlyCostsStartMonth" TEXT`,
    `ALTER TABLE "Reservation" ADD COLUMN "bookingOriginalPropertyId" INTEGER REFERENCES "Property"("id") ON DELETE SET NULL`,
    `CREATE INDEX IF NOT EXISTS "Reservation_bookingOriginalPropertyId_idx" ON "Reservation"("bookingOriginalPropertyId")`,
    // RT-25.12 — per-guest free-text notes. Empty default so existing
    // rows surface as no-note rather than NULL in the UI.
    `ALTER TABLE "Guest" ADD COLUMN "notes" TEXT NOT NULL DEFAULT ''`,
    // RT-25.13 — per-guest phone for WhatsApp / Telegram deeplinks.
    // Stored as E.164 (`+CCNNNNNN…`) but we accept any leading `+` followed
    // by 7-15 digits, or empty.
    `ALTER TABLE "Guest" ADD COLUMN "phone" TEXT NOT NULL DEFAULT ''`,
    // Blog structured fields — RT-blog SEO pass. tldr renders as a
    // callout above the article body; faqJson drives both the on-page
    // Q/A section and the FAQPage JSON-LD that makes posts eligible for
    // Google's FAQ rich result. ogImageWidth/Height feed the cover <img>
    // and the BlogPosting ImageObject so we can both kill CLS and ship
    // the dimensions Google expects.
    `ALTER TABLE "BlogPost" ADD COLUMN "tldr" TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE "BlogPost" ADD COLUMN "faqJson" TEXT NOT NULL DEFAULT '[]'`,
    `ALTER TABLE "BlogPost" ADD COLUMN "ogImageWidth" INTEGER`,
    `ALTER TABLE "BlogPost" ADD COLUMN "ogImageHeight" INTEGER`,
    // Per-reservation messenger group URLs — the host saves the URL of
    // the one-off group they created for this specific booking, so they
    // can re-open the right group in one click later.
    `ALTER TABLE "Reservation" ADD COLUMN "tgGroupUrl" TEXT`,
    `ALTER TABLE "Reservation" ADD COLUMN "waGroupUrl" TEXT`,
    // Host-editable override for the messenger group-chat name. NULL =
    // fall back to the auto-generated "[Platform] [dates] - [guest] -
    // [property]" string.
    `ALTER TABLE "Reservation" ADD COLUMN "groupName" TEXT`,
    `ALTER TABLE "PricingPolicy" ADD COLUMN "commissionBps" INTEGER NOT NULL DEFAULT 0 CHECK ("commissionBps" BETWEEN 0 AND 10000)`,
    // Multi-language pre-arrival form — host-authored translations of
    // the form title + field text, keyed by locale. Empty {} keeps
    // existing single-language forms working unchanged.
    `ALTER TABLE "GuestFormTemplate" ADD COLUMN "i18n" TEXT NOT NULL DEFAULT '{}'`,
    // Reservation-level contact phone. Optional; powers the personal-
    // chat WhatsApp / Telegram deeplinks on reservations that have no
    // passport guests yet (or only one).
    `ALTER TABLE "Reservation" ADD COLUMN "phone" TEXT`,
    // RentHome manual-reservation commercial details. Monetary values are
    // stored in bolivianos; null means the host did not enter an amount.
    `ALTER TABLE "Reservation" ADD COLUMN "nightlyPrice" REAL`,
    `ALTER TABLE "Reservation" ADD COLUMN "totalPrice" REAL`,
    `ALTER TABLE "Reservation" ADD COLUMN "priceCurrency" TEXT NOT NULL DEFAULT 'BOB'`,
    `ALTER TABLE "Reservation" ADD COLUMN "guaranteeAmount" REAL`,
    `ALTER TABLE "Reservation" ADD COLUMN "guaranteeCurrency" TEXT NOT NULL DEFAULT 'BOB'`,
    `ALTER TABLE "Reservation" ADD COLUMN "hasParking" INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE "Reservation" ADD COLUMN "parkingNightlyPrice" REAL`,
    `ALTER TABLE "Reservation" ADD COLUMN "parkingTotalPrice" REAL`,
    `ALTER TABLE "Reservation" ADD COLUMN "parkingCurrency" TEXT NOT NULL DEFAULT 'BOB'`,
    `ALTER TABLE "Reservation" ADD COLUMN "settledManuallyAt" DATETIME`,
    `ALTER TABLE "Reservation" ADD COLUMN "note" TEXT`,
    `ALTER TABLE "Reservation" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'confirmed'`,
    `ALTER TABLE "Reservation" ADD COLUMN "cancellationReason" TEXT`,
    `ALTER TABLE "Reservation" ADD COLUMN "cancelledAt" DATETIME`,
    `ALTER TABLE "Reservation" ADD COLUMN "parkingForCalendarEventId" INTEGER REFERENCES "CalendarEvent"("id") ON DELETE SET NULL`,
    `CREATE INDEX IF NOT EXISTS "Reservation_parkingForCalendarEventId_idx" ON "Reservation"("parkingForCalendarEventId")`,
    `ALTER TABLE "Reservation" ADD COLUMN "parkingForReservationId" INTEGER REFERENCES "Reservation"("id") ON DELETE SET NULL`,
    `CREATE INDEX IF NOT EXISTS "Reservation_parkingForReservationId_idx" ON "Reservation"("parkingForReservationId")`,
    `ALTER TABLE "Reservation" ADD COLUMN "extensionOfId" INTEGER`,
    `CREATE INDEX IF NOT EXISTS "Reservation_extensionOfId_idx" ON "Reservation"("extensionOfId")`,
    `CREATE INDEX IF NOT EXISTS "Reservation_status_idx" ON "Reservation"("status")`,
    ...[
      ["insert", "INSERT"],
      ["update", 'UPDATE OF "propertyId", "checkIn", "checkOut", "status"'],
    ].map(([name, operation]) => `
      CREATE TRIGGER IF NOT EXISTS "Reservation_parking_no_overlap_${name}"
      BEFORE ${operation} ON "Reservation"
      WHEN NEW."status" = 'confirmed'
        AND EXISTS (SELECT 1 FROM "Property" WHERE "id" = NEW."propertyId" AND "financialModel" = 'parking')
        AND EXISTS (
          SELECT 1 FROM "Reservation"
          WHERE "propertyId" = NEW."propertyId" AND "status" = 'confirmed'
            AND "id" <> NEW."id" AND "checkIn" < NEW."checkOut" AND "checkOut" > NEW."checkIn"
        )
      BEGIN
        SELECT RAISE(ABORT, 'parking_reservation_overlap');
      END`),
  ];

  const financialSchema = `
CREATE TABLE IF NOT EXISTS "MoneyMovement" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "reservationId" INTEGER NOT NULL,
  "propertyId" INTEGER NOT NULL,
  "type" TEXT NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "currency" TEXT NOT NULL,
  "paymentMethod" TEXT NOT NULL,
  "receivedBy" TEXT,
  "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "note" TEXT,
  "source" TEXT NOT NULL DEFAULT 'manual',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME,
  CONSTRAINT "MoneyMovement_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "Reservation" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "MoneyMovement_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "MoneyMovement_reservationId_idx" ON "MoneyMovement"("reservationId");
CREATE INDEX IF NOT EXISTS "MoneyMovement_propertyId_occurredAt_idx" ON "MoneyMovement"("propertyId", "occurredAt");
CREATE INDEX IF NOT EXISTS "MoneyMovement_receivedBy_currency_occurredAt_idx" ON "MoneyMovement"("receivedBy", "currency", "occurredAt");

CREATE TABLE IF NOT EXISTS "MoneyAllocation" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "moneyMovementId" INTEGER NOT NULL,
  "person" TEXT NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "percentageBps" INTEGER NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MoneyAllocation_moneyMovementId_fkey" FOREIGN KEY ("moneyMovementId") REFERENCES "MoneyMovement" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "MoneyAllocation_moneyMovementId_idx" ON "MoneyAllocation"("moneyMovementId");
CREATE INDEX IF NOT EXISTS "MoneyAllocation_person_idx" ON "MoneyAllocation"("person");

CREATE TABLE IF NOT EXISTS "BookingCommission" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "reservationId" INTEGER NOT NULL,
  "liablePerson" TEXT NOT NULL,
  "basisMinor" INTEGER NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "currency" TEXT NOT NULL,
  "rateBps" INTEGER NOT NULL DEFAULT 1500,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME,
  CONSTRAINT "BookingCommission_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "Reservation" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "BookingCommission_reservationId_key" ON "BookingCommission"("reservationId");
CREATE INDEX IF NOT EXISTS "BookingCommission_liablePerson_currency_idx" ON "BookingCommission"("liablePerson", "currency");

CREATE TABLE IF NOT EXISTS "ExchangeRate" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "effectiveDate" TEXT NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "bobPerUnitMinor" INTEGER NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'BCB',
  "fetchedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "isManual" INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS "ExchangeRate_effectiveDate_currency_source_key" ON "ExchangeRate"("effectiveDate", "currency", "source");
`;

  // Feedback table — site-wide visitor feedback queue. New table, so we
  // run a CREATE TABLE here (idempotent on IF NOT EXISTS) rather than
  // ALTER. Indexes are inline so the rate-limit lookup
  // (`ipHash + createdAt > now() - 30s`) hits an index from day one.
  const feedbackSchema = `
CREATE TABLE IF NOT EXISTS "Feedback" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "body" TEXT NOT NULL,
    "contactEmail" TEXT,
    "pagePath" TEXT NOT NULL DEFAULT '',
    "userAgent" TEXT NOT NULL DEFAULT '',
    "ipHash" TEXT NOT NULL,
    "userId" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'new',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME,
    CONSTRAINT "Feedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "Feedback_status_createdAt_idx" ON "Feedback"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "Feedback_ipHash_createdAt_idx" ON "Feedback"("ipHash", "createdAt");
CREATE INDEX IF NOT EXISTS "Feedback_userId_idx" ON "Feedback"("userId");
`;
  const feedbackStatements = feedbackSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const stmt of feedbackStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }
  for (const sql of migrations) {
    try {
      await prisma.$executeRawUnsafe(sql);
      console.log("OK:", sql.substring(0, 70) + "...");
    } catch {
      // Column already exists
    }
  }
  for (const stmt of financialSchema.split(";").map((s) => s.trim()).filter(Boolean)) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }
  await prisma.$transaction(async (db) => {
    const columns = await db.$queryRawUnsafe<Array<{ name: string }>>(`PRAGMA table_info("Property")`);
    if (columns.some((column) => column.name === "managementLaundryFeeMinor")) return;
    await db.$executeRawUnsafe(`ALTER TABLE "Property" ADD COLUMN "managementLaundryFeeMinor" INTEGER NOT NULL DEFAULT 0`);
    await db.$executeRawUnsafe(`
      UPDATE "Property" SET "managementBeneficiary" = 'milton'
      WHERE lower(trim("name")) = 'uptown nuu 10d' AND "financialModel" = 'owner_fee'
        AND "financialOperator" = 'milton' AND "managementBeneficiary" = 'deysi'
        AND "managementFeeBps" = 1500 AND "managementFixedFeeMinor" = 7000
    `);
  });
  // Current RentHome operating responsibility. Stored on Property so the
  // rule remains editable instead of being hard-coded in reconciliation.
  await prisma.$executeRawUnsafe(`
    UPDATE "Property" SET "financialOperator" = 'deysi'
    WHERE lower("name") IN (
      'sky elite 528', 'sky elite 527', 'uptown nuu 12d',
      'sky elite 406', 'sky elite 305', 'sky elite 329'
    )
  `);
  await prisma.$executeRawUnsafe(`
    UPDATE "Property"
    SET "financialModel" = 'owner_fee',
        "managementFeeBps" = 1000,
        "managementFixedFeeMinor" = 7000,
        "managementFixedFeeCurrency" = 'BOB',
        "managementBeneficiary" = 'deysi',
        "bookingCommissionPayer" = 'owner'
    WHERE lower("name") = 'luxe suites 113' AND "financialModel" = 'operator_split'
  `);
  await prisma.$executeRawUnsafe(`
    UPDATE "BookingCommission" SET "liablePerson" = 'owner'
    WHERE "reservationId" IN (
      SELECT r."id" FROM "Reservation" r
      JOIN "Property" p ON p."id" = r."propertyId"
      WHERE lower(p."name") = 'luxe suites 113'
    )
  `);
  // Current monthly operating costs supplied by RentHome. Keeping these on
  // Property makes the profitability table data-driven and lets a future
  // settings screen edit them without changing report code.
  const rentHomeCosts: Array<[string[], number, number, number]> = [
    [["Sky Elite 329", "Sky 329"], 3650, 550, 250],
    [["Sky Elite 406", "Sky 406"], 3600, 790, 250],
    [["Sky Elite 527", "Sky 527"], 3300, 550, 250],
    [["Sky Elite 528", "Sky 528"], 3800, 550, 250],
    [["Uptown Nuu 12D", "UpTown 12D"], 3100, 750, 250],
    [["Sky Elite 540", "Sky 540"], 0, 720, 250],
    [["Stanza 8B", "8B"], 0, 740, 300],
    [["Sky Elite 331", "Sky 331"], 3400, 540, 250],
    [["Sky Luxia 112", "Luxia 112"], 3750, 750, 250],
    [["Sky Elite 523", "Sky 523"], 4000, 500, 250],
    [["Luxe Suites 205", "Luxe 205"], 3100, 540, 250],
    [["Luxe Suites 204", "Luxe 204"], 3400, 540, 250],
    [["Luxe Suites 117", "Luxe 117"], 2800, 720, 250],
    [["Luxe Suites 406", "Luxe 406"], 3100, 750, 250],
    [["Sky Moon 706", "Moon 706"], 3700, 740, 250],
    [["Sky Eclipse 1402", "Eclipse 1402"], 3800, 740, 250],
    [["Luxe Suites 104", "Luxe 104"], 2700, 740, 250],
    [["Sky Eclipse 1709", "Eclipse 1709"], 4000, 740, 250],
    [["Sky Eclipse 1309", "Eclipse 1309"], 4000, 740, 250],
    [["Sky Eclipse 1409", "Eclipse 1409"], 3600, 740, 250],
    [["Sky Eclipse 1602", "Eclipse 1602"], 3800, 740, 250],
    [["Luxe Suites 316", "Luxe 316"], 2950, 250, 250],
  ];
  for (const [aliases, rent, services, maintenance] of rentHomeCosts) {
    const placeholders = aliases.map(() => "?").join(", ");
    await prisma.$executeRawUnsafe(
      `UPDATE "Property" SET "monthlyRentMinor" = ?, "monthlyServicesMinor" = ?, "monthlyMaintenanceMinor" = ? WHERE lower("name") IN (${placeholders}) AND "monthlyRentMinor" = 0 AND "monthlyServicesMinor" = 0 AND "monthlyMaintenanceMinor" = 0`,
      rent * 100,
      services * 100,
      maintenance * 100,
      ...aliases.map((alias) => alias.toLowerCase()),
    );
  }

  const ownerUserId = Number(process.env.RENTHOME_OWNER_ID);
  if (Number.isSafeInteger(ownerUserId) && ownerUserId > 0) {
    await prisma.property.updateMany({
      where: {
        userId: ownerUserId,
        name: { in: ["Sky Tower 1003", "Sky Tower 1103", "Sky Tower 1106", "Sky Tower 1206"] },
        monthlyCostsStartMonth: null,
      },
      data: {
        monthlyRentMinor: 375_000,
        monthlyServicesMinor: 65_000,
        monthlyMaintenanceMinor: 25_000,
        monthlyCostsStartMonth: "2026-12",
      },
    });
  }

  // Backfill the durable linked-event metadata introduced above. Older rows
  // overloaded Reservation.platform for both the booking channel and the
  // linked iCal source, while claim/extension was inferred from geometry.
  // Keep ambiguous/orphaned rows untouched apart from recording their legacy
  // source platform; they continue through the API's compatibility fallback
  // instead of being destructively reclassified.
  try {
    type LinkedReservationRow = {
      id: number;
      propertyId: number;
      platform: string;
      linkedEventUid: string;
      linkedEventPlatform: string | null;
      linkedEventRole: string | null;
      checkIn: Date | string | number;
      checkOut: Date | string | number;
    };
    type LinkedEventRow = { startDate: string; endDate: string };

    const dateOnly = (value: Date | string | number): string => {
      if (value instanceof Date) return value.toISOString().substring(0, 10);
      const text = String(value);
      if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.substring(0, 10);
      return new Date(value).toISOString().substring(0, 10);
    };

    const linkedRows = await prisma.$queryRawUnsafe<LinkedReservationRow[]>(`
      SELECT id, propertyId, platform, linkedEventUid,
             linkedEventPlatform, linkedEventRole, checkIn, checkOut
      FROM "Reservation"
      WHERE linkedEventUid IS NOT NULL
    `);

    let backfilledLinks = 0;
    for (const row of linkedRows) {
      const sourcePlatform = row.linkedEventPlatform || row.platform;
      let role = row.linkedEventRole;
      const source = await prisma.$queryRawUnsafe<LinkedEventRow[]>(
        `SELECT startDate, endDate FROM "CalendarEvent"
         WHERE propertyId = ? AND platform = ? AND uid = ? LIMIT 1`,
        row.propertyId,
        sourcePlatform,
        row.linkedEventUid,
      );

      if (!role && source.length > 0) {
        const start = dateOnly(row.checkIn);
        const end = dateOnly(row.checkOut);
        const event = source[0];
        const overlaps = event.startDate < end && event.endDate > start;
        const abuts = end === event.startDate || start === event.endDate;
        if (overlaps) role = "claim";
        else if (abuts) role = "extension";
      }

      const bookingPlatform = role === "extension" ? "direct" : row.platform;
      if (
        row.linkedEventPlatform !== sourcePlatform ||
        row.linkedEventRole !== role ||
        row.platform !== bookingPlatform
      ) {
        await prisma.$executeRawUnsafe(
          `UPDATE "Reservation"
           SET linkedEventPlatform = ?, linkedEventRole = ?, platform = ?
           WHERE id = ?`,
          sourcePlatform,
          role,
          bookingPlatform,
          row.id,
        );
        backfilledLinks++;
      }
    }
    if (backfilledLinks > 0) {
      console.log(`OK: backfilled ${backfilledLinks} linked reservation(s)`);
    }
  } catch (err) {
    console.error("Linked reservation backfill failed:", err);
    throw err;
  }

  // AuditLog table for mutation tracking
  const auditSchema = `
CREATE TABLE IF NOT EXISTS "AuditLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" INTEGER NOT NULL,
    "payload" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "AuditLog_userId_createdAt_idx" ON "AuditLog"("userId", "createdAt");
`;

  const auditStatements = auditSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of auditStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // CleanerAssignment table — owner ↔ cleaner ↔ property
  const cleanerSchema = `
CREATE TABLE IF NOT EXISTS "CleanerAssignment" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "cleanerId" INTEGER NOT NULL,
    "propertyId" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CleanerAssignment_cleanerId_fkey" FOREIGN KEY ("cleanerId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CleanerAssignment_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "CleanerAssignment_cleanerId_propertyId_key" ON "CleanerAssignment"("cleanerId", "propertyId");
CREATE INDEX IF NOT EXISTS "CleanerAssignment_cleanerId_idx" ON "CleanerAssignment"("cleanerId");
CREATE INDEX IF NOT EXISTS "CleanerAssignment_propertyId_idx" ON "CleanerAssignment"("propertyId");
`;

  const cleanerStatements = cleanerSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of cleanerStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // RT-25.10 tick 1 — Cleaner profile table (account-level metadata,
  // no login). Idempotent: created once, ignored on rerun.
  const cleanerProfileSchema = `
CREATE TABLE IF NOT EXISTS "Cleaner" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "ownerUserId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Cleaner_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "Cleaner_ownerUserId_idx" ON "Cleaner"("ownerUserId");
`;

  const cleanerProfileStatements = cleanerProfileSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of cleanerProfileStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // RT-25.10 tick 1 — extend CleanerAssignment with cleanerProfileId
  // + priority. Rebuilds the table once to make cleanerId nullable
  // (SQLite has no ALTER COLUMN; we detect the existing NOT NULL via
  // PRAGMA table_info and only rebuild on first run). Backfill below
  // copies existing rows verbatim, so already-assigned cleaners keep
  // their cleanerId; cleanerProfileId is filled in by the per-row
  // backfill step further down.
  try {
    const tableInfo = await prisma.$queryRawUnsafe<
      Array<{ name: string; notnull: number }>
    >(`PRAGMA table_info("CleanerAssignment")`);
    const cleanerIdCol = tableInfo.find((c) => c.name === "cleanerId");
    const hasProfileIdCol = tableInfo.some((c) => c.name === "cleanerProfileId");
    const hasPriorityCol = tableInfo.some((c) => c.name === "priority");
    const cleanerIdIsNotNull = cleanerIdCol?.notnull === 1;

    if (cleanerIdIsNotNull) {
      console.log("Rebuilding CleanerAssignment to make cleanerId nullable…");
      await prisma.$executeRawUnsafe(`PRAGMA foreign_keys=OFF`);
      await prisma.$executeRawUnsafe(
        `ALTER TABLE "CleanerAssignment" RENAME TO "CleanerAssignment_old"`,
      );
      await prisma.$executeRawUnsafe(`
        CREATE TABLE "CleanerAssignment" (
          "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
          "cleanerId" INTEGER,
          "cleanerProfileId" INTEGER,
          "propertyId" INTEGER NOT NULL,
          "priority" INTEGER NOT NULL DEFAULT 0,
          "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "CleanerAssignment_cleanerId_fkey" FOREIGN KEY ("cleanerId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
          CONSTRAINT "CleanerAssignment_cleanerProfileId_fkey" FOREIGN KEY ("cleanerProfileId") REFERENCES "Cleaner" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
          CONSTRAINT "CleanerAssignment_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE
        )
      `);
      await prisma.$executeRawUnsafe(`
        INSERT INTO "CleanerAssignment" ("id", "cleanerId", "cleanerProfileId", "propertyId", "priority", "createdAt")
        SELECT "id", "cleanerId", NULL, "propertyId", 0, "createdAt" FROM "CleanerAssignment_old"
      `);
      await prisma.$executeRawUnsafe(`DROP TABLE "CleanerAssignment_old"`);
      await prisma.$executeRawUnsafe(
        `CREATE UNIQUE INDEX IF NOT EXISTS "CleanerAssignment_cleanerId_propertyId_key" ON "CleanerAssignment"("cleanerId", "propertyId")`,
      );
      await prisma.$executeRawUnsafe(
        `CREATE UNIQUE INDEX IF NOT EXISTS "CleanerAssignment_cleanerProfileId_propertyId_key" ON "CleanerAssignment"("cleanerProfileId", "propertyId")`,
      );
      await prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "CleanerAssignment_cleanerId_idx" ON "CleanerAssignment"("cleanerId")`,
      );
      await prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "CleanerAssignment_cleanerProfileId_idx" ON "CleanerAssignment"("cleanerProfileId")`,
      );
      await prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "CleanerAssignment_propertyId_idx" ON "CleanerAssignment"("propertyId")`,
      );
      await prisma.$executeRawUnsafe(`PRAGMA foreign_keys=ON`);
      console.log("OK: CleanerAssignment rebuilt with nullable cleanerId");
    } else {
      // Table already nullable — just make sure the new columns + index exist.
      if (!hasProfileIdCol) {
        try {
          await prisma.$executeRawUnsafe(
            `ALTER TABLE "CleanerAssignment" ADD COLUMN "cleanerProfileId" INTEGER`,
          );
          console.log("OK: added cleanerProfileId column");
        } catch {
          /* already added */
        }
      }
      if (!hasPriorityCol) {
        try {
          await prisma.$executeRawUnsafe(
            `ALTER TABLE "CleanerAssignment" ADD COLUMN "priority" INTEGER NOT NULL DEFAULT 0`,
          );
          console.log("OK: added priority column");
        } catch {
          /* already added */
        }
      }
      try {
        await prisma.$executeRawUnsafe(
          `CREATE UNIQUE INDEX IF NOT EXISTS "CleanerAssignment_cleanerProfileId_propertyId_key" ON "CleanerAssignment"("cleanerProfileId", "propertyId")`,
        );
        await prisma.$executeRawUnsafe(
          `CREATE INDEX IF NOT EXISTS "CleanerAssignment_cleanerProfileId_idx" ON "CleanerAssignment"("cleanerProfileId")`,
        );
      } catch {
        /* already exists */
      }
    }
  } catch (err) {
    console.error("CleanerAssignment migration failed:", err);
  }

  // RT-25.10 tick 1 — backfill Cleaner profiles for existing User
  // cleaners. For each User with role='cleaner', create one Cleaner
  // profile (name = username, phone = null, ownerUserId = the FIRST
  // property's owner). Then update each CleanerAssignment.cleanerProfileId.
  // Idempotent: skips users who already have a profile (matched by
  // ownerUserId + name + a corresponding cleaner-User username).
  try {
    const cleanerUsers = await prisma.$queryRawUnsafe<
      Array<{ id: number; username: string }>
    >(`SELECT id, username FROM "User" WHERE role = 'cleaner'`);

    for (const u of cleanerUsers) {
      // Find first property they're assigned to (by createdAt) so we
      // know which owner to attach the new profile to.
      const firstAssignment = await prisma.$queryRawUnsafe<
        Array<{ id: number; propertyId: number; cleanerProfileId: number | null }>
      >(
        `SELECT id, propertyId, cleanerProfileId FROM "CleanerAssignment"
         WHERE cleanerId = ? ORDER BY createdAt ASC LIMIT 1`,
        u.id,
      );
      if (firstAssignment.length === 0) continue;

      const property = await prisma.$queryRawUnsafe<
        Array<{ userId: number }>
      >(`SELECT userId FROM "Property" WHERE id = ?`, firstAssignment[0].propertyId);
      if (property.length === 0) continue;
      const ownerUserId = property[0].userId;

      // Look for an existing profile for this owner with this name.
      const existingProfile = await prisma.$queryRawUnsafe<
        Array<{ id: number }>
      >(
        `SELECT id FROM "Cleaner" WHERE ownerUserId = ? AND name = ? LIMIT 1`,
        ownerUserId,
        u.username,
      );

      let profileId: number;
      if (existingProfile.length > 0) {
        profileId = existingProfile[0].id;
      } else {
        await prisma.$executeRawUnsafe(
          `INSERT INTO "Cleaner" ("ownerUserId", "name", "phone") VALUES (?, ?, NULL)`,
          ownerUserId,
          u.username,
        );
        const inserted = await prisma.$queryRawUnsafe<Array<{ id: number }>>(
          `SELECT id FROM "Cleaner" WHERE ownerUserId = ? AND name = ? ORDER BY id DESC LIMIT 1`,
          ownerUserId,
          u.username,
        );
        profileId = inserted[0].id;
        console.log(
          `OK: backfilled Cleaner profile for user ${u.username} (id=${u.id}) → profile ${profileId}`,
        );
      }

      // Update every CleanerAssignment for this user that doesn't
      // already point at a profile.
      await prisma.$executeRawUnsafe(
        `UPDATE "CleanerAssignment" SET cleanerProfileId = ?
         WHERE cleanerId = ? AND cleanerProfileId IS NULL`,
        profileId,
        u.id,
      );
    }
  } catch (err) {
    console.error("Cleaner profile backfill failed:", err);
  }

  // PropertyManager table — owner grants management rights to other users
  const managerSchema = `
CREATE TABLE IF NOT EXISTS "PropertyManager" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "propertyId" INTEGER NOT NULL,
    "managerId" INTEGER NOT NULL,
    "grantedById" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PropertyManager_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PropertyManager_managerId_fkey" FOREIGN KEY ("managerId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PropertyManager_grantedById_fkey" FOREIGN KEY ("grantedById") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "PropertyManager_managerId_propertyId_key" ON "PropertyManager"("managerId", "propertyId");
CREATE INDEX IF NOT EXISTS "PropertyManager_propertyId_idx" ON "PropertyManager"("propertyId");
CREATE INDEX IF NOT EXISTS "PropertyManager_managerId_idx" ON "PropertyManager"("managerId");
`;

  const managerStatements = managerSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of managerStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // PropertyManagerInvite — invite tokens for granting manager access via link
  const inviteSchema = `
CREATE TABLE IF NOT EXISTS "PropertyManagerInvite" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "propertyId" INTEGER NOT NULL,
    "token" TEXT NOT NULL,
    "createdById" INTEGER NOT NULL,
    "acceptedById" INTEGER,
    "acceptedAt" DATETIME,
    "expiresAt" DATETIME NOT NULL,
    "revokedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PropertyManagerInvite_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PropertyManagerInvite_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PropertyManagerInvite_acceptedById_fkey" FOREIGN KEY ("acceptedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "PropertyManagerInvite_token_key" ON "PropertyManagerInvite"("token");
CREATE INDEX IF NOT EXISTS "PropertyManagerInvite_propertyId_idx" ON "PropertyManagerInvite"("propertyId");
CREATE INDEX IF NOT EXISTS "PropertyManagerInvite_token_idx" ON "PropertyManagerInvite"("token");
`;

  const inviteStatements = inviteSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of inviteStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // MessageTemplate table — guest pre/post-arrival templates per property
  const messageTemplateSchema = `
CREATE TABLE IF NOT EXISTS "MessageTemplate" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "propertyId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "subject" TEXT NOT NULL DEFAULT '',
    "body" TEXT NOT NULL,
    "sendOffsetDays" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME,
    CONSTRAINT "MessageTemplate_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "MessageTemplate_propertyId_idx" ON "MessageTemplate"("propertyId");
`;

  const messageTemplateStatements = messageTemplateSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of messageTemplateStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // CleaningRecord table — track cleaning status per property × date
  const cleaningRecordSchema = `
CREATE TABLE IF NOT EXISTS "CleaningRecord" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "propertyId" INTEGER NOT NULL,
    "date" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "doneAt" DATETIME,
    "doneByUserId" INTEGER,
    "notes" TEXT NOT NULL DEFAULT '',
    "photos" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME,
    CONSTRAINT "CleaningRecord_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "CleaningRecord_propertyId_date_key" ON "CleaningRecord"("propertyId", "date");
CREATE INDEX IF NOT EXISTS "CleaningRecord_propertyId_date_idx" ON "CleaningRecord"("propertyId", "date");
`;

  const cleaningRecordStatements = cleaningRecordSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of cleaningRecordStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // DateOverride table for manual open/close of calendar dates
  const dateOverrideSchema = `
CREATE TABLE IF NOT EXISTS "DateOverride" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "propertyId" INTEGER NOT NULL,
    "date" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DateOverride_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "DateOverride_propertyId_date_key" ON "DateOverride"("propertyId", "date");
`;

  const dateOverrideStatements = dateOverrideSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of dateOverrideStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // SiteSetting — global key/value config for admin panel
  const siteSettingSchema = `
CREATE TABLE IF NOT EXISTS "SiteSetting" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" DATETIME
);

CREATE UNIQUE INDEX IF NOT EXISTS "SiteSetting_key_key" ON "SiteSetting"("key");
`;

  const siteSettingStatements = siteSettingSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of siteSettingStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // OnboardingDraft — anonymous /onboard wizard state, claimed at signup
  const onboardingDraftSchema = `
CREATE TABLE IF NOT EXISTS "OnboardingDraft" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "sessionToken" TEXT NOT NULL,
    "propertyName" TEXT NOT NULL DEFAULT '',
    "links" TEXT NOT NULL DEFAULT '[]',
    "claimedByUserId" INTEGER,
    "claimedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME
);

CREATE UNIQUE INDEX IF NOT EXISTS "OnboardingDraft_sessionToken_key" ON "OnboardingDraft"("sessionToken");
`;

  const onboardingDraftStatements = onboardingDraftSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of onboardingDraftStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // ExtractionLog — one row per /api/extract POST for daily quota counting
  const extractionLogSchema = `
CREATE TABLE IF NOT EXISTS "ExtractionLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" INTEGER NOT NULL,
    "fileCount" INTEGER NOT NULL DEFAULT 0,
    "success" INTEGER NOT NULL DEFAULT 1,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "ExtractionLog_userId_createdAt_idx" ON "ExtractionLog"("userId", "createdAt");
`;

  const extractionLogStatements = extractionLogSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of extractionLogStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // BlogPost / BlogTag / BlogComment — RT-20.1 blog data model
  const blogSchema = `
CREATE TABLE IF NOT EXISTS "BlogPost" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "slug" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "title" TEXT NOT NULL,
    "excerpt" TEXT NOT NULL DEFAULT '',
    "body" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "authorId" INTEGER NOT NULL,
    "tagsJson" TEXT NOT NULL DEFAULT '[]',
    "ogImageUrl" TEXT,
    "translationGroupId" INTEGER,
    "publishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME,
    CONSTRAINT "BlogPost_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "BlogPost_slug_locale_key" ON "BlogPost"("slug", "locale");
CREATE INDEX IF NOT EXISTS "BlogPost_locale_status_publishedAt_idx" ON "BlogPost"("locale", "status", "publishedAt");
CREATE INDEX IF NOT EXISTS "BlogPost_authorId_idx" ON "BlogPost"("authorId");
CREATE INDEX IF NOT EXISTS "BlogPost_translationGroupId_idx" ON "BlogPost"("translationGroupId");

CREATE TABLE IF NOT EXISTS "BlogTag" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "slug" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS "BlogTag_slug_locale_key" ON "BlogTag"("slug", "locale");

CREATE TABLE IF NOT EXISTS "BlogComment" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "postId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'visible',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME,
    CONSTRAINT "BlogComment_postId_fkey" FOREIGN KEY ("postId") REFERENCES "BlogPost" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "BlogComment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "BlogComment_postId_createdAt_idx" ON "BlogComment"("postId", "createdAt");
CREATE INDEX IF NOT EXISTS "BlogComment_userId_idx" ON "BlogComment"("userId");
CREATE INDEX IF NOT EXISTS "BlogComment_status_createdAt_idx" ON "BlogComment"("status", "createdAt");
`;

  const blogStatements = blogSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of blogStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // SeoOverride — RT-18.3 per-page SEO overrides
  const seoOverrideSchema = `
CREATE TABLE IF NOT EXISTS "SeoOverride" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "path" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "title" TEXT,
    "description" TEXT,
    "ogImage" TEXT,
    "canonical" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME
);

CREATE UNIQUE INDEX IF NOT EXISTS "SeoOverride_path_locale_key" ON "SeoOverride"("path", "locale");
CREATE INDEX IF NOT EXISTS "SeoOverride_path_idx" ON "SeoOverride"("path");
`;

  const seoOverrideStatements = seoOverrideSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of seoOverrideStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // Seed default SiteSetting keys (idempotent — only inserts if missing)
  const siteSettingDefaults: Array<{ key: string; value: string }> = [
    { key: "signup_enabled", value: "true" },
    { key: "extraction_per_user_daily_limit", value: "20" },
    { key: "landing_announcement", value: "" },
    { key: "support_email", value: "" },
    // Site-wide SEO defaults — RT-18.3. Empty string = fall back to the
    // hard-coded copy in src/app/layout.tsx so a fresh install still
    // ships sensible metadata before an admin sets these.
    { key: "seo_default_title", value: "" },
    { key: "seo_default_description", value: "" },
    { key: "seo_default_og_image", value: "" },
  ];
  for (const { key, value } of siteSettingDefaults) {
    try {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "SiteSetting" ("key", "value") VALUES (?, ?) ON CONFLICT("key") DO NOTHING`,
        key,
        value,
      );
      console.log("OK: seed SiteSetting", key);
    } catch (err) {
      console.error("Seed failed for", key, err);
    }
  }

  // CalendarPlatform — RT-17.1 platform preset registry
  const platformSchema = `
CREATE TABLE IF NOT EXISTS "CalendarPlatform" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "slug" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT '#6B7280',
    "iconUrl" TEXT,
    "defaultBufferBefore" INTEGER NOT NULL DEFAULT 1,
    "defaultBufferAfter" INTEGER NOT NULL DEFAULT 1,
    "importInstructionsKey" TEXT,
    "exportInstructionsKey" TEXT,
    "isCustom" INTEGER NOT NULL DEFAULT 0,
    "enabled" INTEGER NOT NULL DEFAULT 1,
    "sortOrder" INTEGER NOT NULL DEFAULT 100,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME
);

CREATE UNIQUE INDEX IF NOT EXISTS "CalendarPlatform_slug_key" ON "CalendarPlatform"("slug");
`;

  const platformStatements = platformSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of platformStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // Seed the 12 baseline platform presets. Direct gets zero buffer
  // because manually-entered reservations carry their exact dates.
  // Insert is idempotent on slug so reruns don't clobber admin edits
  // — the first push wins, subsequent pushes only fill gaps.
  const platformPresets: Array<{
    slug: string;
    displayName: string;
    color: string;
    sortOrder: number;
    defaultBufferBefore?: number;
    defaultBufferAfter?: number;
  }> = [
    { slug: "airbnb",     displayName: "Airbnb",      color: "#FF385C", sortOrder: 10 },
    { slug: "booking",    displayName: "Booking.com", color: "#003580", sortOrder: 20 },
    { slug: "vrbo",       displayName: "Vrbo",        color: "#245ABC", sortOrder: 30 },
    { slug: "expedia",    displayName: "Expedia",     color: "#FFC72C", sortOrder: 40 },
    { slug: "hostaway",   displayName: "Hostaway",    color: "#2E5BFF", sortOrder: 50 },
    { slug: "lodgify",    displayName: "Lodgify",     color: "#00B5AD", sortOrder: 60 },
    { slug: "hospitable", displayName: "Hospitable",  color: "#1B5E20", sortOrder: 70 },
    { slug: "smoobu",     displayName: "Smoobu",      color: "#4A148C", sortOrder: 80 },
    { slug: "houfy",      displayName: "Houfy",       color: "#D84315", sortOrder: 90 },
    { slug: "plumguide",  displayName: "Plum Guide",  color: "#2E1065", sortOrder: 100 },
    { slug: "whimstay",   displayName: "Whimstay",    color: "#FF7043", sortOrder: 110 },
    { slug: "direct",     displayName: "Direct",      color: "#6B7280", sortOrder: 200, defaultBufferBefore: 0, defaultBufferAfter: 0 },
  ];

  for (const p of platformPresets) {
    try {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "CalendarPlatform"
          ("slug", "displayName", "color", "defaultBufferBefore", "defaultBufferAfter",
           "importInstructionsKey", "exportInstructionsKey", "isCustom", "enabled", "sortOrder")
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, ?)
         ON CONFLICT("slug") DO NOTHING`,
        p.slug,
        p.displayName,
        p.color,
        p.defaultBufferBefore ?? 1,
        p.defaultBufferAfter ?? 1,
        `platform.${p.slug}.import`,
        `platform.${p.slug}.export`,
        p.sortOrder,
      );
      console.log("OK: seed CalendarPlatform", p.slug);
    } catch (err) {
      console.error("Seed failed for CalendarPlatform", p.slug, err);
    }
  }

  // GuestFormTemplate / GuestFormSubmission — RT-25.2 pre-arrival guest forms
  const guestFormSchema = `
CREATE TABLE IF NOT EXISTS "GuestFormTemplate" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "propertyId" INTEGER NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "fields" TEXT NOT NULL DEFAULT '[]',
    "i18n" TEXT NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME,
    CONSTRAINT "GuestFormTemplate_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "GuestFormTemplate_propertyId_idx" ON "GuestFormTemplate"("propertyId");

CREATE TABLE IF NOT EXISTS "GuestFormSubmission" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "reservationId" INTEGER NOT NULL,
    "templateId" INTEGER NOT NULL,
    "shareToken" TEXT NOT NULL,
    "answers" TEXT NOT NULL DEFAULT '[]',
    "submittedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME,
    CONSTRAINT "GuestFormSubmission_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "Reservation" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GuestFormSubmission_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "GuestFormTemplate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "GuestFormSubmission_shareToken_key" ON "GuestFormSubmission"("shareToken");
CREATE INDEX IF NOT EXISTS "GuestFormSubmission_reservationId_idx" ON "GuestFormSubmission"("reservationId");
CREATE INDEX IF NOT EXISTS "GuestFormSubmission_templateId_idx" ON "GuestFormSubmission"("templateId");
`;

  const guestFormStatements = guestFormSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of guestFormStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // EmailCode — short-lived 6-digit codes for email-verified signup and
  // password reset. For signup the row also carries the pending
  // account's hashed password so no half-built User exists before the
  // address is confirmed; for reset it carries the target userId.
  const emailCodeSchema = `
CREATE TABLE IF NOT EXISTS "EmailCode" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "purpose" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "passwordHash" TEXT,
    "userId" INTEGER,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "EmailCode_email_purpose_idx" ON "EmailCode"("email", "purpose");
`;

  const emailCodeStatements = emailCodeSchema
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of emailCodeStatements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
      console.log("OK:", stmt.substring(0, 60) + "...");
    } catch {
      // Table/index already exists
    }
  }

  // Conversation memory for the assisted WhatsApp workflow. Only text and
  // structured metadata are stored; media is processed transiently elsewhere.
  const messagingSchema = `
CREATE TABLE IF NOT EXISTS "MessagingContact" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "userId" INTEGER NOT NULL,
  "channel" TEXT NOT NULL DEFAULT 'whatsapp',
  "externalId" TEXT NOT NULL,
  "displayName" TEXT NOT NULL DEFAULT '',
  "language" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME,
  CONSTRAINT "MessagingContact_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "MessagingContact_userId_channel_externalId_key" ON "MessagingContact"("userId", "channel", "externalId");
CREATE INDEX IF NOT EXISTS "MessagingContact_userId_displayName_idx" ON "MessagingContact"("userId", "displayName");

CREATE TABLE IF NOT EXISTS "Conversation" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "userId" INTEGER NOT NULL,
  "contactId" INTEGER NOT NULL,
  "channel" TEXT NOT NULL DEFAULT 'whatsapp',
  "status" TEXT NOT NULL DEFAULT 'active',
  "assignedToUserId" INTEGER,
  "assignmentReason" TEXT,
  "lastMessageAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME,
  CONSTRAINT "Conversation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Conversation_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "MessagingContact" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Conversation_assignedToUserId_fkey" FOREIGN KEY ("assignedToUserId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "Conversation_userId_channel_contactId_key" ON "Conversation"("userId", "channel", "contactId");
CREATE INDEX IF NOT EXISTS "Conversation_userId_status_lastMessageAt_idx" ON "Conversation"("userId", "status", "lastMessageAt");
CREATE INDEX IF NOT EXISTS "Conversation_assignedToUserId_status_idx" ON "Conversation"("assignedToUserId", "status");

CREATE TABLE IF NOT EXISTS "ConversationCase" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "conversationId" INTEGER NOT NULL,
  "reservationId" INTEGER,
  "propertyId" INTEGER,
  "type" TEXT NOT NULL DEFAULT 'unknown',
  "status" TEXT NOT NULL DEFAULT 'new',
  "priority" TEXT NOT NULL DEFAULT 'normal',
  "summary" TEXT NOT NULL DEFAULT '',
  "assignedToUserId" INTEGER,
  "resolution" TEXT,
  "closedAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME,
  CONSTRAINT "ConversationCase_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ConversationCase_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "Reservation" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "ConversationCase_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "ConversationCase_assignedToUserId_fkey" FOREIGN KEY ("assignedToUserId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "ConversationCase_conversationId_status_idx" ON "ConversationCase"("conversationId", "status");
CREATE INDEX IF NOT EXISTS "ConversationCase_reservationId_idx" ON "ConversationCase"("reservationId");
CREATE INDEX IF NOT EXISTS "ConversationCase_propertyId_idx" ON "ConversationCase"("propertyId");
CREATE INDEX IF NOT EXISTS "ConversationCase_assignedToUserId_status_idx" ON "ConversationCase"("assignedToUserId", "status");

CREATE TABLE IF NOT EXISTS "ConversationMessage" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "conversationId" INTEGER NOT NULL,
  "caseId" INTEGER,
  "providerMessageId" TEXT,
  "direction" TEXT NOT NULL,
  "authorType" TEXT NOT NULL,
  "messageType" TEXT NOT NULL DEFAULT 'text',
  "textContent" TEXT NOT NULL DEFAULT '',
  "language" TEXT,
  "interpretationConfidence" REAL,
  "processingStatus" TEXT NOT NULL DEFAULT 'completed',
  "requiresHumanReview" INTEGER NOT NULL DEFAULT 0,
  "replyToProviderMessageId" TEXT,
  "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ConversationMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ConversationMessage_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "ConversationCase" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ConversationMessage_conversationId_providerMessageId_key" ON "ConversationMessage"("conversationId", "providerMessageId");
CREATE INDEX IF NOT EXISTS "ConversationMessage_conversationId_occurredAt_idx" ON "ConversationMessage"("conversationId", "occurredAt");
CREATE INDEX IF NOT EXISTS "ConversationMessage_caseId_occurredAt_idx" ON "ConversationMessage"("caseId", "occurredAt");
`;

  for (const stmt of messagingSchema.split(";").map((s) => s.trim()).filter(Boolean)) {
    await prisma.$executeRawUnsafe(stmt);
  }

  // RentHome pricing agent — Phase 1. These tables are deliberately compact:
  // one DailyPrice row per property/date, reusable policies, shared market
  // events, and an audit row only after a platform mutation is attempted.
  const pricingSchema = `
CREATE TABLE IF NOT EXISTS "PricingPolicy" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "propertyId" INTEGER NOT NULL,
  "channel" TEXT NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'BOB',
  "floorMinor" INTEGER NOT NULL CHECK ("floorMinor" >= 0),
  "floorCurrency" TEXT NOT NULL DEFAULT 'BOB',
  "targetMinor" INTEGER NOT NULL CHECK ("targetMinor" >= 0),
  "baseOccupancy" INTEGER NOT NULL DEFAULT 2 CHECK ("baseOccupancy" >= 1),
  "extraGuestFrom" INTEGER NOT NULL DEFAULT 3 CHECK ("extraGuestFrom" > "baseOccupancy"),
  "extraGuestMarkupBps" INTEGER NOT NULL DEFAULT 2000 CHECK ("extraGuestMarkupBps" BETWEEN 0 AND 10000),
  "commissionBps" INTEGER NOT NULL DEFAULT 0 CHECK ("commissionBps" BETWEEN 0 AND 10000),
  "defaultMinNights" INTEGER NOT NULL DEFAULT 2 CHECK ("defaultMinNights" >= 1),
  "gapMinNights" INTEGER NOT NULL DEFAULT 1 CHECK ("gapMinNights" >= 1),
  "isActive" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PricingPolicy_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "PricingPolicy_propertyId_channel_key" ON "PricingPolicy"("propertyId", "channel");
CREATE INDEX IF NOT EXISTS "PricingPolicy_channel_isActive_idx" ON "PricingPolicy"("channel", "isActive");

CREATE TABLE IF NOT EXISTS "PropertyPricingProfile" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "propertyId" INTEGER NOT NULL,
  "building" TEXT NOT NULL DEFAULT '',
  "segment" TEXT NOT NULL DEFAULT 'standard',
  "balcony" TEXT NOT NULL DEFAULT 'unknown',
  "viewQuality" TEXT NOT NULL DEFAULT 'unknown',
  "airbnbHistoryStrength" TEXT NOT NULL DEFAULT 'unknown',
  "bookingHistoryStrength" TEXT NOT NULL DEFAULT 'unknown',
  "airbnbReviewCount" INTEGER NOT NULL DEFAULT 0,
  "bookingReviewCount" INTEGER NOT NULL DEFAULT 0,
  "airbnbRatingHundredths" INTEGER NOT NULL DEFAULT 0,
  "bookingRatingHundredths" INTEGER NOT NULL DEFAULT 0,
  "sellThroughAdjustmentBps" INTEGER NOT NULL DEFAULT 0,
  "interchangeableGroup" TEXT,
  "bookingFlexibleInventory" INTEGER NOT NULL DEFAULT 0,
  "bookingMaxSellableUnits" INTEGER NOT NULL DEFAULT 1,
  "notes" TEXT NOT NULL DEFAULT '',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PropertyPricingProfile_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PropertyPricingProfile_counts_check" CHECK (
    "airbnbReviewCount" >= 0 AND "bookingReviewCount" >= 0 AND "bookingMaxSellableUnits" >= 1
  ),
  CONSTRAINT "PropertyPricingProfile_adjustment_check" CHECK ("sellThroughAdjustmentBps" BETWEEN -5000 AND 5000)
);
CREATE UNIQUE INDEX IF NOT EXISTS "PropertyPricingProfile_propertyId_key" ON "PropertyPricingProfile"("propertyId");
CREATE INDEX IF NOT EXISTS "PropertyPricingProfile_building_idx" ON "PropertyPricingProfile"("building");
CREATE INDEX IF NOT EXISTS "PropertyPricingProfile_interchangeableGroup_idx" ON "PropertyPricingProfile"("interchangeableGroup");

CREATE TABLE IF NOT EXISTS "PricingChannelConnection" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "propertyId" INTEGER NOT NULL,
  "channel" TEXT NOT NULL,
  "externalListingId" TEXT NOT NULL DEFAULT '',
  "externalRoomId" TEXT,
  "externalRatePlanId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'unconfigured',
  "snapshotJson" TEXT NOT NULL DEFAULT '{}',
  "lastCollectedAt" DATETIME,
  "lastAppliedAt" DATETIME,
  "lastVerifiedAt" DATETIME,
  "lastError" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PricingChannelConnection_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "PricingChannelConnection_propertyId_channel_key" ON "PricingChannelConnection"("propertyId", "channel");
CREATE INDEX IF NOT EXISTS "PricingChannelConnection_channel_status_idx" ON "PricingChannelConnection"("channel", "status");

CREATE TABLE IF NOT EXISTS "ChannelPriceObservation" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "propertyId" INTEGER NOT NULL,
  "channel" TEXT NOT NULL,
  "date" TEXT NOT NULL,
  "priceMinor" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "minNights" INTEGER NOT NULL DEFAULT 2,
  "promotionBps" INTEGER NOT NULL DEFAULT 0,
  "availableUnits" INTEGER NOT NULL DEFAULT 1,
  "observedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ChannelPriceObservation_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ChannelPriceObservation_values_check" CHECK ("priceMinor" >= 0 AND "minNights" >= 1 AND "availableUnits" >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "ChannelPriceObservation_propertyId_channel_date_key" ON "ChannelPriceObservation"("propertyId", "channel", "date");
CREATE INDEX IF NOT EXISTS "ChannelPriceObservation_channel_date_idx" ON "ChannelPriceObservation"("channel", "date");

CREATE TABLE IF NOT EXISTS "PricingAutomationRun" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "slotKey" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "runType" TEXT NOT NULL DEFAULT 'dynamic',
  "status" TEXT NOT NULL DEFAULT 'queued',
  "workerId" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "propertyCount" INTEGER NOT NULL DEFAULT 0,
  "plannedChanges" INTEGER NOT NULL DEFAULT 0,
  "appliedChanges" INTEGER NOT NULL DEFAULT 0,
  "verifiedChanges" INTEGER NOT NULL DEFAULT 0,
  "scheduledAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "claimedAt" DATETIME,
  "completedAt" DATETIME,
  "lastHeartbeatAt" DATETIME,
  "errorCode" TEXT,
  "errorMessage" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "PricingAutomationRun_slotKey_channel_runType_key" ON "PricingAutomationRun"("slotKey", "channel", "runType");
CREATE INDEX IF NOT EXISTS "PricingAutomationRun_status_scheduledAt_idx" ON "PricingAutomationRun"("status", "scheduledAt");
CREATE INDEX IF NOT EXISTS "PricingAutomationRun_channel_createdAt_idx" ON "PricingAutomationRun"("channel", "createdAt");

CREATE TABLE IF NOT EXISTS "DailyPrice" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "propertyId" INTEGER NOT NULL,
  "date" TEXT NOT NULL,
  "directBobMinor" INTEGER,
  "airbnbUsdMinor" INTEGER,
  "bookingUsdMinor" INTEGER,
  "floorBobMinor" INTEGER NOT NULL CHECK ("floorBobMinor" >= 0),
  "status" TEXT NOT NULL DEFAULT 'draft',
  "reasonSummary" TEXT NOT NULL DEFAULT '',
  "calculatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DailyPrice_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "DailyPrice_date_check" CHECK (length("date") = 10),
  CONSTRAINT "DailyPrice_prices_check" CHECK (
    ("directBobMinor" IS NULL OR "directBobMinor" >= 0) AND
    ("airbnbUsdMinor" IS NULL OR "airbnbUsdMinor" >= 0) AND
    ("bookingUsdMinor" IS NULL OR "bookingUsdMinor" >= 0)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS "DailyPrice_propertyId_date_key" ON "DailyPrice"("propertyId", "date");
CREATE INDEX IF NOT EXISTS "DailyPrice_date_status_idx" ON "DailyPrice"("date", "status");

CREATE TABLE IF NOT EXISTS "PromotionPolicy" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "propertyId" INTEGER NOT NULL,
  "channel" TEXT NOT NULL,
  "promotionType" TEXT NOT NULL,
  "enabled" INTEGER NOT NULL DEFAULT 0,
  "discountBps" INTEGER NOT NULL DEFAULT 0 CHECK ("discountBps" BETWEEN 0 AND 10000),
  "stackable" INTEGER NOT NULL DEFAULT 0,
  "minNights" INTEGER NOT NULL DEFAULT 1 CHECK ("minNights" >= 1),
  "minLeadDays" INTEGER,
  "maxLeadDays" INTEGER,
  "netFloorMinor" INTEGER NOT NULL CHECK ("netFloorMinor" >= 0),
  "netFloorCurrency" TEXT NOT NULL DEFAULT 'BOB',
  "requiresReviewBps" INTEGER NOT NULL DEFAULT 2000 CHECK ("requiresReviewBps" BETWEEN 0 AND 10000),
  "source" TEXT NOT NULL DEFAULT 'manual',
  "lastSyncedAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PromotionPolicy_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PromotionPolicy_lead_days_check" CHECK (
    ("minLeadDays" IS NULL OR "minLeadDays" >= 0) AND
    ("maxLeadDays" IS NULL OR "maxLeadDays" >= 0) AND
    ("minLeadDays" IS NULL OR "maxLeadDays" IS NULL OR "minLeadDays" <= "maxLeadDays")
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS "PromotionPolicy_propertyId_channel_promotionType_key" ON "PromotionPolicy"("propertyId", "channel", "promotionType");
CREATE INDEX IF NOT EXISTS "PromotionPolicy_channel_enabled_idx" ON "PromotionPolicy"("channel", "enabled");

CREATE TABLE IF NOT EXISTS "MarketEvent" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "name" TEXT NOT NULL,
  "city" TEXT NOT NULL DEFAULT 'Santa Cruz de la Sierra',
  "eventType" TEXT NOT NULL,
  "startsOn" TEXT NOT NULL,
  "endsOn" TEXT NOT NULL,
  "impactBps" INTEGER NOT NULL DEFAULT 0,
  "confidenceBps" INTEGER NOT NULL DEFAULT 5000 CHECK ("confidenceBps" BETWEEN 0 AND 10000),
  "status" TEXT NOT NULL DEFAULT 'candidate',
  "sourceName" TEXT NOT NULL DEFAULT '',
  "sourceUrl" TEXT,
  "lastVerifiedAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MarketEvent_dates_check" CHECK (length("startsOn") = 10 AND length("endsOn") = 10 AND "startsOn" <= "endsOn")
);
CREATE INDEX IF NOT EXISTS "MarketEvent_startsOn_endsOn_idx" ON "MarketEvent"("startsOn", "endsOn");
CREATE INDEX IF NOT EXISTS "MarketEvent_city_status_idx" ON "MarketEvent"("city", "status");

CREATE TABLE IF NOT EXISTS "PricingChange" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "propertyId" INTEGER NOT NULL,
  "channel" TEXT NOT NULL,
  "changeType" TEXT NOT NULL DEFAULT 'nightly_price',
  "startsOn" TEXT NOT NULL,
  "endsOn" TEXT NOT NULL,
  "previousMinor" INTEGER,
  "newMinor" INTEGER,
  "currency" TEXT NOT NULL DEFAULT 'BOB',
  "previousValue" TEXT,
  "newValue" TEXT,
  "reasonCode" TEXT NOT NULL,
  "reason" TEXT NOT NULL DEFAULT '',
  "executionStatus" TEXT NOT NULL DEFAULT 'applied',
  "verificationStatus" TEXT NOT NULL DEFAULT 'pending',
  "appliedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "verifiedAt" DATETIME,
  "externalReference" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PricingChange_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PricingChange_dates_check" CHECK (length("startsOn") = 10 AND length("endsOn") = 10 AND "startsOn" <= "endsOn"),
  CONSTRAINT "PricingChange_values_check" CHECK (
    ("previousMinor" IS NULL OR "previousMinor" >= 0) AND
    ("newMinor" IS NULL OR "newMinor" >= 0) AND
    ("newMinor" IS NOT NULL OR "newValue" IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS "PricingChange_propertyId_startsOn_endsOn_idx" ON "PricingChange"("propertyId", "startsOn", "endsOn");
CREATE INDEX IF NOT EXISTS "PricingChange_channel_executionStatus_appliedAt_idx" ON "PricingChange"("channel", "executionStatus", "appliedAt");

CREATE TABLE IF NOT EXISTS "PricingDecision" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "propertyId" INTEGER NOT NULL,
  "channel" TEXT NOT NULL,
  "stayDate" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'proposed',
  "previousMinor" INTEGER,
  "recommendedMinor" INTEGER NOT NULL,
  "appliedMinor" INTEGER,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "floorMinor" INTEGER NOT NULL,
  "floorCurrency" TEXT NOT NULL DEFAULT 'BOB',
  "promotionBps" INTEGER NOT NULL DEFAULT 0,
  "commissionBps" INTEGER NOT NULL DEFAULT 0,
  "minNights" INTEGER NOT NULL DEFAULT 2,
  "availableRatioBps" INTEGER NOT NULL DEFAULT 0,
  "leadDays" INTEGER NOT NULL DEFAULT 0,
  "eventImpactBps" INTEGER NOT NULL DEFAULT 0,
  "learningAdjustmentBps" INTEGER NOT NULL DEFAULT 0,
  "reasonSummary" TEXT NOT NULL DEFAULT '',
  "modelVersion" TEXT NOT NULL DEFAULT 'pricing-feedback-v1',
  "source" TEXT NOT NULL DEFAULT 'engine',
  "calculatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "appliedAt" DATETIME,
  "supersededAt" DATETIME,
  CONSTRAINT "PricingDecision_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PricingDecision_date_check" CHECK (length("stayDate") = 10),
  CONSTRAINT "PricingDecision_values_check" CHECK (
    "recommendedMinor" >= 0 AND "floorMinor" >= 0 AND "minNights" >= 1 AND
    "promotionBps" BETWEEN 0 AND 9999 AND "commissionBps" BETWEEN 0 AND 9999
  )
);
CREATE INDEX IF NOT EXISTS "PricingDecision_propertyId_channel_stayDate_calculatedAt_idx" ON "PricingDecision"("propertyId", "channel", "stayDate", "calculatedAt");
CREATE INDEX IF NOT EXISTS "PricingDecision_status_calculatedAt_idx" ON "PricingDecision"("status", "calculatedAt");

CREATE TABLE IF NOT EXISTS "PricingExposure" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "propertyId" INTEGER NOT NULL,
  "channel" TEXT NOT NULL,
  "stayDate" TEXT NOT NULL,
  "priceMinor" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "promotionBps" INTEGER NOT NULL DEFAULT 0,
  "minNights" INTEGER NOT NULL DEFAULT 2,
  "availableUnits" INTEGER NOT NULL DEFAULT 1,
  "decisionId" INTEGER,
  "source" TEXT NOT NULL DEFAULT 'platform_snapshot',
  "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastObservedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "endedAt" DATETIME,
  "observationCount" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "PricingExposure_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PricingExposure_decisionId_fkey" FOREIGN KEY ("decisionId") REFERENCES "PricingDecision" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "PricingExposure_date_check" CHECK (length("stayDate") = 10),
  CONSTRAINT "PricingExposure_values_check" CHECK ("priceMinor" >= 0 AND "minNights" >= 1 AND "availableUnits" >= 0 AND "observationCount" >= 1)
);
CREATE INDEX IF NOT EXISTS "PricingExposure_propertyId_channel_stayDate_endedAt_idx" ON "PricingExposure"("propertyId", "channel", "stayDate", "endedAt");
CREATE INDEX IF NOT EXISTS "PricingExposure_channel_stayDate_idx" ON "PricingExposure"("channel", "stayDate");

CREATE TABLE IF NOT EXISTS "PricingOutcome" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "reservationId" INTEGER NOT NULL,
  "propertyId" INTEGER NOT NULL,
  "channel" TEXT NOT NULL,
  "decisionId" INTEGER,
  "exposureId" INTEGER,
  "outcomeType" TEXT NOT NULL DEFAULT 'booked',
  "bookedAt" DATETIME NOT NULL,
  "checkIn" DATETIME NOT NULL,
  "checkOut" DATETIME NOT NULL,
  "nights" INTEGER NOT NULL,
  "durationBand" TEXT NOT NULL,
  "totalMinor" INTEGER,
  "nightlyMinor" INTEGER,
  "currency" TEXT NOT NULL DEFAULT 'BOB',
  "leadDays" INTEGER NOT NULL DEFAULT 0,
  "attributionQuality" TEXT NOT NULL DEFAULT 'unattributed',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PricingOutcome_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "Reservation" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PricingOutcome_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PricingOutcome_decisionId_fkey" FOREIGN KEY ("decisionId") REFERENCES "PricingDecision" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "PricingOutcome_exposureId_fkey" FOREIGN KEY ("exposureId") REFERENCES "PricingExposure" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "PricingOutcome_values_check" CHECK ("nights" >= 1 AND ("totalMinor" IS NULL OR "totalMinor" >= 0) AND ("nightlyMinor" IS NULL OR "nightlyMinor" >= 0))
);
CREATE UNIQUE INDEX IF NOT EXISTS "PricingOutcome_reservationId_key" ON "PricingOutcome"("reservationId");
CREATE INDEX IF NOT EXISTS "PricingOutcome_propertyId_channel_bookedAt_idx" ON "PricingOutcome"("propertyId", "channel", "bookedAt");
CREATE INDEX IF NOT EXISTS "PricingOutcome_channel_durationBand_bookedAt_idx" ON "PricingOutcome"("channel", "durationBand", "bookedAt");

CREATE TABLE IF NOT EXISTS "PricingCalibration" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "propertyId" INTEGER NOT NULL,
  "channel" TEXT NOT NULL,
  "durationBand" TEXT NOT NULL DEFAULT 'all',
  "exposureNights" INTEGER NOT NULL DEFAULT 0,
  "bookedNights" INTEGER NOT NULL DEFAULT 0,
  "bookingCount" INTEGER NOT NULL DEFAULT 0,
  "sellThroughBps" INTEGER NOT NULL DEFAULT 0,
  "peerSellThroughBps" INTEGER NOT NULL DEFAULT 0,
  "adjustmentBps" INTEGER NOT NULL DEFAULT 0,
  "confidenceBps" INTEGER NOT NULL DEFAULT 0,
  "averageAdrMinor" INTEGER,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "dataFrom" TEXT NOT NULL,
  "dataUntil" TEXT NOT NULL,
  "calculatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PricingCalibration_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PricingCalibration_dates_check" CHECK (length("dataFrom") = 10 AND length("dataUntil") = 10 AND "dataFrom" <= "dataUntil"),
  CONSTRAINT "PricingCalibration_values_check" CHECK (
    "exposureNights" >= 0 AND "bookedNights" >= 0 AND "bookingCount" >= 0 AND
    "sellThroughBps" BETWEEN 0 AND 10000 AND "peerSellThroughBps" BETWEEN 0 AND 10000 AND
    "adjustmentBps" BETWEEN -5000 AND 5000 AND "confidenceBps" BETWEEN 0 AND 10000
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS "PricingCalibration_propertyId_channel_durationBand_key" ON "PricingCalibration"("propertyId", "channel", "durationBand");
CREATE INDEX IF NOT EXISTS "PricingCalibration_channel_durationBand_calculatedAt_idx" ON "PricingCalibration"("channel", "durationBand", "calculatedAt");

CREATE TABLE IF NOT EXISTS "ChannelPerformanceMetric" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "propertyId" INTEGER NOT NULL,
  "channel" TEXT NOT NULL,
  "metric" TEXT NOT NULL,
  "periodStart" TEXT NOT NULL,
  "periodEnd" TEXT NOT NULL,
  "dimensionKey" TEXT NOT NULL DEFAULT 'all',
  "valueScaled" INTEGER NOT NULL,
  "scale" INTEGER NOT NULL DEFAULT 1,
  "currency" TEXT,
  "source" TEXT NOT NULL DEFAULT 'platform',
  "collectedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ChannelPerformanceMetric_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ChannelPerformanceMetric_dates_check" CHECK (length("periodStart") = 10 AND length("periodEnd") = 10 AND "periodStart" <= "periodEnd"),
  CONSTRAINT "ChannelPerformanceMetric_scale_check" CHECK ("scale" >= 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS "ChannelPerformanceMetric_propertyId_channel_metric_periodStart_periodEnd_dimensionKey_source_key" ON "ChannelPerformanceMetric"("propertyId", "channel", "metric", "periodStart", "periodEnd", "dimensionKey", "source");
CREATE INDEX IF NOT EXISTS "ChannelPerformanceMetric_channel_metric_periodEnd_idx" ON "ChannelPerformanceMetric"("channel", "metric", "periodEnd");
`;

  for (const stmt of pricingSchema.split(";").map((s) => s.trim()).filter(Boolean)) {
    await prisma.$executeRawUnsafe(stmt);
  }

  const promotionColumns = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    `PRAGMA table_info("PromotionPolicy")`,
  );
  if (!promotionColumns.some((column) => column.name === "source")) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "PromotionPolicy" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'manual'`);
  }
  if (!promotionColumns.some((column) => column.name === "lastSyncedAt")) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "PromotionPolicy" ADD COLUMN "lastSyncedAt" DATETIME`);
  }
  const profileColumns = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    `PRAGMA table_info("PropertyPricingProfile")`,
  );
  if (!profileColumns.some((column) => column.name === "airbnbRatingHundredths")) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "PropertyPricingProfile" ADD COLUMN "airbnbRatingHundredths" INTEGER NOT NULL DEFAULT 0`);
  }
  if (!profileColumns.some((column) => column.name === "bookingRatingHundredths")) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "PropertyPricingProfile" ADD COLUMN "bookingRatingHundredths" INTEGER NOT NULL DEFAULT 0`);
  }

  // Booking can keep its safety floor in BOB while its calendar price remains
  // in USD. Pricing policies no longer have an artificial ceiling or maximum
  // discount: the protected net floor is the sole monetary guardrail.
  const pricingPolicyColumns = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    `PRAGMA table_info("PricingPolicy")`,
  );
  const pricingPolicySqlRows = await prisma.$queryRawUnsafe<Array<{ sql: string }>>(
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'PricingPolicy'`,
  );
  const needsPricingPolicyRebuild =
    !pricingPolicyColumns.some((column) => column.name === "floorCurrency") ||
    pricingPolicyColumns.some((column) => column.name === "ceilingMinor") ||
    pricingPolicyColumns.some((column) => column.name === "maxDiscountBps") ||
    (pricingPolicySqlRows[0]?.sql || "").includes('"targetMinor" >= "floorMinor"');

  if (needsPricingPolicyRebuild) {
    const hadFloorCurrency = pricingPolicyColumns.some((column) => column.name === "floorCurrency");
    await prisma.$executeRawUnsafe(`ALTER TABLE "PricingPolicy" RENAME TO "PricingPolicy_legacy"`);
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "PricingPolicy" (
        "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
        "propertyId" INTEGER NOT NULL,
        "channel" TEXT NOT NULL,
        "currency" TEXT NOT NULL DEFAULT 'BOB',
        "floorMinor" INTEGER NOT NULL CHECK ("floorMinor" >= 0),
        "floorCurrency" TEXT NOT NULL DEFAULT 'BOB',
        "targetMinor" INTEGER NOT NULL CHECK ("targetMinor" >= 0),
        "baseOccupancy" INTEGER NOT NULL DEFAULT 2 CHECK ("baseOccupancy" >= 1),
        "extraGuestFrom" INTEGER NOT NULL DEFAULT 3 CHECK ("extraGuestFrom" > "baseOccupancy"),
        "extraGuestMarkupBps" INTEGER NOT NULL DEFAULT 2000 CHECK ("extraGuestMarkupBps" BETWEEN 0 AND 10000),
        "commissionBps" INTEGER NOT NULL DEFAULT 0 CHECK ("commissionBps" BETWEEN 0 AND 10000),
        "defaultMinNights" INTEGER NOT NULL DEFAULT 2 CHECK ("defaultMinNights" >= 1),
        "gapMinNights" INTEGER NOT NULL DEFAULT 1 CHECK ("gapMinNights" >= 1),
        "isActive" INTEGER NOT NULL DEFAULT 1,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "PricingPolicy_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE
      )
    `);
    await prisma.$executeRawUnsafe(`
      INSERT INTO "PricingPolicy" (
        "id", "propertyId", "channel", "currency", "floorMinor", "floorCurrency",
        "targetMinor", "baseOccupancy", "extraGuestFrom",
        "extraGuestMarkupBps", "commissionBps",
        "defaultMinNights", "gapMinNights", "isActive", "createdAt", "updatedAt"
      )
      SELECT
        "id", "propertyId", "channel", "currency", "floorMinor",
        ${hadFloorCurrency ? '"floorCurrency"' : '"currency"'},
        "targetMinor", "baseOccupancy", "extraGuestFrom",
        "extraGuestMarkupBps", "commissionBps",
        "defaultMinNights", "gapMinNights", "isActive", "createdAt", "updatedAt"
      FROM "PricingPolicy_legacy"
    `);
    await prisma.$executeRawUnsafe(`DROP TABLE "PricingPolicy_legacy"`);
    await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX "PricingPolicy_propertyId_channel_key" ON "PricingPolicy"("propertyId", "channel")`);
    await prisma.$executeRawUnsafe(`CREATE INDEX "PricingPolicy_channel_isActive_idx" ON "PricingPolicy"("channel", "isActive")`);
  }

  const turnoverColumns = await prisma.$queryRawUnsafe<Array<{ name: string; notnull: number }>>('PRAGMA table_info("CleaningTurnover")');
  if (turnoverColumns.some((column) => (column.name === "checkoutAt" || column.name === "checkoutBy") && column.notnull)) {
    await prisma.$transaction(async (db) => {
      await db.$executeRawUnsafe('ALTER TABLE "CleaningTurnover" RENAME TO "CleaningTurnover_required_checkout"');
      await db.$executeRawUnsafe(
        'CREATE TABLE "CleaningTurnover" ("propertyId" INTEGER NOT NULL REFERENCES "Property"("id") ON DELETE CASCADE, "date" TEXT NOT NULL, "checkoutAt" DATETIME, "checkoutBy" INTEGER, "readyAt" DATETIME, "readyBy" INTEGER, PRIMARY KEY ("propertyId", "date"))',
      );
      await db.$executeRawUnsafe(
        'INSERT INTO "CleaningTurnover" ("propertyId", "date", "checkoutAt", "checkoutBy", "readyAt", "readyBy") SELECT "propertyId", "date", "checkoutAt", "checkoutBy", "readyAt", "readyBy" FROM "CleaningTurnover_required_checkout"',
      );
      await db.$executeRawUnsafe('DROP TABLE "CleaningTurnover_required_checkout"');
    });
  }

  const reservationTimes = await prisma.$queryRawUnsafe<Array<{ name: string }>>('PRAGMA table_info("Reservation")');
  if (!reservationTimes.some((column) => column.name === "expectedCheckInTime")) {
    await prisma.$executeRawUnsafe('ALTER TABLE "Reservation" ADD COLUMN "expectedCheckInTime" TEXT');
  }
  if (!reservationTimes.some((column) => column.name === "expectedCheckOutTime")) {
    await prisma.$executeRawUnsafe('ALTER TABLE "Reservation" ADD COLUMN "expectedCheckOutTime" TEXT');
  }
  if (!reservationTimes.some((column) => column.name === "arrivalAsap")) {
    await prisma.$executeRawUnsafe('ALTER TABLE "Reservation" ADD COLUMN "arrivalAsap" BOOLEAN NOT NULL DEFAULT false');
  }
  const calendarStayTimes = await prisma.$queryRawUnsafe<Array<{ name: string }>>('PRAGMA table_info("CalendarStaySchedule")');
  if (!calendarStayTimes.some((column) => column.name === "arrivalAsap")) {
    await prisma.$executeRawUnsafe('ALTER TABLE "CalendarStaySchedule" ADD COLUMN "arrivalAsap" BOOLEAN');
  }
  const cleanerColumns = await prisma.$queryRawUnsafe<Array<{ name: string }>>('PRAGMA table_info("Cleaner")');
  if (!cleanerColumns.some((column) => column.name === "normalizedName")) {
    await prisma.$executeRawUnsafe('ALTER TABLE "Cleaner" ADD COLUMN "normalizedName" TEXT');
  }
  await prisma.$executeRawUnsafe('CREATE UNIQUE INDEX IF NOT EXISTS "Cleaner_ownerUserId_normalizedName_key" ON "Cleaner"("ownerUserId", "normalizedName")');
  if (Number.isSafeInteger(ownerUserId) && ownerUserId > 0 &&
    await prisma.user.findUnique({ where: { id: ownerUserId }, select: { id: true } })) {
    const profiles = await prisma.cleaner.findMany({ where: { ownerUserId }, orderBy: { id: "asc" } });
    const existingKeys = new Set(profiles.map((profile) => profile.normalizedName).filter(Boolean));
    for (const profile of profiles) {
      if (profile.normalizedName) continue;
      const normalizedName = cleaningPersonKey(profile.name);
      if (!normalizedName || existingKeys.has(normalizedName)) continue;
      await prisma.cleaner.update({ where: { id: profile.id }, data: { normalizedName } });
      existingKeys.add(normalizedName);
    }
    for (const name of initialCleaningPeople) {
      const normalizedName = cleaningPersonKey(name);
      await prisma.cleaner.upsert({ where: { ownerUserId_normalizedName: { ownerUserId, normalizedName } },
        create: { ownerUserId, normalizedName, name }, update: {} });
    }
  }

  if (Number.isSafeInteger(ownerUserId) && ownerUserId > 0) {
    const parkingSpaces = [
      { anchor: "Sky Elite 331", name: "Sky Elite Parqueo 31", financialOperator: "deysi", monthlyRentMinor: 46_000 },
      { anchor: "Luxe Suites 113", name: "Luxe Suites Parqueo 3", financialOperator: "milton", monthlyRentMinor: 30_000 },
    ];
    await prisma.$transaction(async (db) => {
      const inventory = await db.property.findMany({
        where: { userId: ownerUserId, name: { in: parkingSpaces.flatMap(({ anchor, name }) => [anchor, name]) } },
        select: { name: true, financialModel: true },
      });
      if (!parkingSpaces.every(({ anchor }) => inventory.some(({ name }) => name === anchor))) return;

      for (const { name, financialOperator, monthlyRentMinor } of parkingSpaces) {
        const existing = inventory.find((property) => property.name === name);
        if (!existing) {
          await db.property.create({
            data: { userId: ownerUserId, name, financialOperator, monthlyRentMinor, financialModel: "parking", cleaningEnabled: false, minNights: 1 },
          });
        } else if (existing.financialModel !== "parking") {
          throw new Error(`Ya existe otra unidad llamada ${name}.`);
        }
      }
    });
  }

  const pricingStrategy = await prisma.appSettings.findUnique({
    where: { key: PRICING_STRATEGY_SETTINGS_KEY },
  });
  if (!pricingStrategy) {
    await prisma.appSettings.create({
      data: {
        key: PRICING_STRATEGY_SETTINGS_KEY,
        value: JSON.stringify(DEFAULT_PRICING_STRATEGY),
      },
    });
  }

  console.log(`\nSchema pushed to ${config.label} successfully!`);
}

main()
  .catch((error) => {
    console.error(error);
    // Deployment runs this script under `set -e`. A schema/backfill failure
    // must stop the release instead of restarting the app against a partial
    // database shape and surfacing production 500s.
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
