import { clearedCookieHeader, isSecureRequest } from "@/lib/auth";
import { ok, route } from "@/lib/api/server";

export const POST = route("auth.logout", async (request: Request) => {
  const response = ok({ ok: true as const });
  response.headers.append("Set-Cookie", clearedCookieHeader(isSecureRequest(request)));
  return response;
});
