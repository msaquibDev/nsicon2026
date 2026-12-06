import { Collection } from "mongodb";
import { NextRequest, NextResponse } from "next/server";
import { createInvitationPdf, INVITATION_OPTIONS, InvitationId, sealInvitationLink } from "@/lib/invitation-pdf";
import { getDatabase } from "@/lib/mongodb";

export const runtime = "nodejs";

const validInvitations = Object.keys(INVITATION_OPTIONS) as InvitationId[];

type RegisteredInvitation = {
  name: string;
  email: string;
  whatsapp_number: string;
  selected_events: InvitationId[];
  qr_code: string;
  status: string;
  checked_in_at: Date | null;
  created_at: Date;
};

function normalizeWhatsApp(value: string) {
  const digits = value.replace(/\D/g, "");
  return `+91${digits}`;
}

function buildScanUrl(code: string, origin: string) {
  const base = process.env.NEXTAUTH_URL || origin;
  return new URL(`/scan?code=${encodeURIComponent(code)}`, base).toString();
}

function findRegisteredInvitations(collection: Collection<RegisteredInvitation>, rawTerm: string) {
  const term = rawTerm.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(term)) {
    return collection.find({ email: term.toLowerCase() }).limit(20).toArray();
  }
  const digits = term.replace(/[^\d]/g, "");
  if (digits.length >= 5 && digits.length <= 15) {
    return collection.find({ whatsapp_number: normalizeWhatsApp(term) }).limit(20).toArray();
  }
  if (term.length < 2) return null;
  const escapedName = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return collection.find({ name: new RegExp(`^${escapedName}$`, "i") }).limit(20).toArray();
}

async function sendEmail(email: string, name: string, qrValue: string, pdf: Buffer, selected: InvitationId[]) {
  const endpoint = process.env.ZEPTO_URL;
  const token = process.env.ZEPTO_TOKEN;
  const sender = process.env.ZEPTO_FROM;
  if (!endpoint || !token || !sender) throw new Error("Email is not configured. Check ZEPTO_URL, ZEPTO_TOKEN, and ZEPTO_FROM.");

  const templateKey = process.env.ZEPTO_TEMPLATE_KEY;
  const requestUrl = new URL(endpoint);
  if (templateKey && /\/email\/?$/.test(requestUrl.pathname)) {
    requestUrl.pathname = requestUrl.pathname.replace(/\/email\/?$/, "/email/template");
  }
  const eventNames = selected.map((id) => INVITATION_OPTIONS[id].title).join(", ");
  const response = await fetch(requestUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Zoho-enczapikey ${token}`,
      Accept: "application/json",
    },
    body: JSON.stringify({
      from: { address: sender, name: "NSICON 2026" },
      to: [{ email_address: { address: email, name } }],
      ...(templateKey
        ? {
            template_key: templateKey,
            merge_info: { name, events: eventNames, qr_code: qrValue },
          }
        : {
            subject: "Your personalized NSICON 2026 invitation",
            htmlbody: `<p>Dear ${escapeHtml(name)},</p><p>Please find your personalized ${eventNames} invitation${selected.length === 1 ? "" : "s"} attached. Your QR code is printed on each selected invitation for event entry.</p><p>We look forward to welcoming you to NSICON 2026.</p>`,
          }),
      attachments: [{ name: "NSICON-2026-Invitations.pdf", mime_type: "application/pdf", content: pdf.toString("base64") }],
    }),
    signal: AbortSignal.timeout(20000),
  });

  if (!response.ok) {
    const message = await response.text();
    throw new Error(`Email provider returned ${response.status}${message ? `: ${message.slice(0, 240)}` : "."}`);
  }
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] || character);
}

async function sendWhatsApp(phone: string, name: string, selected: InvitationId[], qrValue: string, origin: string) {
  const apiKey = process.env.AISENSY_API_KEY;
  const campaignName = process.env.AISENSY_CAMPAIGN_NAME;
  const endpoint = process.env.AISENSY_API_URL || "https://backend.aisensy.com/campaign/t1/api/v2";
  const errors: string[] = [];
  let sent = 0;

  if (!apiKey || !campaignName) {
    return {
      sent,
      total: selected.length,
      errors: ["WhatsApp delivery needs AISENSY_API_KEY and a live AISENSY_CAMPAIGN_NAME."],
    };
  }

  for (const invitation of selected) {
    try {
      const base = process.env.NEXTAUTH_URL || origin;
      const qrData = new URL(`/scan?code=${encodeURIComponent(qrValue)}`, base).toString();
      const token = sealInvitationLink({ name, qrCode: qrValue, qrData, invitation, expiresAt: Date.now() + 14 * 24 * 60 * 60 * 1000 });
      const mediaUrl = new URL(`/api/invitation-file?token=${encodeURIComponent(token)}`, base).toString();
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKey,
          campaignName,
          destination: phone,
          userName: name,
          source: "NSICON 2026 invitations",
          templateParams: [name, INVITATION_OPTIONS[invitation].title, qrValue],
          media: { url: mediaUrl, filename: `NSICON-2026-${invitation}.pdf` },
        }),
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) {
        const detail = await response.text();
        throw new Error(`AiSensy returned ${response.status}${detail ? `: ${detail.slice(0, 200)}` : "."}`);
      }
      sent += 1;
    } catch (error) {
      errors.push(`${INVITATION_OPTIONS[invitation].title}: ${error instanceof Error ? error.message : "send failed."}`);
    }
  }

  return { sent, total: selected.length, errors };
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const collection = (await getDatabase()).collection<RegisteredInvitation>("nsicon_invitations");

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
          qrCode: invitation.qr_code,
          events: invitation.selected_events.map((id) => INVITATION_OPTIONS[id]?.title || id),
        })) });
      }

      const invitation = matches.find((record) => record._id.toString() === body.registrationId);
      if (!invitation) {
        return NextResponse.json({ error: "Registration lookup expired. Search for the registration again." }, { status: 409 });
      }

      const qrData = buildScanUrl(invitation.qr_code, request.nextUrl.origin);
      const pdf = await createInvitationPdf(invitation.name, qrData, invitation.selected_events);
      const emailResult: DeliveryResult["email"] = { sent: false };
      try {
        await sendEmail(invitation.email, invitation.name, invitation.qr_code, pdf, invitation.selected_events);
        emailResult.sent = true;
      } catch (error) {
        emailResult.error = error instanceof Error ? error.message : "Email send failed.";
      }
      const whatsappResult = await sendWhatsApp(invitation.whatsapp_number, invitation.name, invitation.selected_events, invitation.qr_code, request.nextUrl.origin);
      const result = { email: emailResult, whatsapp: whatsappResult, qrCode: invitation.qr_code };
      if (!emailResult.sent && whatsappResult.sent === 0) {
        return NextResponse.json({ ...result, error: emailResult.error || whatsappResult.errors.join(" ") }, { status: 502 });
      }
      return NextResponse.json(result);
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
    await Promise.all([
      collection.createIndex({ email: 1 }, { unique: true, name: "unique_nsicon_invitation_email" }),
      collection.createIndex({ whatsapp_number: 1 }, { unique: true, name: "unique_nsicon_invitation_whatsapp" }),
      collection.createIndex({ qr_code: 1 }, { unique: true, name: "unique_nsicon_invitation_qr" }),
    ]);
    const duplicate = await collection.findOne({ $or: [{ email }, { whatsapp_number: phone }] });
    if (duplicate) {
      const matchesEmail = duplicate.email === email;
      const matchesPhone = duplicate.whatsapp_number === phone;
      const reason = matchesEmail && matchesPhone
        ? "This email and WhatsApp number are already registered."
        : matchesEmail
          ? "This email is already registered."
          : "This WhatsApp number is already registered.";
      return NextResponse.json({ duplicate: true, error: `${reason} Search your registered details below to resend the same invitations.` }, { status: 409 });
    }

    const counter = await (await getDatabase()).collection<{ _id: string; sequence: number }>("counters").findOneAndUpdate(
      { _id: "nsicon_invitation_code" },
      { $inc: { sequence: 1 } },
      { upsert: true, returnDocument: "after" },
    );
    if (!counter) throw new Error("Could not allocate an entry code.");
    const qrValue = `NSI26-${String(counter.sequence).padStart(2, "0")}`;
    const qrData = buildScanUrl(qrValue, request.nextUrl.origin);
    const pdf = await createInvitationPdf(name, qrData, selected);

    try {
      await collection.insertOne({
        name,
        email,
        whatsapp_number: phone,
        selected_events: selected,
        qr_code: qrValue,
        status: "issued",
        checked_in_at: null,
        created_at: new Date(),
      });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) {
        return NextResponse.json({ duplicate: true, error: "This email or WhatsApp number is already registered. Search your registered details below to resend the same invitations." }, { status: 409 });
      }
      throw error;
    }

    const emailResult: DeliveryResult["email"] = { sent: false };
    try {
      await sendEmail(email, name, qrValue, pdf, selected);
      emailResult.sent = true;
    } catch (error) {
      emailResult.error = error instanceof Error ? error.message : "Email send failed.";
    }

    const whatsappResult = await sendWhatsApp(normalizeWhatsApp(rawPhone), name, selected, qrValue, request.nextUrl.origin);
    const result = { email: emailResult, whatsapp: whatsappResult };
    if (!emailResult.sent && whatsappResult.sent === 0) {
      return NextResponse.json({ ...result, error: emailResult.error || whatsappResult.errors.join(" ") }, { status: 502 });
    }
    return NextResponse.json({ ...result, qrCode: qrValue });
  } catch (error) {
    console.error("Invitation delivery failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Invitation delivery failed." }, { status: 500 });
  }
}

type DeliveryResult = {
  email: { sent: boolean; error?: string };
  whatsapp: { sent: number; total: number; errors: string[] };
};
