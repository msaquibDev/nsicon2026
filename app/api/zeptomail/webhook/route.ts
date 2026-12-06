import { timingSafeEqual } from "node:crypto";
import { ObjectId } from "mongodb";
import { NextRequest, NextResponse } from "next/server";
import { getDatabase } from "@/lib/mongodb";

export const runtime = "nodejs";

type DeliveryTrackingDocument = {
  _id: ObjectId;
  email_delivery_events?: Array<Record<string, unknown>>;
};

function matchesSecret(received: string | null, expected: string) {
  if (!received) return false;
  const receivedBytes = Buffer.from(received);
  const expectedBytes = Buffer.from(expected);
  return receivedBytes.length === expectedBytes.length && timingSafeEqual(receivedBytes, expectedBytes);
}

export async function POST(request: NextRequest) {
  const secret = process.env.ZEPTO_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "Webhook authentication is not configured." }, { status: 503 });
  if (!matchesSecret(request.headers.get("x-zeptomail-webhook-secret"), secret)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  try {
    const body = await request.json() as {
      event_name?: string;
      request_id?: string;
      webhook_request_id?: string;
      event_message?: {
        request_id?: string;
        email_info?: { client_reference?: string; email_reference?: string };
        event_data?: { details?: { time?: string } };
      };
    };
    const clientReference = body.event_message?.email_info?.client_reference;
    const eventName = body.event_name || "unknown";
    const providerRequestId = body.request_id || body.event_message?.request_id;
    const receivedAt = new Date();
    const providerEventAt = body.event_message?.event_data?.details?.time;

    if (clientReference && ObjectId.isValid(clientReference)) {
      await (await getDatabase()).collection<DeliveryTrackingDocument>("nsicon_delivery_jobs").updateOne(
        { _id: new ObjectId(clientReference) },
        {
          $set: {
            email_delivery_status: eventName,
            email_delivery_received_at: receivedAt,
            ...(providerEventAt ? { email_delivery_provider_at: providerEventAt } : {}),
            ...(providerRequestId ? { email_delivery_request_id: providerRequestId } : {}),
          },
          $push: {
            email_delivery_events: {
              event_name: eventName,
              provider_request_id: providerRequestId,
              webhook_request_id: body.webhook_request_id,
              received_at: receivedAt,
              provider_event_at: providerEventAt,
            },
          },
        },
      );
    }

    console.info(JSON.stringify({
      service: "invitation-delivery",
      event: "zeptomail_delivery_status_received",
      timestamp: receivedAt.toISOString(),
      clientReference,
      providerRequestId,
      deliveryStatus: eventName,
    }));
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error(JSON.stringify({
      service: "invitation-delivery",
      event: "zeptomail_webhook_failed",
      timestamp: new Date().toISOString(),
      error: error instanceof Error ? error.message : "Webhook processing failed.",
    }));
    return NextResponse.json({ error: "Webhook processing failed." }, { status: 500 });
  }
}
