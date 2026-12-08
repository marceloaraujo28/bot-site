"use client";

import { useEffect, useRef } from "react";
import { DASHBOARD_AUTH_EXPIRED_EVENT, leaveExpiredDashboardSession } from "./dashboard-auth-expiry";

/** Logs out once when a dashboard API explicitly says the session is invalid. */
export function DashboardAuthExpiryHandler() {
  const logoutStarted = useRef(false);

  useEffect(() => {
    const handleAuthExpiry = () => {
      if (logoutStarted.current) return;
      logoutStarted.current = true;

      void leaveExpiredDashboardSession();
    };

    window.addEventListener(DASHBOARD_AUTH_EXPIRED_EVENT, handleAuthExpiry);
    return () => window.removeEventListener(DASHBOARD_AUTH_EXPIRED_EVENT, handleAuthExpiry);
  }, []);

  return null;
}
