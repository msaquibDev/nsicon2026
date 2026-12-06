"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.openInvitationLink = exports.sealInvitationLink = exports.createInvitationPdf = exports.INVITATION_OPTIONS = void 0;
const promises_1 = require("node:fs/promises");
const node_path_1 = __importDefault(require("node:path"));
const node_crypto_1 = require("node:crypto");
const pdf_lib_1 = require("pdf-lib");
const qrcode_1 = __importDefault(require("qrcode"));
exports.INVITATION_OPTIONS = {
    banquet: { title: "Banquet", page: 0 },
    gala: { title: "Gala Dinner", page: 1 },
    inaugural: { title: "Inaugural Dinner", page: 2 },
};
const flyerPositions = [
    { qrBoxX: 222, qrBoxY: 276, qrBoxSize: 108 },
    { qrBoxX: 250, qrBoxY: 179, qrBoxSize: 104 },
    { qrBoxX: 220, qrBoxY: 208, qrBoxSize: 104 },
];
const inviteeNamePositions = [
    { x: 216, y: 820, patchX: 211, patchY: 816, patchWidth: 240, patchHeight: 22, textWidth: 220, size: 15, color: (0, pdf_lib_1.rgb)(0.94, 0.96, 0.98), align: "left" },
    { x: 430, y: 989, patchX: 370, patchY: 984, patchWidth: 120, patchHeight: 20, textWidth: 400, size: 14, color: (0, pdf_lib_1.rgb)(0.91, 0.80, 0.94), align: "center" },
    { x: 216, y: 857, patchX: 211, patchY: 852, patchWidth: 130, patchHeight: 24, textWidth: 220, size: 15, color: (0, pdf_lib_1.rgb)(0.98, 0.965, 0.925), align: "left" },
];
function fitFontSize(text, font, maxWidth, size) {
    let result = size;
    while (result > 9 && font.widthOfTextAtSize(text, result) > maxWidth)
        result -= 0.5;
    return result;
}
async function createInvitationPdf(name, qrData, invitations) {
    const sourceBytes = await (0, promises_1.readFile)(node_path_1.default.join(process.cwd(), "public", "Invitation.pdf"));
    const source = await pdf_lib_1.PDFDocument.load(sourceBytes);
    const output = await pdf_lib_1.PDFDocument.create();
    const regular = await output.embedFont(pdf_lib_1.StandardFonts.Helvetica);
    const qrBytes = await qrcode_1.default.toBuffer(qrData, {
        type: "png",
        width: 420,
        margin: 1,
        errorCorrectionLevel: "H",
        color: { dark: "#111827", light: "#FFFFFF" },
    });
    const qr = await output.embedPng(qrBytes);
    const cleanedName = name.trim().replace(/\s+/g, " ");
    for (const invitation of invitations) {
        const pageIndex = exports.INVITATION_OPTIONS[invitation].page;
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
            color: (0, pdf_lib_1.rgb)(0.20, 0.25, 0.32),
            maxWidth: header.textWidth,
        });
    }
    return Buffer.from(await output.save());
}
exports.createInvitationPdf = createInvitationPdf;
function encryptionKey() {
    const secret = process.env.NEXTAUTH_SECRET;
    if (!secret)
        throw new Error("NEXTAUTH_SECRET must be configured to create invitation links.");
    return (0, node_crypto_1.createHash)("sha256").update(secret).digest();
}
function sealInvitationLink(payload) {
    const iv = (0, node_crypto_1.randomBytes)(12);
    const cipher = (0, node_crypto_1.createCipheriv)("aes-256-gcm", encryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
}
exports.sealInvitationLink = sealInvitationLink;
function openInvitationLink(token) {
    const bytes = Buffer.from(token, "base64url");
    if (bytes.length < 29)
        throw new Error("Invalid invitation link.");
    const decipher = (0, node_crypto_1.createDecipheriv)("aes-256-gcm", encryptionKey(), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const data = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    const payload = JSON.parse(data.toString("utf8"));
    if (!Object.hasOwn(exports.INVITATION_OPTIONS, payload.invitation) || payload.expiresAt < Date.now()) {
        throw new Error("This invitation link has expired.");
    }
    return payload;
}
exports.openInvitationLink = openInvitationLink;
