import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import QRCode from "qrcode";
import type { InvitationId } from "@/lib/invitation-pdf";

type Sharp = typeof import("sharp").default;
let sharpInstance: Promise<Sharp> | undefined;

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
  return sharp({
    text: {
      text,
      font: `Noto Sans Bold ${position.nameFontSize}`,
      fontfile: fontFile,
      width: position.nameWidth,
      spacing: position.nameLineHeight,
      rgba: true,
      wrap: "word-char",
      dpi: 72,
    },
  }).png().toBuffer();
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
        top: Math.max(0, position.nameY - position.nameFontSize),
      },
      { input: qr, left: position.qrX, top: position.qrY },
    ])
    .jpeg({ quality: 95, mozjpeg: true })
    .toBuffer();
}
