import { parseWebUrl } from '../../src/link-import.ts';
import { orderLinks, scanPageLinks } from './scan.ts';
import type { ScanResult } from './scan.ts';

function framePattern(url: string) {
  const address = parseWebUrl(url);
  return address ? address.protocol + '//' + address.hostname + '/*' : undefined;
}

export async function collect(tabId: number, sourceUrl: string) {
  const title = (label: string) => label.replace(/^[《〈「『【]\s*|\s*[》〉」』】]$/gu, '').toLowerCase();

  async function read(frameId: number, paths?: string[]) {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] }, func: scanPageLinks, args: [paths ?? null],
    });
    return frame?.result;
  }

  const top = await read(0);
  if (!top) return;
  const results: Array<{ frameId: number; result: ScanResult }> = [{ frameId: 0, result: top }];
  const unresolved = new Map(top.frames.map(({ path, url }) => [path, url]));
  const scannedFrames = new Set<number>();
  const navigation = chrome.webNavigation;

  if (navigation?.getAllFrames && unresolved.size) {
    const frames = await navigation.getAllFrames({ tabId }).catch(() => null) ?? [];
    const authorized = await Promise.all(frames.filter(({ frameId }) => frameId !== 0).map(async (frame) => {
      const origin = framePattern(frame.url);
      return origin && await chrome.permissions.contains({ origins: [origin] }) ? frame : null;
    }));

    // A frame can redirect after its iframe element is rendered. Match by frame position.
    let progressed = true;
    while (progressed && unresolved.size) {
      progressed = false;
      const paths = [...unresolved.keys()];
      const batch = await Promise.all(authorized.map(async (frame) => {
        if (!frame || scannedFrames.has(frame.frameId)) return;
        const result = await read(frame.frameId, paths).catch(() => undefined);
        return result ? { frame, result } : undefined;
      }));
      for (const match of batch) {
        if (!match) continue;
        const { frame, result } = match;
        scannedFrames.add(frame.frameId);
        unresolved.delete(result.framePath);
        result.frames.forEach(({ path, url }) => unresolved.set(path, url));
        results.push({ frameId: frame.frameId, result });
        progressed = true;
      }
    }
  }

  const controlFrames = new Map<string, Array<{ frameId: number; canResolve: boolean }>>();
  const direct = results.flatMap(({ result }) => result.candidates);
  const directLabels = new Set(direct.map(({ label }) => title(label)));
  for (const { frameId, result } of results) {
    for (const { label, canResolve } of result.controls) {
      const entries = controlFrames.get(label) ?? [];
      entries.push({ frameId, canResolve: Boolean(canResolve) });
      controlFrames.set(label, entries);
    }
  }
  const byFrame = new Map<number, string[]>();
  for (const [label, entries] of controlFrames) {
    if (directLabels.has(title(label)) || entries.length !== 1 || !entries[0].canResolve) continue;
    const { frameId } = entries[0];
    const labels = byFrame.get(frameId) ?? [];
    labels.push(label);
    byFrame.set(frameId, labels);
  }
  const resolved = (await Promise.all([...byFrame].map(async ([frameId, labels]) => {
    try {
      const frameUrl = frameId === 0 ? sourceUrl : (await navigation.getFrame({ tabId, frameId }))?.url;
      if (!frameUrl) return [];
      const [frame] = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [frameId] },
        world: 'MAIN',
        func: scanPageLinks,
        args: [null, { labels, frameUrl }],
      });
      return frame?.result?.candidates.filter(({ label }) => labels.includes(label)) ?? [];
    } catch {
      return [];
    }
  }))).flat();
  const candidates = orderLinks([...resolved, ...direct]);
  const available = new Set(candidates.map(({ label }) => title(label)));
  return {
    candidates,
    controls: [...controlFrames.keys()].filter((label) => !available.has(title(label))),
    origins: [...new Set([...unresolved.values()].map(framePattern).filter((value): value is string => Boolean(value)))],
  };
}
