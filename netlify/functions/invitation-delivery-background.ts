import { processInvitationDeliveryJob } from "../../lib/invitation-delivery";

export default async function handler(request: Request) {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  let body: { jobId?: string };
  try {
    body = await request.json() as { jobId?: string };
  } catch {
    return new Response("Invalid request", { status: 400 });
  }
  if (!body.jobId) return new Response("Missing delivery job id", { status: 400 });

  await processInvitationDeliveryJob(body.jobId);
  return new Response(null, { status: 202 });
}

export const config = { background: true };
