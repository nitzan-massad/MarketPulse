// Is this page view a real visitor worth sending to GA4? Pure, so realVisitor.check.ts can load it.
// ponytail: navigator.webdriver catches Playwright/Puppeteer/Selenium (our e2e + scrapers); bots
// that hide it, and `vite preview --host` opened from a LAN IP, still get through.
// Upgrade path: a GA4 data filter / internal-traffic rule.
const LOCAL = /^(localhost|.*\.localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)$/;

export function isRealVisitor(hostname: string | undefined, webdriver: boolean | undefined): boolean {
  return !webdriver && !!hostname && !LOCAL.test(hostname);
}
