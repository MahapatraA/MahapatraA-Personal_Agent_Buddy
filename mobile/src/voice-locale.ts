export function englishLocale(installed: string[], preferred: string): string {
  preferred = preferred.replace(/_/g, '-');
  const locales = installed.map(locale => locale.replace(/_/g, '-'));
  const english = locales.filter(locale => /^en(?:-|$)/i.test(locale));
  return english.find(locale => locale.toLowerCase() === preferred.toLowerCase()) ??
    english.find(locale => {
      const region = preferred.split('-').find((part, index) => index > 0 && /^[a-z]{2}$/i.test(part));
      return region && locale.split('-').some((part, index) => index > 0 && part.toLowerCase() === region.toLowerCase());
    }) ?? english[0] ?? (/^en(?:-|$)/i.test(preferred) ? preferred : 'en-US');
}
