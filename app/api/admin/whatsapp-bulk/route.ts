import { timingSafeEqual } from "node:crypto";
import { Filter, MongoServerError, ObjectId } from "mongodb";
import { waitUntil } from "@vercel/functions";
import { NextRequest, NextResponse } from "next/server";
import { Registration, sendWhatsAppForBulk } from "@/lib/invitation-delivery";
import { normalizeInvitationIds } from "@/lib/invitation-pdf";
import { getDatabase } from "@/lib/mongodb";

export const runtime = "nodejs";
export const maxDuration = 120;

const BULK_RUN_ID = "nsicon-2026-whatsapp-invitation-category-v2";

type BulkItem = {
  _id: string;
  run_id: string;
  registration_id: ObjectId | string;
  status: "queued" | "processing" | "accepted" | "partial" | "failed" | "unknown";
  created_at: Date;
  sent?: number;
  total?: number;
};

type ExistingJob = {
  registration_id: ObjectId | string;
  status?: string;
  whatsapp_status?: string;
  whatsapp?: { sent?: number; total?: number };
};

function hasValidToken(received: string | null, expected: string) {
  if (!received) return false;
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function authorize(request: NextRequest) {
  const token = process.env.AISENSY_BULK_SEND_TOKEN;
  if (!token) return NextResponse.json({ error: "Bulk WhatsApp sending is not configured." }, { status: 503 });
  if (!hasValidToken(request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || null, token)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  return null;
}

function validIndianPhone(value: string) {
  const digits = value.replace(/\D/g, "");
  return digits.length === 10 || (digits.length === 12 && digits.startsWith("91"));
}

async function drainQueuedItems(runId: string, origin: string, concurrency: number, maxItems = Number.POSITIVE_INFINITY) {
  const database = await getDatabase();
  const items = database.collection<BulkItem>("nsicon_whatsapp_bulk_deliveries");
  const registrations = database.collection<Registration>("nsicon_invitations");
  let processed = 0;

  const processNext = async () => {
    if (processed >= maxItems) return false;
    const item = await items.findOneAndUpdate(
      { run_id: runId, status: "queued" },
      { $set: { status: "processing", started_at: new Date() }, $inc: { attempts: 1 } },
      { sort: { created_at: 1 }, returnDocument: "after" },
    );
    if (!item) return false;
    processed += 1;

    try {
      const registration = await registrations.findOne({ _id: item.registration_id })
        ?? await registrations.findOne({ _id: String(item.registration_id) } as Filter<Registration>);
      if (!registration) {
        await items.updateOne({ _id: item._id }, { $set: { status: "failed", sent: 0, total: 0, finished_at: new Date(), failure_reason: "registration_not_found" } });
        return true;
      }

      const normalizedRegistration = { ...registration, selected_events: normalizeInvitationIds(registration) };
      if (!normalizedRegistration.selected_events.length || !validIndianPhone(normalizedRegistration.whatsapp_number)) {
        await items.updateOne({ _id: item._id }, { $set: { status: "failed", sent: 0, total: normalizedRegistration.selected_events.length, finished_at: new Date(), failure_reason: "registration_data_invalid" } });
        return true;
      }

      const result = await sendWhatsAppForBulk(normalizedRegistration, origin);
      const status = result.sent === result.total ? "accepted" : result.sent > 0 ? "partial" : "failed";
      await items.updateOne({ _id: item._id }, {
        $set: {
          status,
          sent: result.sent,
          total: result.total,
          finished_at: new Date(),
          ...(result.errors.length ? { failure_reason: "provider_or_media_failure" } : {}),
        },
      });
      return true;
    } catch (error) {
      await items.updateOne({ _id: item._id }, {
        $set: {
          status: "unknown",
          finished_at: new Date(),
          failure_reason: error instanceof MongoServerError ? `mongo_${error.code}` : "delivery_error",
        },
      });
      console.error(JSON.stringify({ service: "invitation-delivery", event: "whatsapp_bulk_item_failed", timestamp: new Date().toISOString(), errorName: error instanceof Error ? error.name : "UnknownError" }));
      return true;
    }
  };

  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (await processNext()) { /* claim the next item atomically */ }
  }));
}

export async function POST(request: NextRequest) {
  const authError = authorize(request);
  if (authError) return authError;

  try {
    const database = await getDatabase();
    const registrations = await database.collection<Registration>("nsicon_invitations").find({}).toArray();
    const priorJobs = await database.collection<ExistingJob>("nsicon_delivery_jobs")
      .find({}, { projection: { registration_id: 1, status: 1, whatsapp_status: 1, whatsapp: 1 } }).toArray();
    const jobsByRegistration = new Map<string, ExistingJob[]>();
    for (const job of priorJobs) {
      const id = String(job.registration_id);
      const list = jobsByRegistration.get(id) || [];
      list.push(job);
      jobsByRegistration.set(id, list);
    }

    const items = database.collection<BulkItem>("nsicon_whatsapp_bulk_deliveries");
    const counts = { eligibleQueued: 0, skippedInvalidPhone: 0, skippedNoEvents: 0, skippedActiveJob: 0, includedPriorAttempt: 0, alreadyTracked: 0 };
    for (const registration of registrations) {
      const eventIds = normalizeInvitationIds(registration);
      if (!eventIds.length) { counts.skippedNoEvents += 1; continue; }
      if (!validIndianPhone(registration.whatsapp_number || "")) { counts.skippedInvalidPhone += 1; continue; }
      const oldJobs = jobsByRegistration.get(String(registration._id)) || [];
      if (oldJobs.some((job) => job.status === "queued" || job.status === "processing")) {
        counts.skippedActiveJob += 1;
        continue;
      }
      if (oldJobs.some((job) => job.whatsapp_status || job.whatsapp)) counts.includedPriorAttempt += 1;

      const itemId = `${BULK_RUN_ID}:${String(registration._id)}`;
      try {
        await items.insertOne({
          _id: itemId,
          run_id: BULK_RUN_ID,
          registration_id: registration._id,
          status: "queued",
          created_at: new Date(),
        });
        counts.eligibleQueued += 1;
      } catch (error) {
        if (error instanceof MongoServerError && error.code === 11000) counts.alreadyTracked += 1;
        else throw error;
      }
    }

    // Send one registration first. Only continue the bulk if AiSensy accepts its selected event messages.
    const firstQueuedItem = await items.findOne({ run_id: BULK_RUN_ID, status: "queued" }, { sort: { created_at: 1 } });
    await drainQueuedItems(BULK_RUN_ID, process.env.NEXTAUTH_URL || request.nextUrl.origin, 1, 1);
    const firstItem = firstQueuedItem ? await items.findOne({ _id: firstQueuedItem._id }) : null;
    const firstSucceeded = !firstQueuedItem || firstItem?.status === "accepted";
    if (firstSucceeded) {
      const remaining = drainQueuedItems(BULK_RUN_ID, process.env.NEXTAUTH_URL || request.nextUrl.origin, 3);
      if (process.env.VERCEL) waitUntil(remaining);
      else void remaining;
    }

    const queued = await items.countDocuments({ run_id: BULK_RUN_ID, status: "queued" });
    const accepted = await items.countDocuments({ run_id: BULK_RUN_ID, status: "accepted" });
    return NextResponse.json({
      runId: BULK_RUN_ID,
      totalRegistrations: registrations.length,
      ...counts,
      accepted,
      queued,
      firstRegistrationAccepted: firstSucceeded,
      ...(firstSucceeded ? {} : { stoppedAfterFirstAttempt: true }),
    }, { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error(JSON.stringify({ service: "invitation-delivery", event: "whatsapp_bulk_start_failed", timestamp: new Date().toISOString(), errorName: error instanceof Error ? error.name : "UnknownError" }));
    return NextResponse.json({ error: "The bulk WhatsApp run could not be started." }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  const authError = authorize(request);
  if (authError) return authError;
  const items = (await getDatabase()).collection<BulkItem>("nsicon_whatsapp_bulk_deliveries");
  const statuses = await items.aggregate<{ _id: string; count: number }>([
    { $match: { run_id: BULK_RUN_ID } },
    { $group: { _id: "$status", count: { $sum: 1 } } },
  ]).toArray();
  return NextResponse.json({ runId: BULK_RUN_ID, statuses }, { headers: { "Cache-Control": "no-store" } });
}
