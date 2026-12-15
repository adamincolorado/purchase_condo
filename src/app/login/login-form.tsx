"use client";

import { useSearchParams } from "next/navigation";
import { type FormEvent, useId, useState } from "react";
import { api, ApiClientError } from "@/lib/api/client";
import { Mark, Spinner } from "../../components/icons";
import { safeNextPath } from "./next-path";

function messageFor(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.code === "unauthorized") return "Incorrect password.";
    if (error.code === "rate_limited") {
      const minutes = error.retryAfterSeconds ? Math.ceil(error.retryAfterSeconds / 60) : null;
      return minutes
        ? `Too many attempts. Try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`
        : "Too many attempts. Try again later.";
    }
    return error.message;
  }
  return "Something went wrong. Try again.";
}

export function LoginForm() {
  const searchParams = useSearchParams();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputId = useId();
  const errorId = useId();

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.login(password);
      // A full navigation, so the proxy sees the new cookie on the very next request.
      window.location.assign(safeNextPath(searchParams.get("next")));
    } catch (caught) {
      setError(messageFor(caught));
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-5 px-5 py-10">
      <div className="flex items-center gap-2.5">
        <Mark size={30} />
        <div className="leading-tight">
          <h1 className="text-xl font-bold tracking-tight">Condo Scout</h1>
          <p className="text-xs text-muted">Field report on condos for sale</p>
        </div>
      </div>
      <form onSubmit={onSubmit} className="panel space-y-4 p-4" noValidate>
        <h2 className="panel-title">Sign in</h2>
        <div>
          <label htmlFor={inputId} className="label">
            Password
          </label>
          <input
            id={inputId}
            name="password"
            type="password"
            autoComplete="current-password"
            autoFocus
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={submitting}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            className="field"
          />
        </div>
        {error ? (
          <p id={errorId} role="alert" className="border-l-2 border-safety bg-safety-soft px-2 py-1.5 text-sm text-ink">
            {error}
          </p>
        ) : null}
        <button type="submit" disabled={submitting || password.length === 0} className="btn btn-primary w-full">
          {submitting ? <Spinner /> : null}
          {submitting ? "Signing in" : "Sign in"}
        </button>
      </form>
      <p className="text-xs text-muted">This app is password protected. Ask whoever runs it for the password.</p>
    </main>
  );
}
