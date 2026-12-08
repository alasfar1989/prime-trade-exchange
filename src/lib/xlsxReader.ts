// Minimal .xlsx reader — enough to pull a sheet out as rows of strings.
//
// An .xlsx file is a zip of XML parts. The browser's DecompressionStream
// handles the deflate, DOMParser handles the XML, so no spreadsheet library
// is needed. Covers what Temu's Seller Center exports: shared strings, inline
// strings and plain numbers. Formulas come back as their cached value.

interface ZipEntry {
  method: number;
  compressedSize: number;
  localOffset: number;
}

function readZipDirectory(buf: ArrayBuffer): Map<string, ZipEntry> {
  const view = new DataView(buf);
  // End-of-central-directory record: signature 0x06054b50, within the last 64KB.
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a valid .xlsx file (zip directory not found).');

  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const entries = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error('Corrupt .xlsx file (bad zip entry).');
    const method = view.getUint16(p + 10, true);
    const compressedSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = decoder.decode(new Uint8Array(buf, p + 46, nameLen));
    entries.set(name, { method, compressedSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function readZipText(buf: ArrayBuffer, entries: Map<string, ZipEntry>, name: string): Promise<string | null> {
  const e = entries.get(name);
  if (!e) return null;
  const view = new DataView(buf);
  const nameLen = view.getUint16(e.localOffset + 26, true);
  const extraLen = view.getUint16(e.localOffset + 28, true);
  const start = e.localOffset + 30 + nameLen + extraLen;
  const data = new Uint8Array(buf, start, e.compressedSize);
  if (e.method === 0) return new TextDecoder().decode(data);
  if (e.method !== 8) throw new Error(`Unsupported compression in .xlsx (${e.method}).`);
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(stream).text();
}

function parseXml(text: string): Document {
  return new DOMParser().parseFromString(text, 'application/xml');
}

// Children by local name, ignoring XML namespaces.
function kids(el: Element | Document, local: string): Element[] {
  return Array.from(el.getElementsByTagNameNS('*', local));
}

function colIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/)?.[0] ?? 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// Concatenate every <t> inside (rich-text runs split a string into several).
function textOf(el: Element): string {
  return kids(el, 't').map((t) => t.textContent ?? '').join('');
}

export interface XlsxSheet {
  name: string;
  rows: string[][];
}

// Read one sheet: the first whose name matches `prefer` (case-insensitive),
// otherwise the first sheet in the workbook.
export async function readXlsxSheet(file: File, prefer?: string): Promise<XlsxSheet> {
  const buf = await file.arrayBuffer();
  const entries = readZipDirectory(buf);

  const wbText = await readZipText(buf, entries, 'xl/workbook.xml');
  const relsText = await readZipText(buf, entries, 'xl/_rels/workbook.xml.rels');
  if (!wbText || !relsText) throw new Error('Not a valid .xlsx file (workbook missing).');

  const rels = new Map<string, string>();
  for (const r of kids(parseXml(relsText), 'Relationship')) {
    rels.set(r.getAttribute('Id') ?? '', r.getAttribute('Target') ?? '');
  }
  const sheets = kids(parseXml(wbText), 'sheet').map((s) => ({
    name: s.getAttribute('name') ?? '',
    rid: Array.from(s.attributes).find((a) => a.localName === 'id' && a.prefix)?.value ?? '',
  }));
  if (sheets.length === 0) throw new Error('The workbook has no sheets.');
  const chosen =
    (prefer && sheets.find((s) => s.name.toLowerCase() === prefer.toLowerCase())) || sheets[0];
  let target = rels.get(chosen.rid) ?? '';
  target = target.startsWith('/') ? target.slice(1) : `xl/${target}`;

  const sheetText = await readZipText(buf, entries, target);
  if (!sheetText) throw new Error(`Sheet "${chosen.name}" could not be read.`);

  const sstText = await readZipText(buf, entries, 'xl/sharedStrings.xml');
  const shared = sstText ? kids(parseXml(sstText), 'si').map(textOf) : [];

  const rows: string[][] = [];
  for (const rowEl of kids(parseXml(sheetText), 'row')) {
    const r = Number(rowEl.getAttribute('r') ?? rows.length + 1) - 1;
    const out: string[] = [];
    for (const c of kids(rowEl, 'c')) {
      const type = c.getAttribute('t');
      const v = kids(c, 'v')[0]?.textContent ?? '';
      let value: string;
      if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') value = textOf(c);
      else value = v;
      out[colIndex(c.getAttribute('r') ?? 'A')] = value;
    }
    rows[r] = Array.from(out, (x) => x ?? '');
  }
  return { name: chosen.name, rows: Array.from(rows, (x) => x ?? []) };
}
