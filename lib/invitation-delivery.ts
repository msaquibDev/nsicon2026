import { ObjectId } from "mongodb";
import { createInvitationPdf, INVITATION_OPTIONS, InvitationId, sealInvitationLink } from "@/lib/invitation-pdf";
import { getDatabase } from "@/lib/mongodb";

type Registration = {
  _id: ObjectId;
  name: string;
  email: string;
  whatsapp_number: string;
  selected_events: InvitationId[];
  qr_code: string;
};

type DeliveryJob = {
  _id: ObjectId;
  registration_id: ObjectId;
  origin: string;
  status: "queued" | "processing" | "complete" | "partial" | "failed" | "unknown";
  created_at: Date;
  attempts: number;
  email_status?: string;
  whatsapp_status?: string;
};

type ZeptoResponse = {
  request_id?: string;
  message?: string;
  data?: Array<{ code?: string; message?: string; additional_info?: unknown }>;
};

class ZeptoRequestError extends Error {
  constructor(message: string, readonly statusCode?: number, readonly retryAfterSeconds?: number) {
    super(message);
  }
}

function logDelivery(event: string, details: Record<string, unknown>) {
  console.info(JSON.stringify({ service: "invitation-delivery", event, timestamp: new Date().toISOString(), ...details }));
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendEmail(registration: Registration, pdf: Buffer, jobId: ObjectId) {
  const endpoint = process.env.ZEPTO_URL;
  const token = process.env.ZEPTO_TOKEN;
  const sender = process.env.ZEPTO_FROM;
  if (!endpoint || !token || !sender) throw new Error("ZeptoMail configuration is incomplete.");

  const templateKey = process.env.ZEPTO_TEMPLATE_KEY;
  const requestUrl = new URL(endpoint.trim());
  if (templateKey && /\/email\/?$/.test(requestUrl.pathname)) {
    requestUrl.pathname = requestUrl.pathname.replace(/\/email\/?$/, "/email/template");
  }
  const eventNames = registration.selected_events.map((id) => INVITATION_OPTIONS[id].title).join(", ");
  const payload = {
    client_reference: jobId.toString(),
    from: { address: sender, name: "NSICON 2026" },
    to: [{ email_address: { address: registration.email, name: registration.name } }],
    ...(templateKey
      ? { template_key: templateKey, merge_info: { name: registration.name, events: eventNames, qr_code: registration.qr_code } }
      : {
          subject: "Your personalized NSICON 2026 invitation",
          htmlbody: `<p>Dear ${escapeHtml(registration.name)},</p><p>Please find your personalized ${eventNames} invitation${registration.selected_events.length === 1 ? "" : "s"} attached. Your QR code is printed on each selected invitation for event entry.</p><p>We look forward to welcoming you to NSICON 2026.</p>`,
        }),
    attachments: [{ name: "NSICON-2026-Invitations.pdf", mime_type: "application/pdf", content: pdf.toString("base64") }],
  };
  const body = JSON.stringify(payload);
  const startedAt = Date.now();
  logDelivery("email_request_initiated", {
    jobId: jobId.toString(),
    pdfBytes: pdf.byteLength,
    requestBytes: Buffer.byteLength(body),
    endpoint: `${requestUrl.origin}${requestUrl.pathname}`,
    templateEnabled: Boolean(templateKey),
  });

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(requestUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Zoho-enczapikey ${token}`,
          Accept: "application/json",
        },
        body,
        signal: AbortSignal.timeout(45000),
      });
    } catch (error) {
      // A network timeout is ambiguous: ZeptoMail might have accepted the email.
      // Do not retry automatically, since that could send a duplicate.
      logDelivery("email_response_unknown", {
        jobId: jobId.toString(),
        attempt,
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.name : "NetworkError",
      });
      throw new ZeptoRequestError("ZeptoMail response was not received; delivery status is unknown.");
    }

    let result: ZeptoResponse = {};
    const responseText = await response.text();
    try {
      result = responseText ? JSON.parse(responseText) as ZeptoResponse : {};
    } catch {
      // Keep invalid provider responses out of application logs.
    }
    const requestId = result.request_id;
    logDelivery("zeptomail_response_received", {
      jobId: jobId.toString(),
      httpStatus: response.status,
      providerCode: result.data?.[0]?.code,
      durationMs: Date.now() - startedAt,
      attempt,
      requestId,
    });

    if (response.ok) {
      logDelivery("zeptomail_message_accepted", {
        jobId: jobId.toString(),
        requestId,
        providerMessageCode: result.data?.[0]?.code,
      });
      return { requestId, providerCode: result.data?.[0]?.code };
    }

    // 429 explicitly means the request was rate limited; retry only that
    // definite rejection. Other HTTP/network failures are not retried to avoid
    // duplicates when acceptance is uncertain.
    if (response.status === 429 && attempt < 3) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const retryDelay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 10000)
        : attempt * 1000;
      await delay(retryDelay);
      continue;
    }
    throw new ZeptoRequestError(
      `ZeptoMail rejected the request with HTTP ${response.status}.`,
      response.status,
    );
  }

  throw new ZeptoRequestError("ZeptoMail rate limit was reached after retries.", 429);
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] || character);
}

async function sendWhatsApp(registration: Registration, origin: string) {
  const apiKey = process.env.AISENSY_API_KEY;
  const campaignName = process.env.AISENSY_CAMPAIGN_NAME;
  const endpoint = process.env.AISENSY_API_URL?.trim() || "https://backend.aisensy.com/campaign/t1/api/v2";
  if (!apiKey || !campaignName) {
    return { sent: 0, total: registration.selected_events.length, errors: ["WhatsApp delivery is temporarily unavailable."] };
  }

  const results = await Promise.all(registration.selected_events.map(async (invitation) => {
    try {
      const base = process.env.NEXTAUTH_URL || origin;
      const qrData = new URL(`/scan?code=${encodeURIComponent(registration.qr_code)}`, base).toString();
      const token = sealInvitationLink({
        name: registration.name,
        qrCode: registration.qr_code,
        qrData,
        invitation,
        expiresAt: Date.now() + 14 * 24 * 60 * 60 * 1000,
      });
      const mediaUrl = new URL(`/api/invitation-file?token=${encodeURIComponent(token)}`, base).toString();
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKey,
          campaignName,
          destination: registration.whatsapp_number,
          userName: registration.name,
          source: "NSICON 2026 invitations",
          templateParams: [registration.name, INVITATION_OPTIONS[invitation].title, registration.qr_code],
          media: { url: mediaUrl, filename: `NSICON-2026-${invitation}.pdf` },
        }),
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) return false;
      return true;
    } catch {
      return false;
    }
  }));
  const sent = results.filter(Boolean).length;
  const failed = results.length - sent;
  return {
    sent,
    total: results.length,
    errors: failed ? [`${failed} WhatsApp invitation${failed === 1 ? " could" : "s could"} not be delivered. Please try again later.`] : [],
  };
}

export async function processInvitationDeliveryJob(jobId: string) {
  if (!ObjectId.isValid(jobId)) return;
  const database = await getDatabase();
  const jobs = database.collection<DeliveryJob>("nsicon_delivery_jobs");
  const job = await jobs.findOneAndUpdate(
    { _id: new ObjectId(jobId), status: "queued" },
    { $set: { status: "processing", started_at: new Date() }, $inc: { attempts: 1 } },
    { returnDocument: "after" },
  );
  if (!job) return;

  logDelivery("delivery_job_started", { jobId, attempt: job.attempts });
  const registration = await database.collection<Registration>("nsicon_invitations")
    .findOne({ _id: job.registration_id });
  if (!registration) {
    await jobs.updateOne({ _id: job._id }, { $set: { status: "failed", finished_at: new Date(), failure_reason: "Registration not found." } });
    logDelivery("delivery_job_failed", { jobId, reason: "registration_not_found" });
    return;
  }

  const qrData = new URL(`/scan?code=${encodeURIComponent(registration.qr_code)}`, process.env.NEXTAUTH_URL || job.origin).toString();
  let pdf: Buffer;
  try {
    pdf = await createInvitationPdf(registration.name, qrData, registration.selected_events);
    logDelivery("invitation_pdf_ready", { jobId, pdfBytes: pdf.byteLength, events: registration.selected_events.length });
  } catch (error) {
    await jobs.updateOne({ _id: job._id }, { $set: { status: "failed", finished_at: new Date(), failure_reason: "PDF generation failed." } });
    logDelivery("delivery_job_failed", { jobId, reason: error instanceof Error ? error.message : "pdf_generation_failed" });
    return;
  }

  const [emailOutcome, whatsappOutcome] = await Promise.allSettled([
    sendEmail(registration, pdf, job._id),
    sendWhatsApp(registration, job.origin),
  ]);

  const emailStatus = emailOutcome.status === "fulfilled"
    ? "accepted"
    : emailOutcome.reason instanceof ZeptoRequestError && !emailOutcome.reason.statusCode
      ? "unknown"
      : "failed";
  const emailDetails = emailOutcome.status === "fulfilled"
    ? { request_id: emailOutcome.value.requestId, provider_code: emailOutcome.value.providerCode }
    : { error: emailOutcome.reason instanceof Error ? emailOutcome.reason.message : "Email send failed." };
  const whatsapp = whatsappOutcome.status === "fulfilled"
    ? whatsappOutcome.value
    : { sent: 0, total: registration.selected_events.length, errors: ["WhatsApp delivery failed. Please try again later."] };
  const status = emailStatus === "accepted" && whatsapp.sent === whatsapp.total
    ? "complete"
    : emailStatus === "unknown"
      ? "unknown"
      : emailStatus === "failed" && whatsapp.sent === 0
        ? "failed"
        : "partial";

  await jobs.updateOne({ _id: job._id }, {
    $set: {
      status,
      email_status: emailStatus,
      email: emailDetails,
      whatsapp_status: whatsapp.sent === whatsapp.total ? "accepted" : whatsapp.sent ? "partial" : "failed",
      whatsapp,
      finished_at: new Date(),
    },
  });
  logDelivery("delivery_job_finished", { jobId, status, emailStatus, whatsappSent: whatsapp.sent, whatsappTotal: whatsapp.total });
}

export async function dispatchInvitationDeliveryJob(jobId: string, origin: string) {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error("NEXTAUTH_SECRET is required to dispatch delivery jobs.");
  const endpoint = new URL("/.netlify/functions/invitation-delivery-background", origin);
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
    body: JSON.stringify({ jobId }),
    signal: AbortSignal.timeout(5000),
  });
  if (response.status === 202) return true;
  if (process.env.NODE_ENV === "development") {
    // `next dev` does not expose Netlify functions; run the durable queued job
    // in the local Node process so local development still sends notifications.
    void processInvitationDeliveryJob(jobId).catch((error) => {
      logDelivery("local_delivery_worker_failed", { jobId, error: error instanceof Error ? error.message : "worker_failed" });
    });
    return true;
  }
  if (response.status !== 202) {
    throw new Error(`Background delivery function returned HTTP ${response.status}.`);
  }
  return false;
}

export async function createInvitationDeliveryJob(registrationId: ObjectId, origin: string) {
  const database = await getDatabase();
  const jobId = new ObjectId();
  await database.collection<DeliveryJob>("nsicon_delivery_jobs").insertOne({
    _id: jobId,
    registration_id: registrationId,
    origin,
    status: "queued",
    created_at: new Date(),
    attempts: 0,
  });
  logDelivery("delivery_job_queued", { jobId: jobId.toString(), registrationId: registrationId.toString() });

  try {
    const dispatched = await dispatchInvitationDeliveryJob(jobId.toString(), origin);
    if (dispatched) logDelivery("delivery_job_dispatched", { jobId: jobId.toString() });
  } catch (error) {
    // The durable queued job is picked up by the scheduled recovery function.
    logDelivery("delivery_job_dispatch_deferred", {
      jobId: jobId.toString(),
      reason: error instanceof Error ? error.message : "dispatch_failed",
    });
  }
  return jobId;
}

export async function dispatchQueuedInvitationJobs() {
  const database = await getDatabase();
  const jobs = await database.collection<DeliveryJob>("nsicon_delivery_jobs")
    .find({ status: "queued" }, { projection: { _id: 1, origin: 1 } })
    .sort({ created_at: 1 })
    .limit(20)
    .toArray();
  const dispatched = await Promise.allSettled(jobs.map((job) => dispatchInvitationDeliveryJob(job._id.toString(), job.origin)));
  logDelivery("delivery_queue_recovery_run", {
    queued: jobs.length,
    dispatched: dispatched.filter((result) => result.status === "fulfilled" && result.value).length,
  });
}
