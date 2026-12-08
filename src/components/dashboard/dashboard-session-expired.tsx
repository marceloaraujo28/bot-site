"use client";

import { useEffect, useRef } from "react";
import { Locale } from "@/config/i18n.config";
import { dashboardText } from "./messages";
import { leaveExpiredDashboardSession } from "./dashboard-auth-expiry";

export function DashboardSessionExpired({ language }: { language: Locale }) {
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void leaveExpiredDashboardSession();
  }, []);

  return (
    <p role="status" className="mt-6 text-sm text-slate-300">
      {dashboardText(language, "Sessão expirada. Redirecionando para o login…", "Your session expired. Redirecting to sign in…", "Tu sesión expiró. Redirigiendo al inicio de sesión…", "Сессия истекла. Перенаправляем на вход…", "Sesja wygasła. Przekierowanie do logowania…", "Oturumunuzun süresi doldu. Girişe yönlendiriliyorsunuz…")}
    </p>
  );
}
