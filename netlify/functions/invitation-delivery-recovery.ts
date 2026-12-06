import { dispatchQueuedInvitationJobs } from "../../lib/invitation-delivery";

export default async function handler() {
  const origin = process.env.URL || process.env.DEPLOY_PRIME_URL;
  if (!origin) {
    console.error(JSON.stringify({ service: "invitation-delivery", event: "recovery_missing_site_url", timestamp: new Date().toISOString() }));
    return;
  }
  await dispatchQueuedInvitationJobs(origin);
}

export const config = { schedule: "* * * * *" };
