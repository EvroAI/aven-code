import { initializeGT } from "gt-react";

import { DEFAULT_LOCALE } from "./locales";

// Lean Apple M4 build: keep only French + English (source text, no dead en.json chunk emitted).
const CATALOG_LOADERS: Readonly<Record<string, () => Promise<{ readonly default: unknown }>>> = {
  fr: () => import("./translations/fr.json"),
};

async function loadTranslations(locale: string): Promise<unknown> {
  if (locale === DEFAULT_LOCALE) return {};
  const loader = CATALOG_LOADERS[locale];
  if (!loader) return {};
  const module = await loader();
  return module.default;
}

/** Sets up GT's singletons. `<I18nProvider>` names the locale and GT loads its catalog. */
export function initializeI18n(): void {
  initializeGT({
    defaultLocale: DEFAULT_LOCALE,
    locales: [DEFAULT_LOCALE, ...Object.keys(CATALOG_LOADERS)],
    loadTranslations,
  });
}
