import { chequeExportPage, chequeExportGrid } from './chequeExportPdf.js';
// Local extraction of recognized positioned columns. The known cheque export
// supports multiple digital pages; the generic table path remains single-page.
export const readHistoricalPdf = async (buffer, historicalKind) => {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, useWorkerFetch: false, stopAtErrors: true });
  try {
    const doc = await task.promise;
    if (doc.numPages < 1 || doc.numPages > 30) return null;
    const first = await (await doc.getPage(1)).getTextContent();
    if (first.items.length <= 2800 && chequeExportPage(first.items)) {
      const pages=[];
      for (let i=1;i<=doc.numPages;i++) {
        const t=i===1?first:await (await doc.getPage(i)).getTextContent();
        pages.push(t.items.length<=2800 ? chequeExportPage(t.items) : null);
      }
      return chequeExportGrid(pages);
    }
    if (doc.numPages !== 1) return null;
    const text = first;
    if (!text.items.length || text.items.length > 1000) return null;
    const rows = [];
    for (const item of text.items) {
      if (!item.str?.trim() || !item.transform) continue;
      if (Math.abs(item.transform[1]) > 0.5 || Math.abs(item.transform[2]) > 0.5) return null;
      const [,,,, x,y] = item.transform;
      let row = rows.find((r) => Math.abs(y - r.y) < 2);
      if (!row) { row = { y, cells: [] }; rows.push(row); }
      row.cells.push({ s: item.str.trim(), x, end: x + (item.width || 0) });
    }
    rows.sort((a, b) => b.y - a.y);
    const columns = rows.map((r) => {
      const merged = [];
      for (const item of r.cells.sort((a, b) => a.x - b.x)) {
        const prior = merged.at(-1);
        if (prior && item.x <= prior.end + 8) { prior.s += ' ' + item.s; prior.end = Math.max(prior.end, item.end); }
        else merged.push({ ...item });
      }
      return merged;
    });
    const isHeader = (r) => historicalKind([r.map((cell) => cell.s)]);
    const headers = columns.map((r, i) => isHeader(r) ? i : -1).filter((i) => i >= 0);
    if (headers.length !== 1 || columns.length <= headers[0] + 1) return null;
    const header = columns[headers[0]];
    const grid = [header.map((c) => c.s)];
    // Empty cells are preserved by position. Any unreadable or floating line
    // causes the whole file to need an explicit spreadsheet, not a partial save.
    for (const row of columns.slice(headers[0] + 1)) {
      if (row.length < 2) return null;
      const out = Array(header.length).fill('');
      for (const cell of row) {
        const aligned = header.map((h, i) => ({ i, gap: Math.min(Math.abs(h.x - cell.x), Math.abs(h.end - cell.end)) })).filter((h) => h.gap < 5);
        if (aligned.length !== 1 || out[aligned[0].i]) return null;
        out[aligned[0].i] = cell.s;
      }
      grid.push(out);
    }
    return { rows: grid };
  } catch { return null; }
  finally { await task.destroy().catch(() => {}); }
};
