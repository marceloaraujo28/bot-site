export const LOCALE_COOKIE = "aeb_locale";

const defaultLocale = "en-US";
const langs = ["pt-BR", defaultLocale, "es-ES", "ru", "pl", "tr"] as const;

export const LANGUAGE_OPTIONS = [
  { value: "pt-BR", flagSrc: "/flags/br.svg", label: "Português" },
  { value: "en-US", flagSrc: "/flags/us.svg", label: "English" },
  { value: "es-ES", flagSrc: "/flags/es.svg", label: "Español" },
  { value: "ru", flagSrc: "/flags/ru.svg", label: "Русский" },
  { value: "pl", flagSrc: "/flags/pl.svg", label: "Polski" },
  { value: "tr", flagSrc: "/flags/tr.svg", label: "Türkçe" },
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
