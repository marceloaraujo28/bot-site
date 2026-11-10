import { auth, signIn } from "@/auth";
import { Locale } from "@/config/i18n.config";
import Image from "next/image";
import { redirect } from "next/navigation";
import { dashboardText } from "@/components/dashboard/messages";

export default async function LoginPage({ params }: { params: Promise<{ lang: Locale }> }) {
  const { lang } = await params;
  const session = await auth();

  if (session?.user) {
    redirect("/dashboard");
  }

  async function loginWithDiscord() {
    "use server";

    await signIn("discord", { redirectTo: "/dashboard" });
  }

  return (
    <main className="relative isolate flex min-h-[calc(100vh-73px)] items-center justify-center overflow-hidden bg-[#111225] px-6 py-16">
      <div className="absolute inset-0 -z-20 bg-[url('/background.png')] bg-cover bg-center opacity-[0.13]" />
      <div className="absolute inset-0 -z-10 bg-[radial-gradient(circle_at_50%_38%,rgba(90,92,242,0.16),transparent_34%),linear-gradient(180deg,rgba(23,22,51,0.7),rgba(14,15,32,0.96))]" />
      <div className="absolute -left-32 top-1/4 -z-10 h-80 w-80 rounded-full bg-indigo-500/10 blur-3xl" />
      <div className="absolute -right-40 bottom-0 -z-10 h-96 w-96 rounded-full bg-violet-500/10 blur-3xl" />

      <section className="w-full max-w-[30rem] rounded-3xl border border-indigo-300/20 bg-[#1b1a38]/85 p-8 text-center shadow-[0_28px_100px_rgba(0,0,0,0.38)] backdrop-blur-xl sm:p-10">
        <h1 className="text-3xl font-bold tracking-tight text-white sm:text-[2rem]">
          {dashboardText(lang, "Acesse o painel", "Access your dashboard", "Accede al panel", "Войти в панель", "Przejdź do panelu", "Panele giriş yapın")}
        </h1>
        <p className="mx-auto mt-3 max-w-sm text-[15px] leading-6 text-indigo-100/75">
          {dashboardText(lang, "Entre com sua conta Discord para administrar os serviços das suas guilds.", "Sign in with your Discord account to manage your guild services.", "Inicia sesión con Discord para administrar los servicios de tus guilds.", "Войдите через Discord, чтобы управлять сервисами своих гильдий.", "Zaloguj się przez Discord, aby zarządzać usługami swoich gildii.", "Loncalarınızın hizmetlerini yönetmek için Discord ile giriş yapın.")}
        </p>
        <form action={loginWithDiscord} className="mt-8">
          <button
            type="submit"
            className="group flex w-full cursor-pointer items-center justify-center gap-2.5 rounded-xl bg-[#5865F2] px-5 py-3.5 font-semibold text-white shadow-[0_10px_28px_rgba(88,101,242,0.3)] transition duration-200 hover:-translate-y-0.5 hover:bg-[#6874f5] hover:shadow-[0_14px_34px_rgba(88,101,242,0.42)] focus:outline-none focus:ring-2 focus:ring-[#a7aeff] focus:ring-offset-2 focus:ring-offset-[#1b1a38]"
          >
            <Image src="/discord.png" alt="" width={22} height={22} className="h-5 w-5 rounded-full" />
            {dashboardText(lang, "Entrar com Discord", "Continue with Discord", "Entrar con Discord", "Войти через Discord", "Zaloguj się przez Discord", "Discord ile giriş yap")}
          </button>
        </form>
      </section>
    </main>
  );
}
