import { Collection, MongoServerError, ObjectId } from "mongodb";
import { NextRequest, NextResponse } from "next/server";
import { createInvitationPdf, INVITATION_OPTIONS, InvitationId, normalizeInvitationIds } from "@/lib/invitation-pdf";
import { createInvitationDeliveryJob, scheduleInvitationDeliveryJob } from "@/lib/invitation-delivery";
import { getDatabase } from "@/lib/mongodb";

export const runtime = "nodejs";
export const maxDuration = 120;

const validInvitations = Object.keys(INVITATION_OPTIONS) as InvitationId[];
let invitationIndexesReady: Promise<void> | undefined;

type RegisteredInvitation = {
  _id?: ObjectId | string;
  name: string;
  email: string;
  whatsapp_number: string;
  selected_events?: InvitationId[];
  "selected_events[0]"?: string;
  "selected_events[1]"?: string;
  "selected_events[2]"?: string;
  qr_code: string;
  status: string;
  checked_in_at: Date | null;
  created_at: Date;
};

type DeliveryTracking = {
  _id: import("mongodb").ObjectId;
  status: string;
  email_status?: string;
  email_delivery_status?: string;
  whatsapp?: { sent: number; total: number };
};

function normalizeWhatsApp(value: string) {
  const digits = value.replace(/\D/g, "");
  const localDigits = digits.length === 12 && digits.startsWith("91") ? digits.slice(2)
    : digits.length === 11 && digits.startsWith("0") ? digits.slice(1)
      : digits;
  return `+91${localDigits}`;
}

function phoneSearchValues(value: string) {
  const digits = value.replace(/\D/g, "");
  const localDigits = digits.length === 12 && digits.startsWith("91") ? digits.slice(2)
    : digits.length === 11 && digits.startsWith("0") ? digits.slice(1)
      : digits;
  const values = new Set([digits, `+${digits}`, localDigits]);
  if (localDigits.length === 10) {
    values.add(`91${localDigits}`);
    values.add(`+91${localDigits}`);
  }
  return Array.from(values).filter(Boolean);
}

function findRegisteredInvitations(collection: Collection<RegisteredInvitation>, rawTerm: string) {
  const term = rawTerm.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(term)) {
    return collection.find({ email: term.toLowerCase() }).limit(20).toArray();
  }
  const digits = term.replace(/[^\d]/g, "");
  if (digits.length >= 5 && digits.length <= 15) {
    return collection.find({ whatsapp_number: { $in: phoneSearchValues(term) } }).limit(20).toArray();
  }
  if (term.length < 2) return null;
  const escapedName = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return collection.find({ name: new RegExp(`^${escapedName}$`, "i") }).limit(20).toArray();
}

function ensureInvitationIndexes(collection: Collection<RegisteredInvitation>) {
  invitationIndexesReady ??= (async () => {
    const indexes = await collection.indexes();
    for (const index of indexes) {
      const isContactIndex = Boolean(index.key?.email || index.key?.whatsapp_number);
      if (isContactIndex && index.unique && index.name && index.name !== "_id_") {
        await collection.dropIndex(index.name);
      }
    }
    await collection.createIndex({ qr_code: 1 }, { unique: true, name: "unique_nsicon_invitation_qr" });
  })().catch((error) => {
    invitationIndexesReady = undefined;
    throw error;
  });
  return invitationIndexesReady;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const collection = (await getDatabase()).collection<RegisteredInvitation>("nsicon_invitations");

    if (body.mode === "download") {
      const searchTerm = typeof body.searchTerm === "string" ? body.searchTerm.trim() : "";
      const registrationId = typeof body.registrationId === "string" ? body.registrationId : "";
      if (!searchTerm || !registrationId) {
        return NextResponse.json({ error: "Search for your registration again to download the invitation." }, { status: 400 });
      }
      const matches = await findRegisteredInvitations(collection, searchTerm);
      const invitation = matches?.find((record) => record._id.toString() === registrationId);
      if (!invitation) {
        return NextResponse.json({ error: "Registration not found. Search again to download the invitation." }, { status: 404 });
      }

      const qrData = new URL(`/scan?code=${encodeURIComponent(invitation.qr_code)}`, process.env.NEXTAUTH_URL || request.nextUrl.origin).toString();
      const pdf = await createInvitationPdf(invitation.name, qrData, normalizeInvitationIds(invitation));
      return new NextResponse(pdf, {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": "attachment; filename=\"NSICON-2026-Invitation.pdf\"",
          "Cache-Control": "no-store",
        },
      });
    }

    if (body.mode === "status") {
      const jobId = typeof body.jobId === "string" ? body.jobId : "";
      if (!/^[a-f\d]{24}$/i.test(jobId)) {
        return NextResponse.json({ error: "Invitation status is unavailable." }, { status: 400 });
      }
      const job = await (await getDatabase()).collection<DeliveryTracking>("nsicon_delivery_jobs")
        .findOne({ _id: new ObjectId(jobId) });
      if (!job) return NextResponse.json({ error: "Invitation status is unavailable." }, { status: 404 });
      if (job.status === "queued") scheduleInvitationDeliveryJob(jobId);
      return NextResponse.json({
        status: job.status,
        emailStatus: job.email_status || (job.email_delivery_status ? "accepted" : undefined),
        whatsapp: job.whatsapp ? { sent: job.whatsapp.sent, total: job.whatsapp.total } : undefined,
      });
    }

    if (body.mode === "lookup" || body.mode === "resend") {
      const searchTerm = typeof body.searchTerm === "string" ? body.searchTerm.trim() : "";
      const matches = searchTerm ? await findRegisteredInvitations(collection, searchTerm) : null;
      if (!matches?.length) {
        return NextResponse.json({ error: "No registration found. Search with the registered email, WhatsApp number, or full name." }, { status: 404 });
      }

      if (body.mode === "lookup") {
        return NextResponse.json({ matches: matches.map((invitation) => ({
          id: invitation._id.toString(),
          name: invitation.name,
          events: normalizeInvitationIds(invitation).map((id) => INVITATION_OPTIONS[id]?.title || id),
        })) });
      }

      const invitation = matches.find((record) => record._id.toString() === body.registrationId);
      if (!invitation) {
        return NextResponse.json({ error: "Registration lookup expired. Search for the registration again." }, { status: 409 });
      }

      const jobId = await createInvitationDeliveryJob(invitation._id, request.nextUrl.origin);
      return NextResponse.json({
        queued: true,
        jobId: jobId.toString(),
      }, { status: 202 });
    }

    const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const rawPhone = typeof body.whatsapp === "string" ? body.whatsapp.trim() : "";
    const digits = rawPhone.replace(/[^\d]/g, "");
    const selected: InvitationId[] = Array.isArray(body.selected)
      ? Array.from(new Set<InvitationId>(body.selected.filter((id: unknown): id is InvitationId => typeof id === "string" && validInvitations.includes(id as InvitationId))))
      : [];

    if (!name || name.length > 100) return NextResponse.json({ error: "Enter a name of 1 to 100 characters." }, { status: 400 });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
    if (digits.length < 5 || digits.length > 15 || !/^\d{5,15}$/.test(rawPhone)) {
      return NextResponse.json({ error: "Enter 5 to 15 digits for your WhatsApp number, without the country code." }, { status: 400 });
    }
    if (!selected.length) return NextResponse.json({ error: "Select at least one invitation." }, { status: 400 });

    const phone = normalizeWhatsApp(rawPhone);
    await ensureInvitationIndexes(collection);

    const database = await getDatabase();
    const counters = database.collection<{ _id: string; sequence: number }>("counters");
    let inserted: Awaited<ReturnType<typeof collection.insertOne>> | undefined;
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const counter = await counters.findOneAndUpdate(
        { _id: "nsicon_invitation_code_v2" },
        { $inc: { sequence: 1 } },
        { upsert: true, returnDocument: "after" },
      );
      if (!counter) throw new Error("Could not allocate an entry code.");
      const qrValue = `NSI26-${String(counter.sequence).padStart(3, "0")}`;
      try {
        inserted = await collection.insertOne({
          name,
          email,
          whatsapp_number: phone,
          selected_events: selected,
          qr_code: qrValue,
          status: "issued",
          checked_in_at: null,
          created_at: new Date(),
        });
        break;
      } catch (insertError) {
        const duplicateQrCode = insertError instanceof MongoServerError
          && insertError.code === 11000
          && Boolean(insertError.keyPattern?.qr_code);
        if (!duplicateQrCode) throw insertError;
      }
    }
    if (!inserted) throw new Error("Could not allocate a unique entry code.");

    const jobId = await createInvitationDeliveryJob(inserted.insertedId, request.nextUrl.origin);
    return NextResponse.json({
      queued: true,
      jobId: jobId.toString(),
    }, { status: 202 });
  } catch (error) {
    console.error("Invitation submission failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
      mongoCode: error instanceof MongoServerError ? error.code : undefined,
    });
    return NextResponse.json({ error: "We couldn't process your invitation. Please try again." }, { status: 500 });
  }
}

