import { z } from 'zod';
import config from '../../config/default.json' with { type: 'json' };
import { extractPage } from './extract.ts';
import type { readPublicResource, WebResource } from './public-web.ts';

const section = z.object({ agrId: z.number().int(), orderId: z.number().int(), moduleName: z.string(), rawContent: z.string() });
const published = z.object({ code: z.literal(0), data: z.object({info: z.object({
  state: z.literal('Have_Released'), validUrl: z.literal('1'), agrId: z.number().int(), ruleName: z.string().min(1),
  isShowDate: z.number(), releaseTime: z.string(), effectTime: z.string(), section: z.array(section).min(1),
})})});

// This public rule viewer exposes the same published sections through a GET
// keyed by the rule identifier. Never replay arbitrary page-generated POSTs.
export async function readTencentRule(initial: WebResource, signal: AbortSignal, read: typeof readPublicResource) {
  const page = new URL(initial.url);
  const match = /^\/rule\/(?:preview\/)?([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\/?$/i.exec(page.pathname);
  if (page.origin !== 'https://rule.tencent.com' || !match || page.search || page.hash) return;
  const endpoint = page.origin + '/rule_out_api/domestic/web/info?link=' + match[1];
  const budget = config.limits.maxResponseBytes - initial.body.length;
  if (budget <= 0) return;
  const data = await read(endpoint, AbortSignal.any([signal, AbortSignal.timeout(config.limits.fetchTimeoutMs)]),
    budget, page.origin, false, true);
  if (data.url !== endpoint || !/^application\/json\b/i.test(data.contentType)) return;
  const parsed = published.safeParse(JSON.parse(data.body.toString('utf8')));
  if (!parsed.success) return;
  const rule = parsed.data.data.info;
  if (rule.section.some(s => s.agrId !== rule.agrId) || new Set(rule.section.map(s => s.orderId)).size !== rule.section.length) return;
  const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const date = rule.isShowDate === 1 ? '<p>更新日期：' + escape(rule.releaseTime) + '生效日期：' + escape(rule.effectTime) + '</p>' : '';
  const sections = rule.section.sort((a,b) => a.orderId - b.orderId)
    .map(s => '<section><h2>' + escape(s.moduleName) + '</h2>' + s.rawContent + '</section>');
  const doc = extractPage('<title>' + escape(rule.ruleName) + '</title><main>' + date + sections.join('') + '</main>',
    page.origin + '/rule/' + match[1]);
  if (!doc.movedOffOrigin && !doc.replacement && doc.paragraphs.some(p => p.text.length >= 60)) return doc;
}
