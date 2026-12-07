/**
 * Small multi-page PDF writer. Built-in Helvetica only, so the deploy
 * bundle does not need an extra PDF package.
 */

const PAGE_W = 842;
const PAGE_H = 595;
const MARGIN = 32;

function pdfEscape(text) {
  return String(text == null ? '' : text)
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function clip(text, n) {
  const s = String(text == null ? '' : text);
  if (s.length <= n) return s;
  return s.slice(0, Math.max(1, n - 1)) + '~';
}

class Doc {
  constructor() {
    this.pages = [];
    this.page = '';
    this.y = PAGE_H - MARGIN;
    this.pageNo = 0;
  }

  cmd(s) {
    this.page += s + '\n';
  }

  openPage() {
    this.page = '';
    this.y = PAGE_H - MARGIN;
    this.pageNo += 1;
  }

  closePage() {
    this.cmd('0.45 0.45 0.5 rg');
    this.cmd('BT');
    this.cmd('/F1 8 Tf');
    this.cmd(`1 0 0 1 ${MARGIN} 16 Tm`);
    this.cmd(`(Page ${this.pageNo}) Tj`);
    this.cmd('ET');
    this.pages.push(this.page);
  }

  ensure(height) {
    if (this.y - height < MARGIN + 8) {
      this.closePage();
      this.openPage();
    }
  }

  fillRect(x, y, w, h, rgb) {
    const [r, g, b] = rgb;
    this.cmd(`${r} ${g} ${b} rg`);
    this.cmd(`${x} ${y} ${w} ${h} re f`);
  }

  text(str, x, y, size, font, rgb) {
    const [r, g, b] = rgb || [0.1, 0.12, 0.16];
    this.cmd(`${r} ${g} ${b} rg`);
    this.cmd('BT');
    this.cmd(`/${font || 'F1'} ${size} Tf`);
    this.cmd(`1 0 0 1 ${x} ${y} Tm`);
    this.cmd(`(${pdfEscape(str)}) Tj`);
    this.cmd('ET');
  }

  gap(n) {
    this.y -= n;
  }
}

const LEVEL_COLOR = {
  ok: [0.09, 0.55, 0.3],
  warning: [0.75, 0.4, 0.02],
  critical: [0.8, 0.05, 0.12],
  failed: [0.8, 0.05, 0.12],
};

function levelLabel(level) {
  if (level === 'ok') return 'OK';
  if (level === 'warning') return 'WARNING';
  if (level === 'critical') return 'CRITICAL';
  return 'FAILED';
}

function drawTable(doc, columns, rows) {
  const usable = PAGE_W - MARGIN * 2;
  const count = Math.max(columns.length, 1);
  const colW = usable / count;
  const fontSize = colW < 52 ? 6 : 7;
  const chars = Math.max(4, Math.floor((colW - 6) / (fontSize * 0.52)));
  const rowH = 13;

  const header = () => {
    doc.ensure(rowH + 2);
    doc.fillRect(MARGIN, doc.y - 10, usable, rowH, [0.12, 0.06, 0.22]);
    columns.forEach((col, i) => {
      doc.text(clip(col, chars), MARGIN + i * colW + 3, doc.y - 6, fontSize, 'F2', [1, 1, 1]);
    });
    doc.y -= rowH;
  };

  header();
  rows.forEach((row, idx) => {
    if (doc.y - rowH < MARGIN + 8) {
      doc.closePage();
      doc.openPage();
      header();
    }
    if (idx % 2 === 0) {
      doc.fillRect(MARGIN, doc.y - 10, usable, rowH, [0.96, 0.96, 0.98]);
    }
    columns.forEach((col, i) => {
      doc.text(clip(row[col], chars), MARGIN + i * colW + 3, doc.y - 6, fontSize, 'F1', [0.12, 0.14, 0.18]);
    });
    doc.y -= rowH;
  });
}

function buildSanityPdf(run) {
  const doc = new Doc();
  doc.openPage();

  doc.fillRect(0, PAGE_H - 46, PAGE_W, 46, [0.1, 0.04, 0.2]);
  doc.text('UDP SANITY REPORT', MARGIN, PAGE_H - 28, 16, 'F2', [1, 1, 1]);
  doc.y = PAGE_H - 64;

  const when = run.finished_at || run.started_at || '';
  doc.text(`When    ${when}`, MARGIN, doc.y, 10, 'F1');
  doc.gap(14);
  doc.text(`Database    ${run.connection_name || ''}`, MARGIN, doc.y, 10, 'F1');
  doc.gap(14);
  if (run.window_minutes) {
    doc.text(`Window    last ${run.window_minutes} minutes  (:mins)`, MARGIN, doc.y, 10, 'F2');
    doc.gap(14);
  }
  doc.text(`Ran by    ${run.triggered_by || ''}`, MARGIN, doc.y, 10, 'F1');
  doc.gap(14);
  doc.text(
    `Result    ${run.query_count || 0} queries    ${run.ok_count || 0} OK    ${run.warn_count || 0} warning    ${run.crit_count || 0} critical    ${run.fail_count || 0} failed`,
    MARGIN,
    doc.y,
    10,
    'F2'
  );
  doc.gap(18);

  const queries = (run.summary && run.summary.queries) || [];
  for (const q of queries) {
    doc.ensure(36);
    const color = LEVEL_COLOR[q.level] || LEVEL_COLOR.failed;
    doc.fillRect(MARGIN, doc.y - 6, 72, 14, color);
    doc.text(levelLabel(q.level), MARGIN + 8, doc.y - 2, 8, 'F2', [1, 1, 1]);
    const title = [q.category, q.name].filter(Boolean).join('  /  ');
    doc.text(title, MARGIN + 80, doc.y - 2, 11, 'F2');
    doc.gap(16);
    const where = [q.status_row, q.lob].filter(Boolean).join(' · ');
    const meta = `${where ? where + '    ' : ''}${q.rowCount == null ? '' : q.rowCount + ' rows'}${
      q.truncated ? ' (table clipped)' : ''
    }${q.elapsedMs != null ? '    ' + q.elapsedMs + ' ms' : ''}`;
    doc.text(meta, MARGIN, doc.y, 8, 'F1', [0.35, 0.38, 0.45]);
    doc.gap(12);
    if (q.error) {
      doc.text(clip(q.error, 180), MARGIN, doc.y, 9, 'F1', LEVEL_COLOR.failed);
      doc.gap(16);
      continue;
    }
    if (!q.columns || !q.columns.length) {
      doc.text('No rows returned.', MARGIN, doc.y, 9, 'F1', [0.35, 0.38, 0.45]);
      doc.gap(16);
      continue;
    }
    drawTable(doc, q.columns, q.rows || []);
    doc.gap(16);
  }

  doc.closePage();
  return encode(doc.pages);
}

function encode(pages) {
  const n = pages.length;
  const contentStart = 5;
  const pageStart = 5 + n;
  const kids = pages.map((_, i) => `${pageStart + i} 0 R`).join(' ');
  const objs = [];
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = `<< /Type /Pages /Count ${n} /Kids [${kids}] >>`;
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>';
  pages.forEach((content, i) => {
    const len = Buffer.byteLength(content, 'latin1');
    objs[contentStart + i] = `<< /Length ${len} >>\nstream\n${content}endstream`;
    objs[pageStart + i] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Contents ${contentStart + i} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>`;
  });

  let out = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 1; i < objs.length; i++) {
    offsets[i] = Buffer.byteLength(out, 'latin1');
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length}\n`;
  out += '0000000000 65535 f \n';
  for (let i = 1; i < objs.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer << /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

module.exports = { buildSanityPdf };
