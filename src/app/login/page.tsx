import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginForm } from "./login-form";

export const metadata: Metadata = {
  title: { absolute: "Sign in - Condo Scout" },
  robots: { index: false, follow: false },
};

export default function LoginPage() {
  // The form reads the `next` query parameter on the client; Suspense keeps the
  // rest of the page prerenderable.
  return (
    <Suspense fallback={null}>
      <LoginForm />
    </Suspense>
  );
}
