import { readFile } from "node:fs/promises";
import path from "node:path";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { PDFDocument, PDFFont, StandardFonts, rgb } from "pdf-lib";
import QRCode from "qrcode";

export const INVITATION_OPTIONS = {
  banquet: { title: "Banquet", page: 0 },
  gala: { title: "Gala Dinner", page: 1 },
  inaugural: { title: "Inaugural Dinner", page: 2 },
} as const;

export type InvitationId = keyof typeof INVITATION_OPTIONS;

const flyerPositions = [
  { qrBoxX: 222, qrBoxY: 276, qrBoxSize: 108 },
  { qrBoxX: 250, qrBoxY: 179, qrBoxSize: 104 },
  { qrBoxX: 220, qrBoxY: 208, qrBoxSize: 104 },
] as const;

const inviteeNamePositions = [
  { x: 216, y: 820, patchX: 211, patchY: 816, patchWidth: 240, patchHeight: 22, textWidth: 220, size: 15, color: rgb(0.94, 0.96, 0.98), align: "left" },
  { x: 430, y: 989, patchX: 370, patchY: 984, patchWidth: 120, patchHeight: 20, textWidth: 400, size: 14, color: rgb(0.91, 0.80, 0.94), align: "center" },
  { x: 216, y: 857, patchX: 211, patchY: 852, patchWidth: 130, patchHeight: 24, textWidth: 220, size: 15, color: rgb(0.98, 0.965, 0.925), align: "left" },
] as const;

function fitFontSize(text: string, font: PDFFont, maxWidth: number, size: number) {
  let result = size;
  while (result > 9 && font.widthOfTextAtSize(text, result) > maxWidth) result -= 0.5;
  return result;
}

export async function createInvitationPdf(name: string, qrData: string, invitations: InvitationId[]) {
  const sourceBytes = await readFile(path.join(process.cwd(), "public", "Invitation.pdf"));
  const source = await PDFDocument.load(sourceBytes);
  const output = await PDFDocument.create();
  const regular = await output.embedFont(StandardFonts.Helvetica);
  const qrBytes = await QRCode.toBuffer(qrData, {
    type: "png",
    width: 420,
    margin: 1,
    errorCorrectionLevel: "H",
    color: { dark: "#111827", light: "#FFFFFF" },
  });
  const qr = await output.embedPng(qrBytes);
  const cleanedName = name.trim().replace(/\s+/g, " ");

  for (const invitation of invitations) {
    const pageIndex = INVITATION_OPTIONS[invitation].page;
    const [page] = await output.copyPages(source, [pageIndex]);
    output.addPage(page);
    const position = flyerPositions[pageIndex];
    // Place the entry QR inside the printed square on each flyer.
    const qrSize = 88;
    const qrOffset = (position.qrBoxSize - qrSize) / 2;
    page.drawImage(qr, {
      x: position.qrBoxX + qrOffset,
      y: position.qrBoxY + qrOffset,
      width: qrSize,
      height: qrSize,
    });

    // Replace the printed "Name of Invitee" label in each flyer header as well.
    const header = inviteeNamePositions[pageIndex];
    page.drawRectangle({
      x: header.patchX,
      y: header.patchY,
      width: header.patchWidth,
      height: header.patchHeight,
      color: header.color,
    });
    const topSize = fitFontSize(cleanedName, regular, header.textWidth, header.size);
    const topX = header.align === "center"
      ? header.x - regular.widthOfTextAtSize(cleanedName, topSize) / 2
      : header.x;
    page.drawText(cleanedName, {
      x: topX,
      y: header.y,
      size: topSize,
      font: regular,
      color: rgb(0.20, 0.25, 0.32),
      maxWidth: header.textWidth,
    });
  }

  return Buffer.from(await output.save());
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
