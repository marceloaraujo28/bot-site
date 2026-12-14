import { Locale } from "@/config/i18n.config";

// English is the safe fallback for unsupported locales.
export function dashboardText(language: Locale | string, pt: string, en: string, es: string, ru: string, pl: string, tr: string): string {
  switch (language) {
    case "pt-BR": return pt;
    case "es-ES": return es;
    case "ru": return ru;
    case "pl": return pl;
    case "tr": return tr;
    default: return en;
  }
}
