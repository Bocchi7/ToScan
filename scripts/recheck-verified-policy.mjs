// Recheck a recorded live policy with a fresh browser and the production reader.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { readPage } from '../src/server/page-reader.ts';

const ledger = JSON.parse(await readFile(new URL('../policy-body-verification.json', import.meta.url), 'utf8'));
const record = ledger.passed.find(site => [site.domain, site.submitted].includes(process.argv[2]));
if (!record) throw new Error('Supply a domain or original URL from the verification ledger.');
const normalize = value => value.normalize('NFC').replace(/\s/gu, '');
const digest = value => createHash('sha256').update(value).digest('hex');
// An in-page anchor can change as Edge scrolls. Keep hash-based routes intact.
const locationKey = value => value.replace(/#[\w:-]+$/, '');
const browser = await chromium.launch({ channel: process.env.TOSCAN_AUDIT_BROWSER || 'msedge' });
try {
  const page = await browser.newPage({ serviceWorkers: 'block', acceptDownloads: false });
  const response = await page.goto(record.submitted, { waitUntil: 'domcontentloaded' });
  if (response?.status() !== 200 || locationKey(page.url()) !== locationKey(record.visibleUrl)) throw new Error('Page status or destination changed.');
  // Locate the same visible container even when several articles share a tag.
  const [tag, id, ...classes] = record.container.split('|');
  const reference = await page.waitForFunction(expected => {
    const matches = Array.from(document.querySelectorAll(expected.tag)).filter(node =>
      node.id === expected.id && node.className === expected.classes && node.getClientRects().length);
    if (matches.length !== 1) return false;
    const text = matches[0].innerText.normalize('NFC').replace(/\s/gu, '');
    return text.includes(expected.lastQuote) && text;
  }, { tag, id, classes: classes.join('|'), lastQuote: normalize(record.excerpts.at(-1).quote) }, { timeout: 10000 });
  const visible = await reference.jsonValue();
  const document = await readPage(record.submitted, AbortSignal.timeout(45000));
  const parts = [];
  let lastSection = null;
  for (const paragraph of document.paragraphs) {
    if (paragraph.section && paragraph.section !== lastSection) parts.push(paragraph.section);
    parts.push(paragraph.text);
    lastSection = paragraph.section;
  }
  const actual = normalize(parts.join(''));
  const excerpts = record.excerpts.map(({ quote }) => ({
    quote, id: document.paragraphs.find(paragraph => normalize(paragraph.text).includes(normalize(quote)))?.id,
  }));
  const matches = visible === actual && document.url === record.readerUrl &&
    locationKey(document.url) === locationKey(page.url()) && excerpts.every(ref => ref.id);
  console.log(JSON.stringify({ url: document.url, matches, sameEdition: digest(visible) === record.visibleSha256,
    browserSha256: digest(visible), readerSha256: digest(actual), paragraphs: document.paragraphs.length, excerpts }, null, 2));
  if (!matches) process.exitCode = 1;
} finally {
  await browser.close();
}
