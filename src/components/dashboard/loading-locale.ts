import { LOCALE_COOKIE, Locale, isLocale } from "@/config/i18n.config";
import { cookies, headers } from "next/headers";

export async function getLoadingLocale(): Promise<Locale> {
  const selected = (await cookies()).get(LOCALE_COOKIE)?.value;
  if (isLocale(selected)) return selected;
  const accept = (await headers()).get("accept-language") ?? "";
  const preferences = accept.split(",").map((entry, index) => {
    const [name, ...parameters] = entry.trim().toLowerCase().split(";");
    const qualityParameter = parameters.find((value) => value.trim().startsWith("q="));
    const quality = qualityParameter ? Number.parseFloat(qualityParameter.trim().slice(2)) : 1;
    return { name, quality: Number.isFinite(quality) ? quality : 0, index };
  }).filter(({ name, quality }) => name && quality > 0).sort((a, b) => b.quality - a.quality || a.index - b.index);
  for (const { name } of preferences) {
    const base = name.split("-")[0];
    if (base === "pt") return "pt-BR";
    if (base === "en") return "en-US";
    if (base === "es") return "es-ES";
    if (base === "ru" || base === "pl" || base === "tr") return base;
  }
  return "en-US";
}
