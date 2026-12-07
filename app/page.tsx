"use client";

import Image from "next/image";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Check, Download, Loader2, Mail, QrCode, Utensils, Wine } from "lucide-react";

const options = [
  {
    id: "banquet",
    label: "Banquet",
    detail: "Banquet Beyond Borders and Barriers",
    // icon: Utensils,
  },
  {
    id: "gala",
    label: "Gala Dinner",
    detail: "An evening of music, fine dining and celebration",
    // icon: Wine,
  },
  {
    id: "inaugural",
    label: "Inaugural Dinner",
    detail: "An evening of celebration, fellowship and music",
    // icon: Check,
  },
] as const;

type DeliveryResult = {
  email: { sent: boolean };
  whatsapp: { sent: number; total: number };
};

type LookupResult = {
  id: string;
  name: string;
  events: string[];
};

const genericSubmitError =
  "We couldn't process your invitation. Please try again.";
class DeliveryRejectedError extends Error {}
const allowedValidationErrors = new Set([
  "Enter a name of 1 to 100 characters.",
  "Enter a valid email address.",
  "Enter 5 to 15 digits for your WhatsApp number, without the country code.",
  "Select at least one invitation.",
]);

async function readJson(response: Response) {
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

async function waitForEmailAcceptance(jobId: string) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const response = await fetch("/api/send-invitation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "status", jobId }),
    });
    const data = await readJson(response);
    if (!response.ok) throw new Error(genericSubmitError);

    if (data.emailStatus === "accepted") {
      const whatsapp = data.whatsapp as
        | { sent?: number; total?: number }
        | undefined;
      return {
        email: { sent: true },
        whatsapp: { sent: whatsapp?.sent || 0, total: whatsapp?.total || 0 },
      } satisfies DeliveryResult;
    }
    if (
      data.emailStatus === "failed" ||
      (data.status === "failed" && !data.emailStatus)
    ) {
      throw new DeliveryRejectedError(genericSubmitError);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(genericSubmitError);
}

async function submitAndConfirm(
  payload: Record<string, unknown>,
  existingJobId: string | null,
  onJobCreated: (jobId: string) => void,
) {
  if (existingJobId) return waitForEmailAcceptance(existingJobId);
  const response = await fetch("/api/send-invitation", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await readJson(response);
  if (!response.ok) {
    const message =
      typeof data.error === "string" && allowedValidationErrors.has(data.error)
        ? data.error
        : genericSubmitError;
    throw new Error(message);
  }
  if (typeof data.jobId !== "string") throw new Error(genericSubmitError);
  onJobCreated(data.jobId);
  return waitForEmailAcceptance(data.jobId);
}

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
  const [resendingRegistrationId, setResendingRegistrationId] = useState<string | null>(null);
  const [downloadingRegistrationId, setDownloadingRegistrationId] = useState<string | null>(null);
  const [resendResult, setResendResult] = useState<DeliveryResult | null>(null);
  const submittingRef = useRef(false);
  const [pendingJobId, setPendingJobId] = useState<string | null>(null);
  const pendingJobIdRef = useRef<string | null>(null);
  const [pendingResend, setPendingResend] = useState<{
    registrationId: string;
    jobId: string;
  } | null>(null);
  const pendingResendRef = useRef<{
    registrationId: string;
    jobId: string;
  } | null>(null);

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
    if (submittingRef.current) return;
    setError("");
    setResult(null);
    setLookups(null);
    setResendResult(null);
    if (!selected.length) {
      setError("Select at least one invitation to continue.");
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    try {
      const confirmed = await submitAndConfirm(
        { ...form, selected },
        pendingJobIdRef.current,
        (jobId) => {
          pendingJobIdRef.current = jobId;
          setPendingJobId(jobId);
        },
      );
      pendingJobIdRef.current = null;
      setPendingJobId(null);
      setResult(confirmed);
      setForm({ name: "", email: "", whatsapp: "" });
      setSelected([]);
    } catch (submitError) {
      if (submitError instanceof DeliveryRejectedError) {
        pendingJobIdRef.current = null;
        setPendingJobId(null);
      }
      setError(
        submitError instanceof Error ? submitError.message : genericSubmitError,
      );
    } finally {
      submittingRef.current = false;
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
    if (submittingRef.current) return;
    if (
      pendingResendRef.current &&
      pendingResendRef.current.registrationId !== registration.id
    )
      return;
    submittingRef.current = true;
    setResending(true);
    setResendingRegistrationId(registration.id);
    try {
      const confirmed = await submitAndConfirm(
        {
          mode: "resend",
          searchTerm,
          registrationId: registration.id,
        },
        pendingResendRef.current?.jobId || null,
        (jobId) => {
          const pending = { registrationId: registration.id, jobId };
          pendingResendRef.current = pending;
          setPendingResend(pending);
        },
      );
      pendingResendRef.current = null;
      setPendingResend(null);
      setResendResult(confirmed);
    } catch (resendError) {
      if (resendError instanceof DeliveryRejectedError) {
        pendingResendRef.current = null;
        setPendingResend(null);
      }
      setLookupError(
        resendError instanceof Error ? resendError.message : genericSubmitError,
      );
    } finally {
      submittingRef.current = false;
      setResending(false);
      setResendingRegistrationId(null);
    }
  };

  const handleDownload = async (registration: LookupResult) => {
    setLookupError("");
    setDownloadingRegistrationId(registration.id);
    try {
      const response = await fetch("/api/send-invitation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "download",
          searchTerm,
          registrationId: registration.id,
        }),
      });
      if (!response.ok) {
        const data = await readJson(response);
        throw new Error(
          response.status === 404 && typeof data.error === "string"
            ? data.error
            : "We couldn't download your invitation. Please try again.",
        );
      }

      const pdf = await response.blob();
      const downloadUrl = URL.createObjectURL(pdf);
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = "NSICON-2026-Invitation.pdf";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
    } catch (downloadError) {
      setLookupError(
        downloadError instanceof Error
          ? downloadError.message
          : "We couldn't download your invitation. Please try again.",
      );
    } finally {
      setDownloadingRegistrationId(null);
    }
  };

  return (
    <main className="min-h-screen bg-[#f4f7fa] px-4 py-8 text-slate-800 sm:py-12">
      <div className="mx-auto max-w-3xl">
        <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
          <header className="border-b border-slate-100">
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

          <div className="p-5 sm:p-9">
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
                    disabled={loading || pendingJobId !== null}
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
                    disabled={loading || pendingJobId !== null}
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
                    disabled={loading || pendingJobId !== null}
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
                  {options.map(({ id, label, detail }) => {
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
                          disabled={loading || pendingJobId !== null}
                          className="mt-1 h-4 w-4 accent-[#526aa7]"
                        />
                        {/* <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-[#526aa7] shadow-sm ring-1 ring-slate-200">
                          <Icon className="h-5 w-5" />
                        </span> */}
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
                <Alert className="rounded-xl border-green-200 bg-green-50 text-green-900">
                  <AlertDescription>
                    <p className="font-semibold">
                      Your invitation has been successfully submitted for email
                      delivery!
                    </p>
                    {result.whatsapp.total > 0 &&
                      result.whatsapp.sent === result.whatsapp.total && (
                        <p className="mt-1">
                          WhatsApp notification has also been queued.
                        </p>
                      )}
                    <p className="mt-2 leading-6">
                      Please wait a few minutes for the email to arrive. If you
                      don't receive it immediately, check your Spam folder and
                      wait a little longer. Please do not click the Send button
                      repeatedly.
                    </p>
                  </AlertDescription>
                </Alert>
              )}

              <Button
                type="submit"
                disabled={loading || resending}
                className="h-13 w-full rounded-xl bg-[#4663a8] py-6 text-base font-semibold text-white shadow-sm transition hover:bg-[#3b5594] disabled:opacity-60"
              >
                {loading ? (
                  <>
                    <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                    Sending Invitation...
                  </>
                ) : (
                  <>
                    <QrCode className="mr-2 h-5 w-5" />
                    {pendingJobId ? (
                      "Check invitation status"
                    ) : (
                      <>
                        Send{" "}
                        {selected.length
                          ? `${selected.length} selected invitation${selected.length === 1 ? "" : "s"}`
                          : "my invitation"}
                      </>
                    )}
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
                <div
                  key={lookup.id}
                  className="mt-4 rounded-2xl border border-blue-100 bg-blue-50/60 p-4"
                >
                  <p className="font-semibold text-slate-900">{lookup.name}</p>
                  <p className="mt-1 text-sm text-slate-600">
                    Registered for: {lookup.events.join(", ")}
                  </p>
                  <div className="mt-4 grid gap-2 sm:grid-cols-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => handleDownload(lookup)}
                      disabled={
                        downloadingRegistrationId !== null ||
                        resending ||
                        loading
                      }
                      className="w-full rounded-xl border-[#4663a8] text-[#4663a8] hover:bg-blue-50"
                    >
                      {downloadingRegistrationId === lookup.id ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Preparing PDF...
                        </>
                      ) : (
                        <>
                          <Download className="mr-2 h-4 w-4" />
                          Download invitation PDF
                        </>
                      )}
                    </Button>
                    <Button
                      type="button"
                      onClick={() => handleResend(lookup)}
                      disabled={
                        resending ||
                        loading ||
                        downloadingRegistrationId !== null ||
                        Boolean(
                          pendingResend &&
                          pendingResend.registrationId !== lookup.id,
                        )
                      }
                      className="w-full rounded-xl bg-[#4663a8] hover:bg-[#3b5594]"
                    >
                      {resending && resendingRegistrationId === lookup.id ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Sending Invitation...
                        </>
                      ) : pendingResend?.registrationId === lookup.id ? (
                        "Check delivery status"
                      ) : (
                        "Resend to my registered email and WhatsApp"
                      )}
                    </Button>
                  </div>
                </div>
              ))}
              {resendResult && (
                <Alert className="mt-4 rounded-xl border-green-200 bg-green-50 text-green-900">
                  <AlertDescription>
                    <p className="font-semibold">
                      Your invitation has been successfully submitted for email
                      delivery!
                    </p>
                    {resendResult.whatsapp.total > 0 &&
                      resendResult.whatsapp.sent ===
                        resendResult.whatsapp.total && (
                        <p className="mt-1">
                          WhatsApp notification has also been queued.
                        </p>
                      )}
                    <p className="mt-2 leading-6">
                      Please wait a few minutes for the email to arrive. If you
                      don't receive it immediately, check your Spam folder and
                      wait a little longer. Please do not click the Send button
                      repeatedly.
                    </p>
                  </AlertDescription>
                </Alert>
              )}
            </div>
          </div>
        </section>
        <footer className="py-7 text-center text-xs text-slate-400">
          NSICON 2026 · Ahmedabad
        </footer>
      </div>
    </main>
  );
}
