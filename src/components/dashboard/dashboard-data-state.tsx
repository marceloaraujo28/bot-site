import { AlertTriangle, LogIn } from "lucide-react";
import Link from "next/link";
import { Locale } from "@/config/i18n.config";
import { dashboardText } from "./messages";

type DashboardDataStateProps = {
  language: Locale;
  kind: "rate-limited" | "unavailable";
};

export function DashboardDataState({ language, kind }: DashboardDataStateProps) {
  const isRateLimited = kind === "rate-limited";

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#090a0f] p-6 text-slate-200">
      <section className="max-w-lg rounded-3xl border border-amber-300/20 bg-[#11131a] p-7 shadow-2xl">
        <AlertTriangle className="h-7 w-7 text-amber-300" />
        <h1 className="mt-4 text-xl font-bold text-white">
          {isRateLimited
            ? dashboardText(language, "O Discord está limitando as consultas", "Discord is limiting requests", "Discord está limitando las solicitudes", "Discord ограничивает запросы", "Discord ogranicza liczbę żądań", "Discord istekleri sınırlandırıyor")
            : dashboardText(language, "Não foi possível carregar seus servidores", "We could not load your servers", "No se pudieron cargar tus servidores", "Не удалось загрузить ваши серверы", "Nie udało się wczytać serwerów", "Sunucularınız yüklenemedi")}
        </h1>
        <p className="mt-3 text-sm leading-6 text-slate-400">
          {isRateLimited
            ? dashboardText(language, "Aguarde alguns instantes e atualize a página. Seus dados e configurações não foram alterados.", "Wait a moment and refresh the page. Your data and settings have not changed.", "Espera un momento y actualiza la página. Tus datos y ajustes no han cambiado.", "Подождите и обновите страницу. Ваши данные и настройки не изменились.", "Poczekaj chwilę i odśwież stronę. Twoje dane i ustawienia nie zostały zmienione.", "Biraz bekleyip sayfayı yenileyin. Verileriniz ve ayarlarınız değişmedi.")
            : dashboardText(language, "Tente novamente em alguns instantes. Se o problema continuar, entre novamente com o Discord.", "Try again in a moment. If the problem persists, sign in with Discord again.", "Inténtalo de nuevo. Si el problema continúa, inicia sesión de nuevo con Discord.", "Попробуйте позже. Если проблема сохранится, войдите через Discord снова.", "Spróbuj ponownie. Jeśli problem nie ustąpi, zaloguj się ponownie przez Discord.", "Biraz sonra tekrar deneyin. Sorun sürerse Discord ile yeniden giriş yapın.")}
        </p>
        <Link href="/dashboard" className="mt-6 inline-flex items-center gap-2 rounded-xl bg-violet-500 px-4 py-2.5 text-sm font-bold text-white hover:bg-violet-400">
          <LogIn className="h-4 w-4" />
          {dashboardText(language, "Tentar novamente", "Try again", "Intentar de nuevo", "Попробовать снова", "Spróbuj ponownie", "Tekrar dene")}
        </Link>
      </section>
    </main>
  );
}
