export const LOCALE_COOKIE = "aeb_locale";

const defaultLocale = "en-US";
const langs = ["pt-BR", defaultLocale, "es-ES", "ru", "pl", "tr"] as const;

export const LANGUAGE_OPTIONS = [
  { value: "pt-BR", flag: "🇧🇷", label: "Português" },
  { value: "en-US", flag: "🇺🇸", label: "English" },
  { value: "es-ES", flag: "🇪🇸", label: "Español" },
  { value: "ru", flag: "🇷🇺", label: "Русский" },
  { value: "pl", flag: "🇵🇱", label: "Polski" },
  { value: "tr", flag: "🇹🇷", label: "Türkçe" },
] as const;

const locales = langs as unknown as string[];

export const i18n = {
  defaultLocale,
  locales,
  localeDetection: true,
};

export type Locale = (typeof langs)[number];

export function isLocale(value: string | undefined): value is Locale {
  return typeof value === "string" && (langs as readonly string[]).includes(value);
}
