export function englishLocale(installed: string[], preferred: string): string {
  const locales = installed.map(locale => locale.replace(/_/g, '-'));
  const english = locales.filter(locale => /^en(?:-|$)/i.test(locale));
  return english.find(locale => locale.toLowerCase() === preferred.toLowerCase()) ??
    english[0] ?? (/^en(?:-|$)/i.test(preferred) ? preferred : 'en-US');
}
