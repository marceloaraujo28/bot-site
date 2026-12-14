"use client";

import { signIn } from "next-auth/react";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import type { Locale } from "@/config/i18n.config";
import { dashboardText } from "./messages";

export function DiscordReauthenticationButton({ language, callbackUrl }: { language: Locale; callbackUrl: string }) {
  const [pending, setPending] = useState(false);
  const safeCallbackUrl = callbackUrl.startsWith("/") && !callbackUrl.startsWith("//") ? callbackUrl : "/dashboard";

  async function reconnect() {
    if (pending) return;
    setPending(true);
    try {
      await signIn("discord", { redirectTo: safeCallbackUrl });
    } catch {
      setPending(false);
    }
  }

  return (
    <button type="button" onClick={() => void reconnect()} disabled={pending} aria-busy={pending}
      className="mt-6 inline-flex items-center gap-2 rounded-xl bg-violet-500 px-4 py-2.5 text-sm font-bold text-white hover:bg-violet-400 disabled:cursor-wait disabled:opacity-70">
      <RefreshCw className={`h-4 w-4 ${pending ? "animate-spin" : ""}`} aria-hidden="true" />
      {pending
        ? dashboardText(language, "Conectando ao Discord…", "Connecting to Discord…", "Conectando con Discord…", "Подключение к Discord…", "Łączenie z Discordem…", "Discord'a bağlanılıyor…")
        : dashboardText(language, "Reconectar Discord", "Reconnect Discord", "Reconectar Discord", "Подключить Discord снова", "Połącz ponownie z Discordem", "Discord'u yeniden bağla")}
    </button>
  );
}
