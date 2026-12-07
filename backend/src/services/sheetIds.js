const zlib = require('zlib');

function firstCell(line) {
  const cell = String(line || '').split(/[,;\t]/)[0].trim();
  return cell.replace(/^"(.*)"$/, '$1').trim();
}

function idsFromText(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return [];
  let start = 0;
  const header = firstCell(lines[0]);
  if (!/^\d+$/.test(header) && /id|order|account/i.test(header)) start = 1;
  const ids = [];
  const seen = new Set();
  for (const line of lines.slice(start)) {
    const id = firstCell(line);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function unzipEntries(buffer) {
  let eocd = -1;
  const min = Math.max(0, buffer.length - 22 - 65536);
  for (let i = buffer.length - 22; i >= min; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a valid Excel file');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = {};
  for (let n = 0; n < count; n += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.slice(offset + 46, offset + 46 + nameLen).toString('utf8');
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = buffer.slice(dataStart, dataStart + compSize);
    if (method === 8) entries[name] = zlib.inflateRawSync(data);
    else if (method === 0) entries[name] = data;
    else throw new Error(`Unsupported zip method ${method}`);
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function sharedStrings(xml) {
  const out = [];
  const si = String(xml || '').match(/<si[\s>][\s\S]*?<\/si>/g) || [];
  for (const block of si) {
    const texts = [...block.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) =>
      m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    );
    out.push(texts.join(''));
  }
  return out;
}

function firstColumnFromSheet(xml, strings) {
  const ids = [];
  const seen = new Set();
  const cells = String(xml || '').match(/<c\b[^>]*r="A\d+"[^>]*>[\s\S]*?<\/c>/g) || [];
  const parsed = cells
    .map((cell) => {
      const row = Number((cell.match(/r="A(\d+)"/) || [])[1] || 0);
      const type = (cell.match(/\bt="([^"]+)"/) || [])[1] || '';
      const value = (cell.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || '';
      const inline = [...cell.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join('');
      let text = inline || value;
      if (type === 's') text = strings[Number(value)] || '';
      return { row, text: String(text).trim() };
    })
    .filter((cell) => cell.row && cell.text)
    .sort((a, b) => a.row - b.row);
  let start = 0;
  if (parsed[0] && !/^\d+$/.test(parsed[0].text) && /id|order|account/i.test(parsed[0].text)) start = 1;
  for (const cell of parsed.slice(start)) {
    if (seen.has(cell.text)) continue;
    seen.add(cell.text);
    ids.push(cell.text);
  }
  return ids;
}

function idsFromXlsx(buffer) {
  const entries = unzipEntries(buffer);
  const sheetName =
    Object.keys(entries).find((name) => /xl\/worksheets\/sheet1\.xml$/i.test(name)) ||
    Object.keys(entries).find((name) => /xl\/worksheets\/sheet\d+\.xml$/i.test(name));
  if (!sheetName) throw new Error('Workbook has no worksheet');
  const strings = entries['xl/sharedStrings.xml']
    ? sharedStrings(entries['xl/sharedStrings.xml'].toString('utf8'))
    : [];
  return firstColumnFromSheet(entries[sheetName].toString('utf8'), strings);
}

function idsFromUpload(filename, buffer) {
  const name = String(filename || '').toLowerCase();
  if (name.endsWith('.xlsx')) return idsFromXlsx(buffer);
  return idsFromText(buffer.toString('utf8'));
}

module.exports = { idsFromText, idsFromUpload };
