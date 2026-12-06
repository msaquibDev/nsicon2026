import { NextRequest, NextResponse } from "next/server";
import { createInvitationPdf, openInvitationLink } from "@/lib/invitation-pdf";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    const token = request.nextUrl.searchParams.get("token");
    if (!token) return NextResponse.json({ error: "Invitation link is missing." }, { status: 400 });
    const invitation = openInvitationLink(token);
    const pdf = await createInvitationPdf(invitation.name, invitation.qrData, [invitation.invitation]);
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="NSICON-2026-${invitation.invitation}.pdf"`,
        "Cache-Control": "private, no-store, max-age=0",
      },
    });
  } catch {
    return NextResponse.json({ error: "This invitation link is invalid or has expired." }, { status: 410 });
  }
}
