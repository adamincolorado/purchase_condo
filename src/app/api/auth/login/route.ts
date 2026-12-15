import {
  clearLoginFailures,
  clientIp,
  createSessionToken,
  getAuthContext,
  getLoginThrottle,
  isSecureRequest,
  LOGIN_FAILURE_DELAY_MS,
  recordLoginFailure,
  safeEqual,
  sessionCookieHeader,
} from "@/lib/auth";
import { loginRequestSchema, type LoginResponse } from "@/lib/api/contracts";
import { ApiError, ok, parseBody, route } from "@/lib/api/server";
import { getStore } from "@/lib/store";
import { sleep } from "@/lib/util/async";

export const POST = route("auth.login", async (request: Request) => {
  const { password } = await parseBody(request, loginRequestSchema);

  const context = getAuthContext();
  // Gate off: nothing to authenticate against, so succeed without a cookie.
  if (!context) return ok<LoginResponse>({ ok: true });

  const store = getStore();
  const ip = clientIp(request.headers);

  const throttle = await getLoginThrottle(store, ip);
  if (throttle.blocked) {
    // Refuse before comparing, so a locked-out client learns nothing more.
    throw new ApiError("rate_limited", "Too many failed attempts. Try again later.", throttle.retryAfterSeconds);
  }

  if (!safeEqual(password, context.password)) {
    await recordLoginFailure(store, ip);
    await sleep(LOGIN_FAILURE_DELAY_MS);
    throw new ApiError("unauthorized", "Incorrect password.");
  }

  await clearLoginFailures(store, ip);
  const response = ok<LoginResponse>({ ok: true });
  response.headers.append(
    "Set-Cookie",
    sessionCookieHeader(createSessionToken(context), isSecureRequest(request)),
  );
  return response;
});
