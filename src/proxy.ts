/**
 * Password gate. With APP_PASSWORD unset it does nothing; with it set, every
 * page and /api route needs a valid session cookie (see lib/auth.ts for the
 * policy and the exemptions).
 *
 * Kept cheap on purpose: no store access, no network, one HMAC per request.
 * It runs on the Node.js runtime, which is the default for `proxy`.
 */
import { type NextRequest, NextResponse } from "next/server";
import { decideAccess, getAuthContext, SESSION_COOKIE } from "@/lib/auth";
import { errorResponse } from "@/lib/api/server";

export function proxy(request: NextRequest): Response {
  const context = getAuthContext();
  const { pathname } = request.nextUrl;

  if (!context) {
    // Gate off: there is nothing to sign in to, so do not leave people on the form.
    if (pathname === "/login" || pathname === "/login/") {
      return NextResponse.redirect(new URL("/", request.url));
    }
    return NextResponse.next();
  }

  const decision = decideAccess({
    pathname,
    sessionCookie: request.cookies.get(SESSION_COOKIE)?.value,
    context,
  });
  if (decision.action === "allow") return NextResponse.next();

  if (decision.kind === "api") {
    return errorResponse("unauthorized", "Sign in required.");
  }

  const login = request.nextUrl.clone();
  const target = request.nextUrl.clone();
  // Next's internal RSC marker is not part of the page the user asked for.
  target.searchParams.delete("_rsc");
  login.pathname = "/login";
  login.search = "";
  login.searchParams.set("next", `${target.pathname}${target.search}`);
  return NextResponse.redirect(login);
}

export const config = {
  // Skip the build output the proxy would only wave through anyway. Everything
  // else, including /api and public files, still goes through decideAccess().
  matcher: ["/((?!_next/static|_next/image).*)"],
};
