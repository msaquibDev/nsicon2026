import { Filter, ObjectId } from "mongodb";
import { createHash, randomUUID } from "node:crypto";
import { waitUntil } from "@vercel/functions";
import { INVITATION_IMAGE_LAYOUT_VERSION } from "@/lib/invitation-image";
import { createInvitationPdf, INVITATION_OPTIONS, InvitationId, normalizeInvitationIds, sealInvitationLink } from "@/lib/invitation-pdf";
import { getDatabase } from "@/lib/mongodb";

const INVITATION_CC_ADDRESS = "nsicon2026@gmail.com";
const EMAIL_INVITATION_PAGES: InvitationId[] = ["inaugural", "gala", "banquet"];
const EMAIL_EVENT_ORDER: InvitationId[] = ["inaugural", "banquet", "gala"];
const EMAIL_EVENT_LABELS: Record<InvitationId, string> = {
  inaugural: "10-Dec: Inaugural Dinner",
  banquet: "11-Dec: Banquet Dinner",
  gala: "12-Dec: Gala Dinner",
};

export type Registration = {
  _id: ObjectId | string;
  name: string;
  email: string;
  whatsapp_number: string;
  selected_events: InvitationId[];
  qr_code: string;
};

type DeliveryJob = {
  _id: ObjectId;
  registration_id: ObjectId | string;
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

function sanitizeZeptoMessage(message: string, sensitiveValues: string[]) {
  return sensitiveValues
    .filter(Boolean)
    .reduce((safe, sensitive) => safe.split(sensitive).join("[redacted]"), message)
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/\+?\d[\d\s().-]{8,}\d/g, "[redacted-phone]")
    .slice(0, 500);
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
  const eventNames = EMAIL_EVENT_ORDER
    .filter((id) => registration.selected_events.includes(id))
    .map((id) => EMAIL_EVENT_LABELS[id])
    .join(", ");
  const payload = {
    client_reference: jobId.toString(),
    from: { address: sender, name: "NSICON 2026" },
    to: [{ email_address: { address: registration.email, name: registration.name } }],
    cc: registration.email === INVITATION_CC_ADDRESS
      ? []
      : [{ email_address: { address: INVITATION_CC_ADDRESS, name: "NSICON 2026" } }],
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
    let providerMessages: string[] = [];
    try {
      result = responseText ? JSON.parse(responseText) as ZeptoResponse : {};
      providerMessages = [
        result.message,
        ...(result.data || []).map((item) => item.message),
      ].filter((message): message is string => Boolean(message))
        .map((message) => sanitizeZeptoMessage(message, [
          token,
          sender,
          registration.name,
          registration.email,
          registration.whatsapp_number,
          registration.qr_code,
        ]));
    } catch {
      if (responseText) {
        providerMessages = [sanitizeZeptoMessage(responseText, [
          token,
          sender,
          registration.name,
          registration.email,
          registration.whatsapp_number,
          registration.qr_code,
        ])];
      }
    }
    const requestId = result.request_id;
    logDelivery("zeptomail_response_received", {
      jobId: jobId.toString(),
      httpStatus: response.status,
      providerCode: result.data?.[0]?.code,
      providerMessages,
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

function sanitizeAiSensyResponse(responseText: string, sensitiveValues: string[]) {
  const redactText = (value: string) => sensitiveValues
    .filter(Boolean)
    .reduce((result, secret) => result.split(secret).join("[redacted]"), value)
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/\+?\d[\d\s().-]{8,}\d/g, "[redacted-phone]")
    .replace(/https?:\/\/[^\s"']+token=[^\s"']+/gi, "[redacted-invitation-url]");

  try {
    const redactObject = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(redactObject);
      if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => {
          if (/(api.?key|token|phone|mobile|destination|email|invitee.?name|qr.?code)/i.test(key)) {
            return [key, "[redacted]"];
          }
          return [key, redactObject(item)];
        }));
      }
      if (typeof value === "string") return redactText(value);
      return value;
    };
    return JSON.stringify(redactObject(JSON.parse(responseText)));
  } catch {
    return redactText(responseText);
  }
}

function getAiSensyTraceId(responseText: string) {
  try {
    const response = JSON.parse(responseText) as Record<string, unknown>;
    const traceId = response.aisTraceId ?? response.traceId ?? response.trace_id;
    return typeof traceId === "string" ? traceId.slice(0, 160) : undefined;
  } catch {
    return undefined;
  }
}

function toAiSensyDestination(storedNumber: string) {
  const digits = storedNumber.replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return digits;
  throw new Error("Stored WhatsApp number is not a valid Indian number.");
}

const AISENSY_API_V2_URL = "https://backend.aisensy.com/campaign/t1/api/v2";
const AISENSY_CAMPAIGN_REQUIRED = "invitation";

function maskDestination(destination: string) {
  return `${destination.slice(0, 2)}${"*".repeat(Math.max(0, destination.length - 6))}${destination.slice(-4)}`;
}

async function sendWhatsApp(registration: Registration, origin: string, jobId: ObjectId, diagnostic = false) {
  const apiKey = process.env.AISENSY_API_KEY?.trim();
  const campaignName = process.env.AISENSY_CAMPAIGN_NAME?.trim();
  const configuredEndpoint = process.env.AISENSY_API_URL?.trim() || AISENSY_API_V2_URL;
  if (!apiKey || !campaignName) {
    logDelivery("aisensy_configuration_missing", {
      jobId: jobId.toString(),
      diagnostic,
      apiKeyConfigured: Boolean(apiKey),
      campaignNameConfigured: Boolean(campaignName),
    });
    return { sent: 0, total: registration.selected_events.length, errors: ["WhatsApp delivery is temporarily unavailable."] };
  }
  if (campaignName !== AISENSY_CAMPAIGN_REQUIRED) {
    logDelivery("aisensy_configuration_invalid", {
      jobId: jobId.toString(),
      diagnostic,
      campaignName,
      expectedCampaignName: AISENSY_CAMPAIGN_REQUIRED,
      reason: "unexpected_campaign_name",
    });
    return { sent: 0, total: registration.selected_events.length, errors: ["WhatsApp delivery is temporarily unavailable."] };
  }

  let endpointUrl: URL;
  try {
    endpointUrl = new URL(configuredEndpoint);
  } catch {
    logDelivery("aisensy_configuration_invalid", { jobId: jobId.toString(), diagnostic, reason: "invalid_endpoint_url" });
    return { sent: 0, total: registration.selected_events.length, errors: ["WhatsApp delivery is temporarily unavailable."] };
  }
  const normalizedPath = endpointUrl.pathname.replace(/\/$/, "");
  const endpoint = `${endpointUrl.origin}${normalizedPath}`;
  if (endpointUrl.protocol !== "https:" || endpointUrl.hostname !== "backend.aisensy.com" || normalizedPath !== "/campaign/t1/api/v2" || endpointUrl.search || endpointUrl.hash) {
    logDelivery("aisensy_configuration_invalid", {
      jobId: jobId.toString(),
      diagnostic,
      endpoint,
      expectedEndpoint: AISENSY_API_V2_URL,
      reason: "unexpected_endpoint",
    });
    return { sent: 0, total: registration.selected_events.length, errors: ["WhatsApp delivery is temporarily unavailable."] };
  }

  let destination: string;
  try {
    destination = toAiSensyDestination(registration.whatsapp_number);
  } catch {
    logDelivery("aisensy_request_rejected_locally", {
      jobId: jobId.toString(),
      reason: "invalid_indian_destination",
      destinationDigits: registration.whatsapp_number.replace(/\D/g, "").length,
    });
    return { sent: 0, total: registration.selected_events.length, errors: ["WhatsApp number is invalid. Please update the registered number."] };
  }

  const results = await Promise.all(registration.selected_events.map(async (invitation) => {
    const startedAt = Date.now();
    try {
      // Build the media URL on the same deployment that accepted this registration.
      const base = origin || process.env.NEXTAUTH_URL;
      if (!base) {
        logDelivery("aisensy_image_preflight_failed", {
          jobId: jobId.toString(),
          event: invitation,
          diagnostic,
          campaignName,
          reason: "public_origin_missing",
        });
        return false;
      }
      const publicBase = new URL(base);
      if (publicBase.protocol !== "https:" || /^(localhost|127\.|0\.0\.0\.0|\[::1\])$/i.test(publicBase.hostname)) {
        logDelivery("aisensy_image_preflight_failed", {
          jobId: jobId.toString(),
          event: invitation,
          diagnostic,
          campaignName,
          reason: "public_https_origin_required",
        });
        return false;
      }
      const qrData = new URL(`/scan?code=${encodeURIComponent(registration.qr_code)}`, base).toString();
      const token = sealInvitationLink({
        name: registration.name,
        qrCode: registration.qr_code,
        qrData,
        invitation,
        expiresAt: Date.now() + 14 * 24 * 60 * 60 * 1000,
      });
      const imageUrl = new URL("/api/invitation-image", base);
      imageUrl.searchParams.set("token", token);
      imageUrl.searchParams.set("v", randomUUID());
      const mediaUrl = imageUrl.toString();
      const mediaUrlFingerprint = createHash("sha256").update(mediaUrl).digest("hex").slice(0, 16);
      const filename = `NSICON-2026-${invitation}.jpg`;
      if (!filename.toLowerCase().endsWith(".jpg") || new URL(mediaUrl).protocol !== "https:") {
        logDelivery("aisensy_image_preflight_failed", {
          jobId: jobId.toString(),
          event: invitation,
          diagnostic,
          campaignName,
          reason: "invalid_media_url_or_filename",
        });
        return false;
      }
      const imageResponse = await fetch(mediaUrl, {
        method: "GET",
        headers: { Accept: "image/jpeg" },
        signal: AbortSignal.timeout(15000),
      });
      const imageContentType = imageResponse.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
      const imageLayoutVersion = imageResponse.headers.get("x-nsicon-image-layout");
      const imageBytes = Buffer.from(await imageResponse.arrayBuffer());
      const isJpeg = imageBytes.length >= 3 && imageBytes[0] === 0xff && imageBytes[1] === 0xd8 && imageBytes[2] === 0xff;
      if (
        !imageResponse.ok ||
        imageContentType !== "image/jpeg" ||
        !isJpeg ||
        imageLayoutVersion !== INVITATION_IMAGE_LAYOUT_VERSION
      ) {
        logDelivery("aisensy_image_preflight_failed", {
          jobId: jobId.toString(),
          event: invitation,
          diagnostic,
          campaignName,
          mediaUrlFingerprint,
          httpStatus: imageResponse.status,
          contentType: imageContentType || "missing",
          imageLayoutVersion: imageLayoutVersion || "missing",
          imageBytes: imageBytes.length,
          reason: !imageResponse.ok
            ? "image_url_not_accessible"
            : imageContentType !== "image/jpeg"
              ? "unexpected_content_type"
              : !isJpeg
                ? "invalid_jpeg_data"
                : "stale_image_renderer_deployment",
        });
        return false;
      }
      logDelivery("aisensy_image_preflight_succeeded", {
        jobId: jobId.toString(),
        event: invitation,
        diagnostic,
        campaignName,
        mediaUrlFingerprint,
        httpStatus: imageResponse.status,
        contentType: imageContentType,
        imageLayoutVersion,
        imageBytes: imageBytes.length,
        filename,
      });
      // This ordering matches the supplied approved template:
      // Dear {{1}}, Greetings from {{2}}, see your {{3}} attached, Thanks {{4}}.
      const eventCategory = invitation === "banquet"
        ? "Banquet Dinner Invitation"
        : `${INVITATION_OPTIONS[invitation].title} Invitation`;
      const templateParams = [
        registration.name, // {{1}} Invitee name
        "NSICON 2026", // {{2}} Greeting organization
        eventCategory, // {{3}} Selected invitation category
        "NSICON 2026", // {{4}} Signature organization
      ];
      const payload = {
        apiKey,
        campaignName,
        destination,
        userName: registration.name,
        source: "NSICON 2026 invitations",
        templateParams,
        media: { url: mediaUrl, filename },
      };
      const requestLog = {
        jobId: jobId.toString(),
        event: invitation,
        diagnostic,
        apiKeyConfigured: true,
        campaignName,
        endpoint,
        destination: maskDestination(destination),
        templateParamCount: templateParams.length,
        mediaAttached: Boolean(payload.media),
        mediaUrlFingerprint,
        payloadFields: Object.keys(payload).filter((field) => field !== "apiKey"),
      };
      logDelivery("aisensy_request_initiated", requestLog);
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20000),
      });
      const responseText = await response.text();
      const responseDurationMs = Date.now() - startedAt;
      const safeBody = sanitizeAiSensyResponse(responseText, [apiKey, destination, registration.whatsapp_number, registration.name, registration.email, registration.qr_code, mediaUrl, token]);
      const providerTraceId = getAiSensyTraceId(responseText);
      logDelivery("aisensy_response_received", {
        ...requestLog,
        httpStatus: response.status,
        durationMs: responseDurationMs,
        providerTraceId,
        providerResponseBody: safeBody,
      });
      if (!response.ok) {
        const normalizedResponse = safeBody.toLowerCase();
        const failureType = normalizedResponse.includes("no plan active on assistant")
          ? "subscription_or_assistant_configuration_requires_verification"
          : normalizedResponse.includes("api key") || normalizedResponse.includes("apikey")
            ? "api_key_rejected"
            : normalizedResponse.includes("campaign") && /(live|active|not found|invalid)/.test(normalizedResponse)
              ? "campaign_status_or_configuration_rejected"
              : normalizedResponse.includes("parameter") || normalizedResponse.includes("template")
                ? "template_parameters_or_configuration_rejected"
                : "provider_rejected_request";
        logDelivery("aisensy_request_rejected", {
          ...requestLog,
          httpStatus: response.status,
          durationMs: responseDurationMs,
          providerTraceId,
          failureType,
        });
        return false;
      }
      return true;
    } catch (error) {
      logDelivery("aisensy_request_failed", {
        jobId: jobId.toString(),
        event: invitation,
        diagnostic,
        campaignName,
        endpoint,
        destination: maskDestination(destination),
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.name : "UnknownError",
      });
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

export function sendWhatsAppForBulk(registration: Registration, origin: string) {
  const normalizedRegistration = {
    ...registration,
    selected_events: normalizeInvitationIds(registration),
  };
  return sendWhatsApp(normalizedRegistration, origin, new ObjectId());
}

export async function sendSingleWhatsAppDiagnostic(registration: Registration, origin: string, invitation: InvitationId) {
  if (!registration.selected_events.includes(invitation)) {
    throw new Error("The diagnostic event must be selected on the registration.");
  }
  const diagnosticRegistration = { ...registration, selected_events: [invitation] };
  return sendWhatsApp(diagnosticRegistration, origin, new ObjectId(), true);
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
  const registrations = database.collection<Registration>("nsicon_invitations");
  const storedRegistration = await registrations.findOne({ _id: job.registration_id })
    ?? await registrations.findOne({ _id: job.registration_id.toString() } as Filter<Registration>);
  if (!storedRegistration) {
    await jobs.updateOne({ _id: job._id }, { $set: { status: "failed", finished_at: new Date(), failure_reason: "Registration not found." } });
    logDelivery("delivery_job_failed", { jobId, reason: "registration_not_found" });
    return;
  }

  // CSV imports may store selected_events as selected_events[0], [1], etc.
  const registration: Registration = {
    ...storedRegistration,
    selected_events: normalizeInvitationIds(storedRegistration),
  };
  if (!registration.selected_events.length) {
    await jobs.updateOne({ _id: job._id }, { $set: { status: "failed", finished_at: new Date(), failure_reason: "Registration has no valid invitation categories." } });
    logDelivery("delivery_job_failed", { jobId, reason: "registration_events_missing" });
    return;
  }

  const qrData = new URL(`/scan?code=${encodeURIComponent(registration.qr_code)}`, process.env.NEXTAUTH_URL || job.origin).toString();
  const emailTask = (async () => {
    let pdf: Buffer;
    try {
      pdf = await createInvitationPdf(registration.name, qrData, EMAIL_INVITATION_PAGES);
    } catch (error) {
      logDelivery("invitation_pdf_failed", {
        jobId,
        error: error instanceof Error ? error.name : "UnknownError",
      });
      throw new Error("Invitation PDF generation failed.");
    }
    logDelivery("invitation_pdf_ready", { jobId, pdfBytes: pdf.byteLength, events: EMAIL_INVITATION_PAGES.length });
    return sendEmail(registration, pdf, job._id);
  })();

  const [emailOutcome, whatsappOutcome] = await Promise.allSettled([
    emailTask,
    sendWhatsApp(registration, job.origin, job._id),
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

async function runInvitationDeliveryJob(jobId: string) {
  try {
    await processInvitationDeliveryJob(jobId);
  } catch (firstError) {
    logDelivery("background_delivery_worker_retrying", {
      jobId,
      error: firstError instanceof Error ? firstError.name : "UnknownError",
    });
    await delay(1000);
    try {
      await processInvitationDeliveryJob(jobId);
    } catch (error) {
      logDelivery("background_delivery_worker_failed", {
        jobId,
        error: error instanceof Error ? error.name : "UnknownError",
      });
    }

    try {
      const database = await getDatabase();
      await database.collection<DeliveryJob>("nsicon_delivery_jobs").updateOne(
        { _id: new ObjectId(jobId), status: "processing" },
        { $set: { status: "unknown", email_status: "unknown", finished_at: new Date() } },
      );
    } catch {
      logDelivery("background_delivery_status_update_failed", { jobId });
    }
  }
}

export function scheduleInvitationDeliveryJob(jobId: string) {
  const deliveryTask = runInvitationDeliveryJob(jobId);
  if (process.env.VERCEL) {
    waitUntil(deliveryTask);
  } else {
    void deliveryTask;
  }
}

export async function createInvitationDeliveryJob(registrationId: ObjectId | string, origin: string) {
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

  scheduleInvitationDeliveryJob(jobId.toString());
  return jobId;
}
