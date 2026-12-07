import { NextRequest, NextResponse } from "next/server";
import { createInvitationImage, INVITATION_IMAGE_LAYOUT_VERSION } from "@/lib/invitation-image";
import { openInvitationLink } from "@/lib/invitation-pdf";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    const token = request.nextUrl.searchParams.get("token");
    if (!token) return NextResponse.json({ error: "Invitation link is missing." }, { status: 400 });
    const invitation = openInvitationLink(token);
    const image = await createInvitationImage(invitation.name, invitation.qrData, invitation.invitation);
    return new NextResponse(new Uint8Array(image), {
      headers: {
        "Content-Type": "image/jpeg",
        "X-NSICON-Image-Layout": INVITATION_IMAGE_LAYOUT_VERSION,
        "Content-Disposition": `inline; filename="NSICON-2026-${invitation.invitation}.jpg"`,
        "Cache-Control": "private, no-store, no-cache, max-age=0, must-revalidate",
        "Surrogate-Control": "no-store",
        "Pragma": "no-cache",
        "Expires": "0",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "This invitation image link is invalid or has expired." }, { status: 410 });
  }
}
