import { AlertTriangle, RefreshCw } from "lucide-react";
import Link from "next/link";
import { Locale } from "@/config/i18n.config";
import { dashboardText } from "./messages";
import { DashboardSessionExpired } from "./dashboard-session-expired";

type DashboardDataStateProps = {
  language: Locale;
  kind: "rate-limited" | "unavailable" | "reauthentication-required";
  retryHref?: string;
};

export function DashboardDataState({ language, kind, retryHref = "/dashboard" }: DashboardDataStateProps) {
  const isRateLimited = kind === "rate-limited";
  const needsReauthentication = kind === "reauthentication-required";

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#090a0f] p-6 text-slate-200">
      <section className="max-w-lg rounded-3xl border border-amber-300/20 bg-[#11131a] p-7 shadow-2xl">
        <AlertTriangle className="h-7 w-7 text-amber-300" />
        <h1 className="mt-4 text-xl font-bold text-white">
          {dashboardText(language, "Painel temporariamente indisponível", "Dashboard temporarily unavailable", "Panel temporalmente no disponible", "Панель временно недоступна", "Panel jest tymczasowo niedostępny", "Kontrol paneli geçici olarak kullanılamıyor")}
        </h1>
        <p className="mt-3 text-sm leading-6 text-slate-400">
          {needsReauthentication
            ? dashboardText(language, "A conexão com Discord expirou. Sua sessão será encerrada e você será redirecionado para o login. Seus dados não foram alterados.", "The Discord connection expired. Your session will be signed out and you will be redirected to sign in. Your data has not changed.", "La conexión con Discord expiró. Cerraremos tu sesión y te redirigiremos al inicio de sesión. Tus datos no han cambiado.", "Подключение Discord истекло. Сессия будет завершена, и вы будете перенаправлены на вход. Данные не изменены.", "Połączenie z Discordem wygasło. Sesja zostanie wylogowana i nastąpi przekierowanie do logowania. Twoje dane nie zostały zmienione.", "Discord bağlantısının süresi doldu. Oturumunuz kapatılacak ve girişe yönlendirileceksiniz. Verileriniz değiştirilmedi.")
            : isRateLimited
            ? dashboardText(language, "O serviço está demorando para responder. Aguarde um pouco e tente novamente; seus dados não foram alterados.", "The service is taking longer to respond. Wait a moment and try again; your data has not changed.", "El servicio está tardando en responder. Espera un momento e inténtalo de nuevo; tus datos no han cambiado.", "Сервис отвечает дольше обычного. Подождите и попробуйте снова; ваши данные не изменены.", "Usługa odpowiada wolniej. Poczekaj chwilę i spróbuj ponownie; Twoje dane nie zostały zmienione.", "Hizmet yanıt vermekte gecikiyor. Biraz bekleyip tekrar deneyin; verileriniz değiştirilmedi.")
            : dashboardText(language, "Não conseguimos carregar os dados agora. Nada foi alterado. Tente novamente em alguns instantes.", "We could not load the data right now. Nothing was changed. Please try again shortly.", "No pudimos cargar los datos ahora. No se cambió nada. Inténtalo de nuevo en unos instantes.", "Не удалось загрузить данные. Ничего не изменено. Попробуйте снова через некоторое время.", "Nie udało się teraz wczytać danych. Nic nie zostało zmienione. Spróbuj ponownie za chwilę.", "Veriler şu anda yüklenemedi. Hiçbir şey değiştirilmedi. Biraz sonra tekrar deneyin.")}
        </p>
        {needsReauthentication
          ? <DashboardSessionExpired language={language} />
          : <Link href={retryHref} className="mt-6 inline-flex items-center gap-2 rounded-xl bg-violet-500 px-4 py-2.5 text-sm font-bold text-white hover:bg-violet-400">
              <RefreshCw className="h-4 w-4" />
              {dashboardText(language, "Tentar novamente", "Try again", "Intentar de nuevo", "Попробовать снова", "Spróbuj ponownie", "Tekrar dene")}
            </Link>}
      </section>
    </main>
  );
}
