import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import QRCode from "qrcode";
import type { InvitationId } from "@/lib/invitation-pdf";

type Sharp = typeof import("sharp").default;
let sharpInstance: Promise<Sharp> | undefined;
export const INVITATION_IMAGE_LAYOUT_VERSION = "event-name-heading-v3";

async function getSharp() {
  sharpInstance ??= (async () => {
    if (process.platform === "linux") {
      const fontDirectory = path.join(process.cwd(), "public", "fonts", "noto-sans");
      const configDirectory = path.join(tmpdir(), "nsicon-fontconfig");
      const cacheDirectory = path.join(configDirectory, "cache");
      await mkdir(cacheDirectory, { recursive: true });
      const fontConfig = [
        "<?xml version=\"1.0\"?>",
        "<fontconfig>",
        `  <dir>${fontDirectory.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</dir>`,
        `  <cachedir>${cacheDirectory.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</cachedir>`,
        "  <config><rescan><int>0</int></rescan></config>",
        "</fontconfig>",
      ].join("\n");
      const configFile = path.join(configDirectory, "fonts.conf");
      await writeFile(configFile, fontConfig, "utf8");
      process.env.FONTCONFIG_PATH = configDirectory;
      process.env.FONTCONFIG_FILE = configFile;
    }
    return (await import("sharp")).default;
  })();
  return await sharpInstance;
}

const flyerImages: Record<InvitationId, string> = {
  banquet: "banquet.jpg",
  gala: "gala dinner.jpg",
  inaugural: "inaugural dinner1.jpg",
};

const flyerOverlays: Record<
  InvitationId,
  {
    nameX: number;
    nameTop: number;
    nameWidth: number;
    nameFontSize: number;
    nameMinFontSize: number;
    nameLineHeight: number;
    nameMaxHeight: number;
    nameMaxChars: number;
    nameAlign: "left" | "centre";
    nameColor: string;
    qrX: number;
    qrY: number;
    qrSize: number;
  }
> = {
  // Place each name immediately above the invitation copy on its flyer.
  banquet: {
    nameX: 150,
    nameTop: 360,
    nameWidth: 830,
    nameFontSize: 42,
    nameMinFontSize: 22,
    nameLineHeight: 48,
    nameMaxHeight: 72,
    nameMaxChars: 52,
    nameAlign: "left",
    nameColor: "#28344a",
    qrX: 850,
    qrY: 1310,
    qrSize: 220,
  },
  gala: {
    nameX: 315,
    nameTop: 80,
    nameWidth: 570,
    nameFontSize: 38,
    nameMinFontSize: 20,
    nameLineHeight: 43,
    nameMaxHeight: 84,
    nameMaxChars: 34,
    nameAlign: "centre",
    nameColor: "#302333",
    qrX: 990,
    qrY: 1500,
    qrSize: 165,
  },
  inaugural: {
    nameX: 80,
    nameTop: 268,
    nameWidth: 820,
    nameFontSize: 40,
    nameMinFontSize: 16,
    nameLineHeight: 46,
    nameMaxHeight: 70,
    nameMaxChars: 36,
    nameAlign: "left",
    nameColor: "#6b2b22",
    qrX: 790,
    qrY: 1370,
    qrSize: 180,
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
      /(^|[\s'\u2019\-])([\p{L}])/gu,
      (_match, separator: string, letter: string) =>
        `${separator}${letter.toLocaleUpperCase("en")}`,
    );
}

function splitGraphemes(value: string) {
  return Array.from(new Intl.Segmenter("en", { granularity: "grapheme" }).segment(value), (part) => part.segment);
}

function wrapName(name: string, maxChars: number) {
  const words = name.trim().replace(/\s+/g, " ").split(" ");
  const lines: string[] = [];
  let line: string[] = [];
  for (const word of words) {
    const remaining = splitGraphemes(word);
    while (remaining.length > maxChars) {
      if (line.length) {
        lines.push(line.join(""));
        line = [];
      }
      lines.push(remaining.splice(0, maxChars).join(""));
    }
    if (line.length && line.length + 1 + remaining.length > maxChars) {
      lines.push(line.join(""));
      line = remaining;
    } else line = line.length ? [...line, " ", ...remaining] : remaining;
  }
  if (line.length) lines.push(line.join(""));
  return lines;
}

async function createNameOverlay(name: string, invitation: InvitationId) {
  const sharp = await getSharp();
  const position = flyerOverlays[invitation];
  const lines = wrapName(toTitleCase(name), position.nameMaxChars);
  const text = `<span foreground="${position.nameColor}">${lines.map(escapeXml).join("\n")}</span>`;
  const fontFile = path.join(process.cwd(), "public", "fonts", "noto-sans", "NotoSans-Bold.ttf");
  for (let fontSize = position.nameFontSize; fontSize >= position.nameMinFontSize; fontSize -= 2) {
    const overlay = await sharp({
      text: {
        text,
        font: `Noto Sans Bold ${fontSize}`,
        fontfile: fontFile,
        width: position.nameWidth,
        spacing: Math.round(position.nameLineHeight * fontSize / position.nameFontSize),
        align: position.nameAlign,
        rgba: true,
        wrap: "word-char",
        dpi: 72,
      },
    }).png().toBuffer();
    const metadata = await sharp(overlay).metadata();
    if (metadata.height && metadata.height <= position.nameMaxHeight) return overlay;
  }
  throw new Error(`Invitee name does not fit the ${invitation} invitation layout.`);
}

export async function createInvitationImage(
  name: string,
  qrData: string,
  invitation: InvitationId,
) {
  const sharp = await getSharp();
  const displayName = toTitleCase(name || "");
  if (!displayName) {
    throw new Error("Invitee name is required to generate a personalized invitation image.");
  }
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
      {
        input: await createNameOverlay(displayName, invitation),
        left: position.nameX,
        top: position.nameTop,
      },
      { input: qr, left: position.qrX, top: position.qrY },
    ])
    .jpeg({ quality: 95, mozjpeg: true })
    .toBuffer();
}
