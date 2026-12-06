import { dispatchQueuedInvitationJobs } from "../../lib/invitation-delivery";

export default async function handler() {
  await dispatchQueuedInvitationJobs();
}

export const config = { schedule: "* * * * *" };
