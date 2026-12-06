import Link from "next/link";
import { CheckCircle2, CircleHelp, TicketCheck } from "lucide-react";
import { getDatabase } from "@/lib/mongodb";
import { INVITATION_OPTIONS, InvitationId } from "@/lib/invitation-pdf";

export const dynamic = "force-dynamic";

type ScanPageProps = {
  searchParams: { code?: string | string[] };
};

type InvitationRecord = {
  name: string;
  qr_code: string;
  selected_events: InvitationId[];
  status: string;
};

export default async function ScanPage({ searchParams }: ScanPageProps) {
  const code = typeof searchParams.code === "string" ? searchParams.code.trim().toUpperCase() : "";
  let invitation: InvitationRecord | null = null;

  if (/^NSI26-(?:\d{2,}|[A-F0-9]{20})$/.test(code)) {
    const collection = (await getDatabase()).collection<InvitationRecord>("nsicon_invitations");
    invitation = await collection.findOne(
      { qr_code: code },
      { projection: { name: 1, qr_code: 1, selected_events: 1, status: 1, _id: 0 } },
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f4f7fa] px-4 py-10 text-slate-800">
      <section className="w-full max-w-lg rounded-3xl border border-slate-200 bg-white p-7 text-center shadow-xl sm:p-10">
        {invitation ? (
          <>
            <CheckCircle2 className="mx-auto h-14 w-14 text-emerald-600" />
            <p className="mt-5 text-xs font-semibold uppercase tracking-[0.18em] text-emerald-700">Invitation verified</p>
            <h1 className="mt-2 text-3xl font-semibold text-slate-900">Welcome, {invitation.name}</h1>
            <p className="mt-3 text-sm text-slate-500">This QR code is registered for:</p>
            <ul className="mt-5 space-y-2 text-left">
              {invitation.selected_events.map((event) => (
                <li key={event} className="flex items-center gap-3 rounded-xl bg-blue-50 px-4 py-3 font-medium text-slate-800">
                  <TicketCheck className="h-5 w-5 shrink-0 text-[#526aa7]" />
                  {INVITATION_OPTIONS[event]?.title || event}
                </li>
              ))}
            </ul>
            <p className="mt-5 rounded-xl bg-slate-50 px-4 py-3 font-mono text-sm text-slate-600">Entry code: {invitation.qr_code}</p>
            <p className="mt-4 text-sm text-slate-500">Please show this verified invitation at the event entrance.</p>
          </>
        ) : (
          <>
            <CircleHelp className="mx-auto h-14 w-14 text-amber-500" />
            <h1 className="mt-5 text-2xl font-semibold text-slate-900">Invitation not found</h1>
            <p className="mt-2 text-sm leading-6 text-slate-500">This QR code is invalid or the invitation has not been registered. Please contact the event organizers.</p>
          </>
        )}
        <Link href="/" className="mt-7 inline-flex rounded-xl bg-[#4663a8] px-5 py-3 text-sm font-semibold text-white transition hover:bg-[#3b5594]">Return to NSICON 2026</Link>
      </section>
    </main>
  );
}
