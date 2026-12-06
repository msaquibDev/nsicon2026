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
  { qrX: 222, qrY: 276, nameX: 347, nameY: 321, nameWidth: 425, nameSize: 18 },
  { qrX: 250, qrY: 185, nameX: 370, nameY: 236, nameWidth: 410, nameSize: 18 },
  { qrX: 216, qrY: 210, nameX: 347, nameY: 252, nameWidth: 425, nameSize: 18 },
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
  const bold = await output.embedFont(StandardFonts.HelveticaBold);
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
  const displayName = cleanedName.toUpperCase();

  for (const invitation of invitations) {
    const pageIndex = INVITATION_OPTIONS[invitation].page;
    const [page] = await output.copyPages(source, [pageIndex]);
    output.addPage(page);
    const position = flyerPositions[pageIndex];
    const pageWidth = page.getWidth();
    const nameFontSize = fitFontSize(displayName, bold, position.nameWidth, position.nameSize);

    // The source has a sample name in this line. Paint over the sample, then print the invitee.
    page.drawRectangle({
      x: position.nameX - 4,
      y: position.nameY - 5,
      width: Math.min(position.nameWidth + 12, pageWidth - position.nameX + 4),
      height: 25,
      color: rgb(0.98, 0.965, 0.925),
    });
    page.drawText(displayName, {
      x: position.nameX,
      y: position.nameY,
      size: nameFontSize,
      font: bold,
      color: rgb(0.24, 0.16, 0.12),
      maxWidth: position.nameWidth,
    });

    // Place the entry QR inside the printed square on each flyer.
    const qrSize = 102;
    page.drawRectangle({
      x: position.qrX - 2,
      y: position.qrY - 2,
      width: qrSize + 4,
      height: qrSize + 4,
      color: rgb(1, 1, 1),
    });
    page.drawImage(qr, { x: position.qrX, y: position.qrY, width: qrSize, height: qrSize });

    // Banquet's artwork also contains a literal "Name of Invitee" above its body text.
    if (pageIndex === 0) {
      page.drawRectangle({
        x: 211,
        y: 816,
        width: 240,
        height: 22,
        color: rgb(0.94, 0.96, 0.98),
      });
      const topSize = fitFontSize(displayName, regular, 220, 15);
      page.drawText(cleanedName, {
        x: 216,
        y: 820,
        size: topSize,
        font: regular,
        color: rgb(0.20, 0.25, 0.32),
        maxWidth: 220,
      });
    }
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
