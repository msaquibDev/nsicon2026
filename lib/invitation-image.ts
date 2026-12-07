import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import QRCode from "qrcode";
import type { InvitationId } from "@/lib/invitation-pdf";

const flyerImages: Record<InvitationId, string> = {
  banquet: "banquet.jpg",
  gala: "gala dinner.jpg",
  inaugural: "inaugural dinner.jpg",
};

const flyerOverlays: Record<
  InvitationId,
  {
    nameX: number;
    nameY: number;
    nameWidth: number;
    nameFontSize: number;
    nameLineHeight: number;
    nameMaxChars: number;
    nameColor: string;
    qrX: number;
    qrY: number;
    qrSize: number;
  }
> = {
  // These positions use the clear lower section on each separate flyer.
  banquet: {
    nameX: 150,
    nameY: 1420,
    nameWidth: 650,
    nameFontSize: 32,
    nameLineHeight: 38,
    nameMaxChars: 36,
    nameColor: "#28344a",
    qrX: 850,
    qrY: 1310,
    qrSize: 220,
  },
  gala: {
    nameX: 120,
    nameY: 1610,
    nameWidth: 820,
    nameFontSize: 24,
    nameLineHeight: 29,
    nameMaxChars: 54,
    nameColor: "#302333",
    qrX: 990,
    qrY: 1500,
    qrSize: 165,
  },
  inaugural: {
    nameX: 80,
    nameY: 1460,
    nameWidth: 740,
    nameFontSize: 30,
    nameLineHeight: 36,
    nameMaxChars: 42,
    nameColor: "#6b2b22",
    qrX: 875,
    qrY: 1390,
    qrSize: 220,
  },
};

function escapeXml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[character] || character,
  );
}

function toTitleCase(value: string) {
  return value
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("en")
    .replace(
      /(^|[\s'’\-])([\p{L}])/gu,
      (_match, separator: string, letter: string) =>
        `${separator}${letter.toLocaleUpperCase("en")}`,
    );
}

function wrapName(name: string, maxChars: number) {
  const words = name.trim().replace(/\s+/g, " ").split(" ");
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    let remaining = word;
    while (remaining.length > maxChars) {
      if (line) {
        lines.push(line);
        line = "";
      }
      lines.push(remaining.slice(0, maxChars));
      remaining = remaining.slice(maxChars);
    }
    if (line && `${line} ${remaining}`.length > maxChars) {
      lines.push(line);
      line = remaining;
    } else line = line ? `${line} ${remaining}` : remaining;
  }
  if (line) lines.push(line);
  return lines;
}

function createNameOverlay(name: string, invitation: InvitationId) {
  const position = flyerOverlays[invitation];
  const lines = wrapName(toTitleCase(name), position.nameMaxChars);
  const text = lines
    .map(
      (line, index) =>
        `<tspan x="${position.nameX}" dy="${index === 0 ? 0 : position.nameLineHeight}">${escapeXml(line)}</tspan>`,
    )
    .join("");
  return Buffer.from(
    `<svg width="1200" height="1711" xmlns="http://www.w3.org/2000/svg"><text x="${position.nameX}" y="${position.nameY}" fill="${position.nameColor}" font-family="Arial,Helvetica,sans-serif" font-size="${position.nameFontSize}" font-weight="700">${text}</text></svg>`,
  );
}

export async function createInvitationImage(
  name: string,
  qrData: string,
  invitation: InvitationId,
) {
  const imagePath = path.join(process.cwd(), "public", flyerImages[invitation]);
  const source = await readFile(imagePath);
  const position = flyerOverlays[invitation];
  const qr = await QRCode.toBuffer(qrData, {
    type: "png",
    width: position.qrSize,
    margin: 3,
    errorCorrectionLevel: "H",
    color: { dark: "#111827", light: "#FFFFFF" },
  });
  const flyer = sharp(source);
  const metadata = await flyer.metadata();
  if (
    !metadata.width ||
    !metadata.height ||
    position.qrX + position.qrSize > metadata.width ||
    position.qrY + position.qrSize > metadata.height
  ) {
    throw new Error(`Invitation image layout is invalid for ${invitation}.`);
  }

  return flyer
    .composite([
      { input: createNameOverlay(name, invitation), left: 0, top: 0 },
      { input: qr, left: position.qrX, top: position.qrY },
    ])
    .jpeg({ quality: 95, mozjpeg: true })
    .toBuffer();
}
