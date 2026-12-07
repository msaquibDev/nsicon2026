import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { createInvitationImage } from "@/lib/invitation-image";

export const INVITATION_OPTIONS = {
  banquet: { title: "Banquet", page: 0 },
  gala: { title: "Gala Dinner", page: 1 },
  inaugural: { title: "Inaugural Dinner", page: 2 },
} as const;

export type InvitationId = keyof typeof INVITATION_OPTIONS;

/** Accept both the app's event array and MongoDB CSV imports with flattened fields. */
export function normalizeInvitationIds(value: unknown): InvitationId[] {
  const allowed = new Set<string>(Object.keys(INVITATION_OPTIONS));
  const ids: InvitationId[] = [];
  const add = (candidate: unknown) => {
    if (typeof candidate === "string") {
      const id = candidate.trim().toLowerCase();
      if (allowed.has(id) && !ids.includes(id as InvitationId)) ids.push(id as InvitationId);
    }
  };

  if (Array.isArray(value)) {
    value.forEach(add);
    return ids;
  }

  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.selected_events)) {
      record.selected_events.forEach(add);
      return ids;
    }
    for (let index = 0; index < 10; index += 1) add(record[`selected_events[${index}]`]);
  }
  return ids;
}

export async function createInvitationPdf(name: string, qrData: string, invitations: InvitationId[]) {
  const output = await PDFDocument.create();
  const pageWidth = 859.8898;
  for (const invitation of invitations) {
    const jpegBytes = await createInvitationImage(name, qrData, invitation);
    const image = await output.embedJpg(jpegBytes);
    const imageHeight = pageWidth * image.height / image.width;
    const page = output.addPage([pageWidth, imageHeight]);
    page.drawImage(image, { x: 0, y: 0, width: pageWidth, height: imageHeight });
  }
  return Buffer.from(await output.save({ useObjectStreams: true }));
}

function encryptionKey() {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error("NEXTAUTH_SECRET must be configured to create invitation links.");
  return createHash("sha256").update(secret).digest();
}

export function sealInvitationLink(payload: { name: string; qrCode: string; qrData: string; invitation: InvitationId; expiresAt: number }) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
}

export function openInvitationLink(token: string) {
  const bytes = Buffer.from(token, "base64url");
  if (bytes.length < 29) throw new Error("Invalid invitation link.");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  const data = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
  const payload = JSON.parse(data.toString("utf8")) as {
    name: string;
    qrCode: string;
    qrData: string;
    invitation: InvitationId;
    expiresAt: number;
  };
  if (!Object.hasOwn(INVITATION_OPTIONS, payload.invitation) || payload.expiresAt < Date.now()) {
    throw new Error("This invitation link has expired.");
  }
  return payload;
}
