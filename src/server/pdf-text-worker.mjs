import { parentPort, workerData } from 'node:worker_threads';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

// Supply only the bytes fetched by the public reader. PDF links, actions,
// attachments and images are never opened.
try {
  const pdf = await getDocument({
    data: workerData, isEvalSupported: false, useSystemFonts: false,
    disableFontFace: true, useWorkerFetch: false, useWasm: false, stopAtErrors: true,
  }).promise;
  if (pdf.numPages > 200) throw new Error('Document exceeds the page limit');
  const { info } = await pdf.getMetadata();
  const pages = [];
  let characters = 0;
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const lines = [];
    let line = '';
    for (const item of content.items) {
      if (!('str' in item)) continue;
      characters += item.str.length;
      if (characters > 350000) throw new Error('Document exceeds the text limit');
      line += item.str;
      if (item.hasEOL) { if (line.trim()) lines.push(line.trim()); line = ''; }
    }
    if (line.trim()) lines.push(line.trim());
    if (!lines.length) {
      const { fnArray } = await page.getOperatorList();
      if (fnArray.some(op => [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject].includes(op)))
        throw new Error('Page requires image recognition');
    }
    pages.push(lines);
    page.cleanup();
  }
  const firstLine = pages.find(page => page.length)?.[0];
  const title = typeof info.Title === 'string' && info.Title.trim() ? info.Title.trim() : firstLine;
  parentPort.postMessage(firstLine ? { title: title.slice(0, 200), pages } : null);
} catch { parentPort.postMessage(null); }
