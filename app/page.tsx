"use client";

import Image from "next/image";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Check, Loader2, Mail, QrCode, Utensils, Wine } from "lucide-react";

const options = [
  {
    id: "banquet",
    label: "Banquet",
    detail: "Banquet Beyond Borders and Barriers",
    icon: Utensils,
  },
  {
    id: "gala",
    label: "Gala Dinner",
    detail: "An evening of music, fine dining and celebration",
    icon: Wine,
  },
  {
    id: "inaugural",
    label: "Inaugural Dinner",
    detail: "An evening of celebration, fellowship and music",
    icon: Check,
  },
] as const;

type DeliveryResult = {
  email: { sent: boolean; queued?: boolean; error?: string };
  whatsapp: { sent: number; total: number; queued?: boolean; errors: string[] };
  qrCode?: string;
};

type LookupResult = {
  id: string;
  name: string;
  events: string[];
  qrCode: string;
};

export default function HomePage() {
  const [form, setForm] = useState({ name: "", email: "", whatsapp: "" });
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<DeliveryResult | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [lookups, setLookups] = useState<LookupResult[] | null>(null);
  const [lookupError, setLookupError] = useState("");
  const [lookupLoading, setLookupLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [resendResult, setResendResult] = useState<DeliveryResult | null>(null);

  const toggleOption = (id: string) => {
    setSelected((current) =>
      current.includes(id)
        ? current.filter((value) => value !== id)
        : [...current, id],
    );
    setResult(null);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setResult(null);
    setLookups(null);
    setResendResult(null);
    if (!selected.length) {
      setError("Select at least one invitation to continue.");
      return;
    }

    setLoading(true);
    try {
      const response = await fetch("/api/send-invitation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, selected }),
      });
      const data = await response.json();
      if (!response.ok && !data.email?.sent) {
        throw new Error(
          data.error || "We couldn't send the invitation. Please try again.",
        );
      }
      setResult(data as DeliveryResult);
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : "Something went wrong. Please try again.",
      );
    } finally {
      setLoading(false);
    }
  };

  const handleLookup = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLookupError("");
    setLookups(null);
    setResendResult(null);
    setLookupLoading(true);
    try {
      const response = await fetch("/api/send-invitation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "lookup", searchTerm }),
      });
      const data = await response.json();
      if (!response.ok)
        throw new Error(data.error || "Registration not found.");
      setLookups(data.matches as LookupResult[]);
    } catch (lookupSubmitError) {
      setLookupError(
        lookupSubmitError instanceof Error
          ? lookupSubmitError.message
          : "Search failed.",
      );
    } finally {
      setLookupLoading(false);
    }
  };

  const handleResend = async (registration: LookupResult) => {
    setLookupError("");
    setResendResult(null);
    setResending(true);
    try {
      const response = await fetch("/api/send-invitation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "resend",
          searchTerm,
          registrationId: registration.id,
        }),
      });
      const data = await response.json();
      if (!response.ok && !data.email?.sent && !data.whatsapp?.sent) {
        throw new Error(data.error || "We couldn't resend the invitation.");
      }
      setResendResult(data as DeliveryResult);
    } catch (resendError) {
      setLookupError(
        resendError instanceof Error ? resendError.message : "Resend failed.",
      );
    } finally {
      setResending(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#f4f7fa] px-4 py-8 text-slate-800 sm:py-12">
      <div className="mx-auto max-w-5xl">
        <header className="mb-8 overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm sm:mb-10">
          <div className="flex items-center justify-center px-5 py-6 sm:px-10 sm:py-8">
            <Image
              src="/nsiconbanner.png"
              alt="NSICON 2026 — 75th year celebrations of the Neurological Society of India"
              width={633}
              height={232}
              priority
              className="h-auto w-full max-w-[620px]"
            />
          </div>
          {/* <div className="bg-[#4663a8] px-5 py-5 text-center text-white sm:px-8 sm:py-6">
            <p className="text-xs font-semibold uppercase tracking-[0.24em] text-blue-100">Ahmedabad · 10 December 2026</p>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">Your invitation, made personal</h1>
            <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-blue-50 sm:text-base">
              Choose the NSICON 2026 events you’ll attend. We’ll add your name and entry QR code to each invitation.
            </p>
          </div> */}
        </header>

        <section className="mx-auto max-w-3xl rounded-3xl border border-slate-200 bg-white p-5 shadow-[0_18px_55px_-35px_rgba(30,50,90,.35)] sm:p-9">
          <div className="mb-7">
            <p className="text-sm font-semibold uppercase tracking-[0.16em] text-[#526aa7]">
              Personalized invitations
            </p>
            {/* <h2 className="mt-2 text-2xl font-semibold tracking-tight text-slate-900 sm:text-[28px]">
              Tell us where to send yours
            </h2> */}
            <p className="mt-2 text-sm leading-6 text-slate-500">
              Your selected invitations will be emailed as a PDF and sent to
              your WhatsApp number.
            </p>
            {/* <p className="mt-2 text-xs text-slate-500">
              <span className="font-semibold text-rose-600">*</span> Required
              fields
            </p> */}
          </div>

          <form onSubmit={handleSubmit} className="space-y-7">
            <div className="grid gap-5 sm:grid-cols-2">
              <div className="space-y-2 sm:col-span-2">
                <label
                  htmlFor="full-name"
                  className="text-sm font-medium text-slate-700"
                >
                  Full Name{" "}
                  <span aria-hidden="true" className="ml-1 text-rose-600">
                    *
                  </span>
                </label>
                <Input
                  id="full-name"
                  autoComplete="name"
                  value={form.name}
                  onChange={(event) =>
                    setForm({ ...form, name: event.target.value })
                  }
                  placeholder="As you’d like it printed"
                  required
                  maxLength={100}
                  className="h-12 rounded-xl border-slate-300 focus-visible:ring-[#526aa7]"
                />
              </div>
              <div className="space-y-2">
                <label
                  htmlFor="email"
                  className="flex items-center gap-2 text-sm font-medium text-slate-700"
                >
                  <Mail className="h-4 w-4 text-[#526aa7]" />
                  Email{" "}
                  <span aria-hidden="true" className="text-rose-600">
                    *
                  </span>
                </label>
                <Input
                  id="email"
                  type="email"
                  autoComplete="email"
                  value={form.email}
                  onChange={(event) =>
                    setForm({ ...form, email: event.target.value })
                  }
                  placeholder="you@example.com"
                  required
                  maxLength={254}
                  className="h-12 rounded-xl border-slate-300 focus-visible:ring-[#526aa7]"
                />
              </div>
              <div className="space-y-2">
                <label
                  htmlFor="whatsapp"
                  className="flex items-center gap-2 text-sm font-medium text-slate-700"
                >
                  <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-green-100 text-[10px] font-bold text-green-700">
                    W
                  </span>
                  WhatsApp Number{" "}
                  <span aria-hidden="true" className="text-rose-600">
                    *
                  </span>
                </label>
                <Input
                  id="whatsapp"
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  value={form.whatsapp}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      whatsapp: event.target.value
                        .replace(/\D/g, "")
                        .slice(0, 15),
                    })
                  }
                  placeholder="9876543210"
                  pattern="[0-9]{5,15}"
                  minLength={5}
                  required
                  maxLength={15}
                  className="h-12 rounded-xl border-slate-300 focus-visible:ring-[#526aa7]"
                />
                {/* <p className="text-xs text-slate-500">
                  Enter 5–15 digits only, without the country code. We’ll add +91 for WhatsApp delivery.
                </p> */}
              </div>
            </div>

            <fieldset>
              <legend className="mb-3 text-sm font-medium text-slate-700">
                Select your invitations
              </legend>
              <div className="grid gap-3">
                {options.map(({ id, label, detail, icon: Icon }) => {
                  const checked = selected.includes(id);
                  return (
                    <label
                      key={id}
                      className={`flex cursor-pointer items-start gap-4 rounded-2xl border p-4 transition-colors ${checked ? "border-[#526aa7] bg-blue-50/70" : "border-slate-200 hover:border-slate-300 hover:bg-slate-50"}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleOption(id)}
                        className="mt-1 h-4 w-4 accent-[#526aa7]"
                      />
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-[#526aa7] shadow-sm ring-1 ring-slate-200">
                        <Icon className="h-5 w-5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold text-slate-900">
                          {label}
                        </span>
                        <span className="mt-0.5 block text-sm leading-5 text-slate-500">
                          {detail}
                        </span>
                      </span>
                      {checked && (
                        <Check
                          className="mt-1 h-5 w-5 text-[#526aa7]"
                          aria-label="Selected"
                        />
                      )}
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {error && (
              <Alert variant="destructive" className="rounded-xl">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {result && (
              <Alert
                className={`rounded-xl ${result.email.sent && result.whatsapp.sent === result.whatsapp.total ? "border-green-200 bg-green-50 text-green-900" : "border-amber-200 bg-amber-50 text-amber-950"}`}
              >
                <AlertDescription>
                  <p className="font-semibold">
                    {result.email.sent
                      ? "Your invitation is on its way by email."
                      : result.email.queued
                        ? "Your invitation is queued for email delivery."
                      : "Email delivery needs attention."}
                  </p>
                  {result.email.error && (
                    <p className="mt-1">Email: {result.email.error}</p>
                  )}
                  {result.whatsapp.queued ? (
                    <p className="mt-1">WhatsApp delivery is queued.</p>
                  ) : result.whatsapp.sent === result.whatsapp.total ? (
                    <p className="mt-1">
                      All {result.whatsapp.total} selected invitation
                      {result.whatsapp.total === 1 ? "" : "s"} were sent to
                      WhatsApp.
                    </p>
                  ) : (
                    <p className="mt-1">
                      WhatsApp:{" "}
                      {result.whatsapp.errors.join(" ") ||
                        `${result.whatsapp.sent} of ${result.whatsapp.total} invitations sent.`}
                    </p>
                  )}
                  {result.qrCode && (
                    <p className="mt-2 font-mono text-xs">
                      Entry code: {result.qrCode}
                    </p>
                  )}
                </AlertDescription>
              </Alert>
            )}

            <Button
              type="submit"
              disabled={loading}
              className="h-13 w-full rounded-xl bg-[#4663a8] py-6 text-base font-semibold text-white shadow-sm transition hover:bg-[#3b5594] disabled:opacity-60"
            >
              {loading ? (
                <>
                  <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                  Saving your registration…
                </>
              ) : (
                <>
                  <QrCode className="mr-2 h-5 w-5" />
                  Send{" "}
                  {selected.length
                    ? `${selected.length} selected invitation${selected.length === 1 ? "" : "s"}`
                    : "my invitation"}
                </>
              )}
            </Button>
            <p className="text-center text-xs leading-5 text-slate-400">
              A unique QR code is included for event entry. Select only the
              events you plan to attend.
            </p>
          </form>
            <div className="mt-8 border-t border-slate-200 pt-7">
              <h3 className="text-lg font-semibold text-slate-900">
                Already registered? Find your invitation
              </h3>
              <p className="mt-1 text-sm leading-6 text-slate-500">
                Search with the registered email, WhatsApp number, or full name.
                Resending keeps the original name, events, and QR code.
              </p>
              <form
                onSubmit={handleLookup}
                className="mt-4 flex flex-col gap-3 sm:flex-row"
              >
                <Input
                  value={searchTerm}
                  onChange={(event) => setSearchTerm(event.target.value)}
                  placeholder="Registered email, WhatsApp number, or full name"
                  required
                  className="h-12 rounded-xl border-slate-300 focus-visible:ring-[#526aa7]"
                />
                <Button
                  type="submit"
                  disabled={lookupLoading}
                  className="h-12 rounded-xl bg-[#4663a8] px-6 hover:bg-[#3b5594]"
                >
                  {lookupLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    "Search"
                  )}
                </Button>
              </form>
              {lookupError && (
                <p role="alert" className="mt-3 text-sm text-rose-700">
                  {lookupError}
                </p>
              )}
              {lookups?.map((lookup) => (
                <div key={lookup.id} className="mt-4 rounded-2xl border border-blue-100 bg-blue-50/60 p-4">
                  <p className="font-semibold text-slate-900">{lookup.name}</p>
                  <p className="mt-1 text-sm text-slate-600">Registered for: {lookup.events.join(", ")}</p>
                  <p className="mt-2 font-mono text-xs text-slate-500">Entry code: {lookup.qrCode}</p>
                  <Button
                    type="button"
                    onClick={() => handleResend(lookup)}
                    disabled={resending}
                    className="mt-4 w-full rounded-xl bg-[#4663a8] hover:bg-[#3b5594]"
                  >
                    {resending ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Resending…</> : "Resend to my registered email and WhatsApp"}
                  </Button>
                </div>
              ))}
              {resendResult && (
                <Alert className="mt-4 rounded-xl border-green-200 bg-green-50 text-green-900">
                  <AlertDescription>
                    {resendResult.email.sent
                      ? "Invitation email resent."
                      : resendResult.email.queued
                        ? "Invitation email queued for delivery."
                        : `Email: ${resendResult.email.error || "not sent."}`} {" "}
                    {resendResult.whatsapp.queued
                      ? "WhatsApp delivery queued."
                      : resendResult.whatsapp.sent === resendResult.whatsapp.total
                      ? "WhatsApp invitation(s) resent."
                      : `WhatsApp: ${resendResult.whatsapp.errors.join(" ")}`}
                  </AlertDescription>
                </Alert>
              )}
            </div>
        </section>
        <footer className="py-7 text-center text-xs text-slate-400">
          NSICON 2026 · Ahmedabad
        </footer>
      </div>
    </main>
  );
}
