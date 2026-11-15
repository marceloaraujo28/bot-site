import { Locale } from "@/config/i18n.config";
import { getDictionaryServer } from "@/dictionaries/server";
import { use } from "react";

export default function KillboardDocsPage({ params }: { params: Promise<{ lang: Locale }> }) {
  const { lang } = use(params);
  const t = getDictionaryServer(lang).docsKillboard;
  const sections = [
    [t.setupTitle, t.setup],
    [t.channelsTitle, t.channels],
    [t.trackersTitle, t.trackers],
    [t.regionsTitle, t.regions],
    [t.removeTitle, t.remove],
    [t.removeAllTitle, t.removeAll],
  ];

  return (
    <section className="space-y-6">
      <h1 className="text-2xl font-bold">{t.title}</h1>
      <p className="text-gray-300">{t.intro}</p>
      {sections.map(([title, description]) => (
        <section className="space-y-2" key={title}>
          <h2 className="text-xl font-semibold">{title}</h2>
          <p className="text-gray-300">{description}</p>
        </section>
      ))}
    </section>
  );
}
