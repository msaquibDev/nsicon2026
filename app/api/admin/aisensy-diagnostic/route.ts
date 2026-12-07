import { timingSafeEqual } from "node:crypto";
import { ObjectId } from "mongodb";
import { NextRequest, NextResponse } from "next/server";
import { InvitationId, INVITATION_OPTIONS } from "@/lib/invitation-pdf";
import { Registration, sendSingleWhatsAppDiagnostic } from "@/lib/invitation-delivery";
import { getDatabase } from "@/lib/mongodb";

export const runtime = "nodejs";

function hasValidDiagnosticToken(received: string | null, expected: string) {
  if (!received) return false;
  const receivedBytes = Buffer.from(received);
  const expectedBytes = Buffer.from(expected);
  return receivedBytes.length === expectedBytes.length && timingSafeEqual(receivedBytes, expectedBytes);
}

export async function POST(request: NextRequest) {
  const expectedToken = process.env.AISENSY_DIAGNOSTIC_TOKEN;
  if (!expectedToken) {
    return NextResponse.json({ error: "WhatsApp diagnostic is not configured." }, { status: 503 });
  }
  if (!hasValidDiagnosticToken(request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || null, expectedToken)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  try {
    const body = await request.json() as { registrationId?: unknown; event?: unknown };
    const registrationId = typeof body.registrationId === "string" ? body.registrationId : "";
    const event = typeof body.event === "string" && body.event in INVITATION_OPTIONS
      ? body.event as InvitationId
      : null;

    if (!ObjectId.isValid(registrationId) || !event) {
      return NextResponse.json({ error: "Provide one valid registrationId and one event: banquet, gala, or inaugural." }, { status: 400 });
    }

    const registration = await (await getDatabase())
      .collection<Registration>("nsicon_invitations")
      .findOne({ _id: new ObjectId(registrationId) });
    if (!registration) return NextResponse.json({ error: "Registration not found." }, { status: 404 });
    if (!registration.selected_events.includes(event)) {
      return NextResponse.json({ error: "That event is not selected for this registration." }, { status: 400 });
    }

    const result = await sendSingleWhatsAppDiagnostic(registration, request.nextUrl.origin, event);
    return NextResponse.json({ sent: result.sent, total: result.total, errors: result.errors }, {
      status: result.sent === 1 ? 200 : 502,
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json({ error: "WhatsApp diagnostic failed. Check the server logs for the redacted AiSensy response." }, { status: 500 });
  }
}
