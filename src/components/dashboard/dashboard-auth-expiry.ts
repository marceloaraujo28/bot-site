export const DASHBOARD_AUTH_EXPIRED_EVENT = "dashboard-auth-expired";

import { signOut } from "next-auth/react";

/** Leave the dashboard only after a confirmed sign-out; otherwise use Auth.js' sign-out page. */
export async function leaveExpiredDashboardSession() {
  try {
    await signOut({ redirect: false, redirectTo: "/login" });
    const response = await fetch("/api/auth/session", { cache: "no-store" });
    if (!response.ok) throw new Error("session_check_failed");
    const session: unknown = await response.json();
    if (session !== null && (typeof session !== "object" || Array.isArray(session))) throw new Error("session_check_failed");
    window.location.assign(session && Object.keys(session).length > 0 ? "/api/auth/signout?callbackUrl=%2Flogin" : "/login");
  } catch {
    window.location.assign("/api/auth/signout?callbackUrl=%2Flogin");
  }
}

const AUTHENTICATION_ERRORS = new Set(["authentication_required", "reauthentication_required"]);

/**
 * Detects only the dashboard's explicit authentication failures. Other 401s,
 * including provider/API responses that are not auth failures, are left alone.
 * The response is cloned so callers can still consume its original body.
 */
export async function notifyDashboardAuthFailure(response: Response): Promise<boolean> {
  if (typeof window === "undefined" || response.status !== 401) return false;

  try {
    const payload = await response.clone().json() as { error?: unknown };
    if (typeof payload.error !== "string" || !AUTHENTICATION_ERRORS.has(payload.error)) return false;
  } catch {
    return false;
  }

  window.dispatchEvent(new Event(DASHBOARD_AUTH_EXPIRED_EVENT));
  return true;
}
