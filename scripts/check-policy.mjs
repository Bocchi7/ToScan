// Run manually against a public page, using three excerpts chosen in the browser.
import { chromium } from 'playwright';
import { readPage } from '../src/server/page-reader.ts';

const [url, ...quotes] = process.argv.slice(2);
if (!url || quotes.length !== 3 || new Set(quotes).size !== 3 || quotes.some(s => s.trim().length < 8)) {
  throw new Error('Provide a URL and three distinct visible excerpts from the beginning, middle and end.');
}
const normalize = text => text.replace(/\s+/gu, '');
const browser = await chromium.launch({ channel: process.env.TOSCAN_AUDIT_BROWSER || undefined });
try {
  const page = await browser.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const doc = await readPage(url, AbortSignal.timeout(45000));
  console.log('Source:', doc.url, 'Paragraphs:', doc.paragraphs.length);
  for (const quote of quotes) {
    const needle = normalize(quote);
    const visible = async () => {
      for (const frame of page.frames()) {
        const text = await frame.locator('body').innerText({ timeout: 1500 }).catch(() => '');
        if (normalize(text).includes(needle)) return true;
      }
      return false;
    };
    const deadline = Date.now() + 5000;
    let found = await visible();
    while (!found && Date.now() < deadline) {
      await page.waitForTimeout(250);
      found = await visible();
    }
    const paragraph = doc.paragraphs.find(p => normalize(p.text).includes(needle));
    console.log(JSON.stringify({ quote, visible: found, paragraph: paragraph?.id ?? null }));
    if (!found || !paragraph) process.exitCode = 1;
  }
} finally {
  await browser.close();
}
