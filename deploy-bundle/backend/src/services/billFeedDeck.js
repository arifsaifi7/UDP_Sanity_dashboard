const PptxGenJS = require('pptxgenjs');
const { runQuery, runQueryCapped } = require('./oracle');

const SUMMARY_SQL = 'SELECT * FROM BILL_FEED_RECO_SUMMARY@PRDK6CAT';
const CU_SQL = 'SELECT * FROM BILL_FEED_RECO_SUMMARY_CUWISE@PRDK6CAT';
const TRANS_SQL = 'SELECT * FROM FX_DUNNING_PROFILE_TRANS@PRDK6CAT';

const LOB_ORDER = ['Black', 'Mobility', 'Telemedia'];
const REMARKS = [
  { key: 'policy', label: 'Policy_id Not Found' },
  { key: 'kci', label: 'KCI number not numeric' },
  { key: 'nowf', label: 'Profile open, no workflow' },
  { key: 'old', label: 'Old profile already active' },
];

const NAVY = '0B1F33';
const TEAL = '0E7C66';
const MUTED = '3D4C5C';
const RED = 'B42318';
const GREEN = '067647';
const AMBER = 'B54708';
const INK = '0B1F33';
const CARD = 'F4F7F6';
const WHITE = 'FFFFFF';

function num(value) {
  if (value == null || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const parsed = Number(String(value).replace(/,/g, '').trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

function comma(value) {
  return Math.round(Number(value) || 0).toLocaleString('en-US');
}

function signed(value) {
  const n = Math.round(Number(value) || 0);
  if (n > 0) return `+${comma(n)}`;
  if (n < 0) return `-${comma(Math.abs(n))}`;
  return '0';
}

function pct(part, whole, digits) {
  if (!whole) return '0%';
  const places = digits == null ? 2 : digits;
  return `${((part / whole) * 100).toFixed(places)}%`;
}

function keysOf(row) {
  return row && typeof row === 'object' ? Object.keys(row) : [];
}

function pick(row, patterns) {
  const keys = keysOf(row);
  for (const pattern of patterns) {
    const key = keys.find((item) => pattern.test(item));
    if (key) return row[key];
  }
  return undefined;
}

function lobName(value) {
  const text = String(value || '').trim().toUpperCase();
  if (!text || text.includes('GRAND') || text === 'TOTAL') return '';
  if (text === 'BLACK' || text.startsWith('BLACK')) return 'Black';
  if (text === 'MOB' || text.startsWith('MOB') || text.includes('MOBILITY')) return 'Mobility';
  if (text === 'TM' || text.startsWith('TELE')) return 'Telemedia';
  return '';
}

function lobOf(row) {
  return lobName(pick(row, [/^LOB$/i, /LINE_OF_BUSINESS/i, /^CIRCLE$/i]));
}

function isTotalRow(row) {
  const blob = Object.values(row || {})
    .map((value) => String(value ?? ''))
    .join(' ')
    .toUpperCase();
  return blob.includes('GRAND TOTAL') || blob.includes('GRAND_TOTAL');
}

function remarkKind(value) {
  const text = String(value || '').toLowerCase();
  if (!text) return '';
  if (text.includes('new profile') && (text.includes('open') || text.includes('wf'))) return 'matched';
  if (text.includes('policy') && text.includes('not found')) return 'policy';
  if (text.includes('kci') || text.includes('not numeric') || text.includes('contact number')) return 'kci';
  if (
    (text.includes('wf not found') || text.includes('workflow not found') || text.includes('no workflow')) &&
    (text.includes('profile') || text.includes('open'))
  ) {
    return 'nowf';
  }
  if (text.includes('old profile') || text.includes('already active')) return 'old';
  return 'other';
}

function remarkOf(row) {
  return String(pick(row, [/REMARK/i, /REASON/i]) ?? '').trim();
}

function cuOf(row) {
  const named = pick(row, [/^(CU|CUSTOMER_UNIT|CUST_UNIT|UNIT_CODE|CU_CODE|CU_ID|CUSTOMERUNIT)$/i]);
  if (named != null && String(named).trim()) {
    const direct = String(named).trim().toUpperCase();
    const embedded = direct.match(/PDK\d*CU\d+/);
    return embedded ? embedded[0] : direct;
  }
  for (const value of Object.values(row || {})) {
    const match = String(value ?? '').toUpperCase().match(/PDK\d*CU\d+/);
    if (match) return match[0];
  }
  return '';
}

function metrics(row) {
  const fx = num(pick(row, [/FX_FEED_BASE/i, /^FX_FEED$/i, /^FX_BASE$/i, /^FX_CNT$/i]));
  const udp = num(pick(row, [/UDP_FEED_BASE/i, /^UDP_FEED$/i, /^UDP_BASE$/i, /^UDP_CNT$/i]));
  const gapRaw = pick(row, [/MINUS/i, /^GAP$/i, /VARIANCE/i]);
  const gap = gapRaw == null || gapRaw === '' ? fx - udp : num(gapRaw);
  return {
    fx,
    udp,
    gap,
    arp: num(pick(row, [/^ARP$/i, /ARP_CNT/i])),
    dup: num(pick(row, [/DUPLICATE/i])),
    count: num(pick(row, [/^CNT$/i, /^COUNT$/i])),
  };
}

function hasFeedColumns(row) {
  return keysOf(row).some((key) => /FX_FEED|UDP_FEED|MINUS/i.test(key));
}

function blankLob() {
  return { fx: 0, udp: 0, gap: 0, arp: 0, dup: 0, units: 0 };
}

function addMetrics(target, rowMetrics) {
  target.fx += rowMetrics.fx;
  target.udp += rowMetrics.udp;
  target.gap += rowMetrics.gap;
  target.arp += rowMetrics.arp;
  target.dup += rowMetrics.dup;
}

function publishLabel(rows) {
  for (const row of rows) {
    const raw = pick(row, [/PUBLISH_DATE/i, /PUBLISH_DT/i, /^PUBLISH$/i]);
    const parsed = parsePublish(raw);
    if (parsed) return parsed;
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).formatToParts(new Date());
  const take = (type) => parts.find((part) => part.type === type).value;
  return { label: `${take('day')} ${take('month')} ${take('year')}`, time: '00:00' };
}

function parsePublish(raw) {
  if (raw == null || raw === '') return null;
  const text = String(raw).trim();
  const month = text.match(/(\d{1,2})[-/\s]([A-Za-z]{3,})[-/\s](\d{2,4})/);
  if (month) {
    const year = month[3].length === 2 ? `20${month[3]}` : month[3];
    const mon = month[2].slice(0, 1).toUpperCase() + month[2].slice(1, 3).toLowerCase();
    const day = month[1].padStart(2, '0');
    const clock = text.match(/(\d{2})[.:](\d{2})[.:]\d{2}(?:\.\d+)?\s*(AM|PM)?/i);
    let time = '00:00';
    if (clock) {
      let hour = Number(clock[1]);
      const minute = clock[2];
      const period = (clock[3] || '').toUpperCase();
      if (period === 'PM' && hour < 12) hour += 12;
      if (period === 'AM' && hour === 12) hour = 0;
      time = `${String(hour).padStart(2, '0')}:${minute}`;
    }
    return { label: `${day} ${mon} ${year}`, time };
  }
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return { label: `${iso[3]} ${months[Number(iso[2]) - 1]} ${iso[1]}`, time: '00:00' };
  }
  return null;
}

function shortLob(name) {
  if (name === 'Telemedia') return 'TM';
  if (name === 'Mobility') return 'MOB';
  return 'Black';
}

function buildStory(summaryRows, cuRows, transRows) {
  const summary = (summaryRows || []).filter((row) => !isTotalRow(row) && lobOf(row));
  const cuSource = (cuRows && cuRows.length ? cuRows : []).filter((row) => !isTotalRow(row));
  const trans = (transRows || []).filter((row) => !isTotalRow(row));
  const unitRows = cuSource.length ? cuSource : trans.filter(hasFeedColumns);
  const publish = publishLabel(summary.length ? summary : unitRows);

  const lobs = {};
  LOB_ORDER.forEach((name) => {
    lobs[name] = blankLob();
  });
  const remarkGap = {};
  REMARKS.forEach((item) => {
    remarkGap[item.key] = { Black: 0, Mobility: 0, Telemedia: 0 };
  });
  let otherGap = { Black: 0, Mobility: 0, Telemedia: 0 };
  let matchedAlign = true;
  let sawMatched = false;

  const detailed = summary.some((row) => remarkOf(row));
  summary.forEach((row) => {
    if (detailed && !remarkOf(row)) return;
    const lob = lobOf(row);
    if (!lobs[lob]) return;
    const value = metrics(row);
    addMetrics(lobs[lob], value);
    const kind = remarkKind(remarkOf(row));
    if (kind === 'matched') {
      sawMatched = true;
      if (Math.round(value.fx) !== Math.round(value.udp)) matchedAlign = false;
    } else if (kind && kind !== 'other' && remarkGap[kind]) {
      remarkGap[kind][lob] += value.gap;
    } else if (value.gap) {
      otherGap[lob] += value.gap;
    }
  });

  const total = blankLob();
  LOB_ORDER.forEach((name) => addMetrics(total, lobs[name]));

  const cuMap = new Map();
  const unitSets = { Black: new Set(), Mobility: new Set(), Telemedia: new Set() };
  const duplicateCus = [];
  const zeroRows = [];

  unitRows.forEach((row) => {
    const lob = lobOf(row);
    const cu = cuOf(row);
    if (!lob || !cu || !lobs[lob]) return;
    unitSets[lob].add(cu);
    const value = metrics(row);
    const kind = remarkKind(remarkOf(row));
    const current = cuMap.get(`${lob}|${cu}`) || {
      lob,
      cu,
      gap: 0,
      policy: 0,
      matched: 0,
      dup: 0,
    };
    current.gap += value.gap;
    current.dup += value.dup;
    if (kind === 'policy') current.policy += value.gap;
    if (kind === 'matched') current.matched += value.fx || value.udp;
    cuMap.set(`${lob}|${cu}`, current);
    if (value.dup > 0) duplicateCus.push({ lob, cu, matched: kind === 'matched' || value.gap === 0 });
    if (!value.fx && !value.udp && !value.gap && kind && kind !== 'matched') {
      zeroRows.push({ lob, cu, remark: REMARKS.find((item) => item.key === kind)?.label || remarkOf(row) });
    }
  });

  trans.forEach((row) => {
    if (hasFeedColumns(row)) return;
    const lob = lobOf(row);
    const cu = cuOf(row);
    const kind = remarkKind(remarkOf(row));
    const value = metrics(row);
    if (lob && cu && kind && kind !== 'matched' && !value.fx && !value.udp && !value.gap && !value.count) {
      zeroRows.push({ lob, cu, remark: REMARKS.find((item) => item.key === kind)?.label || remarkOf(row) });
    }
  });

  LOB_ORDER.forEach((name) => {
    lobs[name].units = unitSets[name].size;
    total.units += lobs[name].units;
  });

  const ranked = [...cuMap.values()].filter((item) => item.gap > 0).sort((a, b) => b.gap - a.gap);
  const top = ranked.slice(0, 6);
  const otherCuGap = ranked.slice(6).reduce((sum, item) => sum + item.gap, 0);
  const focus = ranked.slice(0, 2);
  const focusGap = focus.reduce((sum, item) => sum + item.gap, 0);
  const focusPolicy = focus.reduce((sum, item) => sum + item.policy, 0);

  const remarks = REMARKS.map((item) => {
    const byLob = remarkGap[item.key];
    const amount = byLob.Black + byLob.Mobility + byLob.Telemedia;
    return { ...item, byLob, total: amount };
  }).filter((item) => item.total !== 0);
  const otherAmount = otherGap.Black + otherGap.Mobility + otherGap.Telemedia;
  if (otherAmount) {
    remarks.push({ key: 'other', label: 'Other', byLob: otherGap, total: otherAmount });
  }

  return {
    publish,
    lobs,
    total,
    remarks,
    ranked,
    top,
    otherCuGap,
    focus,
    focusGap,
    focusPolicy,
    duplicateCus,
    zeroRows: uniqueZero(zeroRows),
    matchedAlign: !sawMatched || matchedAlign,
    sawMatched,
  };
}

function uniqueZero(rows) {
  const seen = new Set();
  return rows.filter((row) => {
    const key = `${row.lob}|${row.cu}|${row.remark}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 2);
}

function gapSentence(story) {
  const gap = story.total.gap;
  if (gap > 0) return `FX is ahead of UDP by ${comma(gap)}`;
  if (gap < 0) return `UDP is ahead of FX by ${comma(Math.abs(gap))}`;
  return 'FX matches UDP';
}

function headline(story) {
  const match = pct(story.total.udp, story.total.fx, 2);
  const policy = story.remarks.find((item) => item.key === 'policy');
  const lead = story.focus[0];
  let text = `${comma(story.total.udp)} records match exactly — ${match} of FX.`;
  if (story.total.gap > 0) {
    text += ` The entire ${comma(story.total.gap)} gap is exception volume that never reached UDP.`;
    if (policy) text += ` Policy_id Not Found is ${comma(policy.total)} of that gap`;
    if (lead) text += `, and ${lead.lob} ${lead.cu} alone is ${comma(lead.policy || lead.gap)}.`;
    else if (policy) text += '.';
  }
  return text;
}

function lobFoot(story) {
  const units = LOB_ORDER.filter((name) => story.lobs[name].units).map(
    (name) => `${name} is ${story.lobs[name].units} customer unit${story.lobs[name].units === 1 ? '' : 's'}`
  );
  const names = story.remarks.map((item) => item.label).join(', ');
  const dupLobs = [...new Set(story.duplicateCus.map((item) => item.lob))];
  const dupText = story.total.dup
    ? ` Duplicate account count is ${comma(story.total.dup)}${
        dupLobs.length ? `, on ${dupLobs.join(' and ')} rows that already match` : ''
      }.`
    : '';
  const aligned = story.matchedAlign ? 'Every New Profile and WF Opened row has FX equal to UDP. ' : '';
  const unitText = units.length ? `${units.join(', ')}. ` : '';
  const remarkText = names ? `Remarks that create the gap: ${names}.` : '';
  return `${aligned}${unitText.trim()} ${dupText} ${remarkText}`.replace(/\s+/g, ' ').trim();
}

function lobCardLine(story, name) {
  const lob = story.lobs[name];
  const biggest = LOB_ORDER.reduce((best, item) => (story.lobs[item].gap > story.lobs[best].gap ? item : best), 'Black');
  if (lob.dup > 0) {
    return `Gap ${comma(lob.gap)}   ·   ${comma(lob.dup)} duplicate account${lob.dup === 1 ? '' : 's'}`;
  }
  if (name === biggest && lob.gap > 0 && story.total.gap) {
    return `Gap ${comma(lob.gap)}   ·   ${pct(lob.gap, story.total.gap, 1)} of the variance`;
  }
  return `Gap ${comma(lob.gap)}   ·   ${pct(lob.udp, lob.fx, 2)} matched`;
}

function barReading(story, name) {
  const lob = story.lobs[name];
  if (name === 'Black') {
    return `Bars are ${lob.gap === 0 ? 'equal' : 'level'}. ${comma(lob.fx)} and ${comma(lob.udp)}. This is ${pct(
      lob.fx,
      story.total.fx,
      1
    )} of the FX book, and the gap is ${comma(lob.gap)}.`;
  }
  if (name === 'Mobility') {
    const dup = lob.dup
      ? ` ${comma(lob.dup)} duplicate flag${lob.dup === 1 ? ' sits' : 's sit'} on matched rows.`
      : '';
    return `${comma(lob.fx)} against ${comma(lob.udp)}. FX is ahead by ${comma(lob.gap)}.${dup}`;
  }
  return `${comma(lob.fx)} against ${comma(lob.udp)}. The ${comma(lob.gap)} gap is the one that shows on this scale.`;
}

function slide3Title(story) {
  if (story.focus.length < 2 || !story.total.gap) return 'Where the gap sits by customer unit';
  const share = pct(story.focusGap, story.total.gap, 1);
  const same = story.focus[0].lob === story.focus[1].lob;
  return same
    ? `Two ${story.focus[0].lob} units are ${share} of the gap`
    : `Two customer units are ${share} of the gap`;
}

function restBody(story) {
  const phrases = {
    kci: (amount) => `${comma(amount)} KCI contact numbers that are not numeric`,
    nowf: (amount) => `${comma(amount)} profiles open with no workflow`,
    old: (amount) => `${comma(amount)} old profiles already active`,
    other: (amount) => `${comma(amount)} other exceptions`,
  };
  const outsidePolicy =
    (story.remarks.find((item) => item.key === 'policy')?.total || 0) - story.focusPolicy;
  const parts = [];
  if (outsidePolicy > 0) parts.push(`${comma(outsidePolicy)} other policy-id misses`);
  story.remarks
    .filter((item) => item.key !== 'policy')
    .forEach((item) => parts.push((phrases[item.key] || phrases.other)(item.total)));
  if (!parts.length) return 'The remaining gap is spread across smaller customer units.';
  if (parts.length === 1) return `${parts[0]}.`;
  return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}.`;
}

function duplicatePhrase(items) {
  const byLob = new Map();
  items.forEach((item) => {
    const list = byLob.get(item.lob) || [];
    if (!list.includes(item.cu)) list.push(item.cu);
    byLob.set(item.lob, list);
  });
  return [...byLob.entries()]
    .map(([lob, units]) =>
      units.length === 1 ? `${lob} ${units[0]}` : `${lob} ${units.slice(0, -1).join(', ')} and ${units[units.length - 1]}`
    )
    .join('; ');
}

function text(slide, body, opts) {
  slide.addText(body, {
    fontFace: 'Calibri',
    margin: 0,
    valign: 'top',
    ...opts,
  });
}

function shell(slide) {
  slide.addShape('rect', { x: 0, y: 0, w: 13.33, h: 7.5, fill: { color: WHITE } });
  slide.addShape('rect', { x: 0, y: 0, w: 0.12, h: 7.5, fill: { color: TEAL } });
}

function footer(slide, story, page) {
  text(slide, `FX vs UDP profile feed  ·  Publish date ${story.publish.label}`, {
    x: 0.42,
    y: 7.12,
    w: 9.2,
    h: 0.28,
    fontSize: 11,
    color: MUTED,
  });
  text(slide, `${page}   /   4`, {
    x: 11.2,
    y: 7.12,
    w: 1.7,
    h: 0.28,
    fontSize: 11,
    color: MUTED,
    align: 'right',
  });
}

function kpi(slide, x, label, value, note, accent, valueColor) {
  slide.addShape('roundRect', { x, y: 1.46, w: x > 9 ? 2.95 : 3.05, h: 1.38, fill: { color: CARD }, rectRadius: 0.06 });
  slide.addShape('rect', { x, y: 1.46, w: 0.07, h: 1.38, fill: { color: accent } });
  text(slide, label, { x: x + 0.18, y: 1.56, w: 2.7, h: 0.26, fontSize: 11, bold: true, color: MUTED });
  text(slide, value, { x: x + 0.18, y: 1.8, w: 2.7, h: 0.46, fontSize: 26, bold: true, color: valueColor });
  text(slide, note, { x: x + 0.18, y: 2.32, w: 2.7, h: 0.42, fontSize: 12, color: MUTED });
}

function addSlide1(pptx, story) {
  const slide = pptx.addSlide();
  shell(slide);
  text(slide, 'FX vs UDP FEED RECONCILIATION', {
    x: 0.42, y: 0.22, w: 12.4, h: 0.28, fontSize: 13, bold: true, color: TEAL,
  });
  text(slide, gapSentence(story), {
    x: 0.42, y: 0.48, w: 12.4, h: 0.48, fontSize: 30, bold: true, color: NAVY,
  });
  text(slide, `Profile and workflow publish   ·   ${story.publish.label}   ·   ${comma(story.total.units)} customer units`, {
    x: 0.42, y: 0.98, w: 12.4, h: 0.3, fontSize: 15, color: MUTED,
  });
  kpi(slide, 0.42, 'FX FEED BASE', comma(story.total.fx), 'Records in the FX feed', NAVY, NAVY);
  kpi(slide, 3.59, 'UDP FEED BASE', comma(story.total.udp), 'New profile and workflow opened', TEAL, TEAL);
  kpi(
    slide,
    6.76,
    'FX − UDP',
    signed(story.total.gap),
    story.total.gap > 0 ? 'FX is higher on every gap row' : 'No feed gap',
    RED,
    RED
  );
  kpi(
    slide,
    9.93,
    'ARP',
    comma(story.total.arp),
    story.total.arp ? 'ARP residue on the feed' : 'No ARP-only residue',
    GREEN,
    GREEN
  );
  slide.addShape('roundRect', { x: 0.42, y: 3.02, w: 12.46, h: 1.22, fill: { color: NAVY }, rectRadius: 0.06 });
  text(slide, 'HEADLINE', { x: 0.64, y: 3.14, w: 12, h: 0.26, fontSize: 11, bold: true, color: '8EE0C8' });
  text(slide, headline(story), { x: 0.64, y: 3.4, w: 12, h: 0.72, fontSize: 16, color: WHITE });

  const tones = {
    Black: { fill: 'E7F5F1', bar: GREEN, label: GREEN },
    Mobility: { fill: 'FBF4EC', bar: AMBER, label: AMBER },
    Telemedia: { fill: 'FBF0EE', bar: RED, label: RED },
  };
  LOB_ORDER.forEach((name, index) => {
    const x = 0.42 + index * 4.16;
    const tone = tones[name];
    const lob = story.lobs[name];
    const joiner = lob.gap === 0 ? '  =  ' : '  vs  ';
    slide.addShape('roundRect', { x, y: 4.42, w: 4.04, h: 1.18, fill: { color: tone.fill }, rectRadius: 0.06 });
    slide.addShape('rect', { x, y: 4.42, w: 0.07, h: 1.18, fill: { color: tone.bar } });
    text(slide, name.toUpperCase(), { x: x + 0.22, y: 4.52, w: 3.7, h: 0.26, fontSize: 12, bold: true, color: tone.label });
    text(slide, `${comma(lob.fx)}${joiner}${comma(lob.udp)}`, {
      x: x + 0.22, y: 4.78, w: 3.7, h: 0.32, fontSize: 16, bold: true, color: NAVY,
    });
    text(slide, lobCardLine(story, name), { x: x + 0.22, y: 5.14, w: 3.7, h: 0.32, fontSize: 12, color: MUTED });
  });
  text(slide, lobFoot(story), { x: 0.42, y: 5.76, w: 12.46, h: 1.2, fontSize: 14, color: MUTED });
  footer(slide, story, 1);
}

function addSlide2(pptx, story) {
  const slide = pptx.addSlide();
  shell(slide);
  text(slide, 'VOLUME BY LINE OF BUSINESS', {
    x: 0.42, y: 0.22, w: 8.4, h: 0.26, fontSize: 13, bold: true, color: TEAL,
  });
  text(slide, 'FX feed against UDP feed', {
    x: 0.42, y: 0.48, w: 8.6, h: 0.42, fontSize: 28, bold: true, color: NAVY,
  });
  slide.addChart(pptx.ChartType.bar, [
    { name: 'FX feed', labels: LOB_ORDER, values: LOB_ORDER.map((name) => story.lobs[name].fx) },
    { name: 'UDP feed', labels: LOB_ORDER, values: LOB_ORDER.map((name) => story.lobs[name].udp) },
  ], {
    x: 0.3, y: 1.15, w: 8.15, h: 5.55, barDir: 'col', barGrouping: 'clustered',
    chartColors: [NAVY, TEAL], showLegend: true, legendPos: 'b', showTitle: false, showValue: false,
    chartArea: { fill: { color: WHITE } },
    catAxisLabelColor: MUTED, valAxisLabelColor: MUTED, catAxisLabelFontSize: 11, valAxisLabelFontSize: 10,
    catAxisLabelFontFace: 'Calibri', valAxisLabelFontFace: 'Calibri',
  });
  slide.addShape('roundRect', { x: 8.6, y: 1.2, w: 4.3, h: 5.5, fill: { color: CARD }, rectRadius: 0.06 });
  text(slide, 'READING THE BARS', { x: 8.82, y: 1.36, w: 3.95, h: 0.28, fontSize: 12, bold: true, color: TEAL });
  const blurbs = [
    ['Black', barReading(story, 'Black')],
    ['Mobility', barReading(story, 'Mobility')],
    ['Telemedia', barReading(story, 'Telemedia')],
    ['Total', `FX ${comma(story.total.fx)}. UDP ${comma(story.total.udp)}. Difference ${signed(story.total.gap)}. Match rate ${pct(story.total.udp, story.total.fx, 2)}.`],
  ];
  blurbs.forEach(([title, body], index) => {
    const y = 1.78 + index * 1.15;
    text(slide, title, { x: 8.82, y, w: 3.9, h: 0.24, fontSize: 14, bold: true, color: NAVY });
    text(slide, body, { x: 8.82, y: y + 0.26, w: 3.9, h: 0.78, fontSize: 13, color: MUTED });
  });
  footer(slide, story, 2);
}

function addSlide3(pptx, story) {
  const slide = pptx.addSlide();
  shell(slide);
  text(slide, 'WHERE TO LOOK', { x: 0.42, y: 0.2, w: 12.4, h: 0.26, fontSize: 13, bold: true, color: TEAL });
  text(slide, slide3Title(story), { x: 0.42, y: 0.44, w: 12.4, h: 0.4, fontSize: 26, bold: true, color: NAVY });
  const labels = story.top.map((item) => `${shortLob(item.lob)}  ${item.cu}`);
  const values = story.top.map((item) => item.gap);
  if (story.otherCuGap > 0) {
    labels.push('All other gaps');
    values.push(story.otherCuGap);
  }
  if (labels.length) {
    slide.addChart(pptx.ChartType.bar, [{ name: 'FX − UDP', labels, values }], {
      x: 0.22, y: 1.05, w: 7.5, h: 5.7, barDir: 'bar', barGrouping: 'clustered',
      chartColors: [RED], showLegend: false, showTitle: false, showValue: false,
      catAxisLabelColor: MUTED, valAxisLabelColor: MUTED, catAxisLabelFontSize: 11, valAxisLabelFontSize: 10,
      catAxisLabelFontFace: 'Calibri', valAxisLabelFontFace: 'Calibri',
    });
  } else {
    text(slide, 'Customer-unit rows were not returned, so the gap cannot be split by unit yet.', {
      x: 0.42, y: 2.2, w: 7, h: 1, fontSize: 16, color: MUTED,
    });
  }

  const [first, second] = story.focus;
  const startBody = first
    ? second
      ? `${first.cu} policy_id is ${comma(first.policy || first.gap)}. ${second.cu} policy_id is ${comma(
          second.policy || second.gap
        )}. Together ${comma(story.focusGap)} records. Both units also published a matched base: ${comma(
          first.matched
        )} and ${comma(second.matched)}.`
      : `${first.lob} ${first.cu} is ${comma(first.gap)} of the gap. Its matched base is ${comma(first.matched)}.`
    : 'No customer unit carries a positive FX − UDP gap.';
  const cards = [
    [RED, 'START HERE', startBody],
    [AMBER, `THEN THE REST — ${comma(Math.max(story.total.gap - story.focusGap, 0))}`, restBody(story)],
    [
      '0A5C4C',
      story.total.arp ? 'REVIEW ARP' : 'DO NOT OPEN ARP',
      story.duplicateCus.length
        ? `ARP is ${comma(story.total.arp)} on every row. The duplicate flags are ${duplicatePhrase(
            story.duplicateCus
          )}, each on a row that already matches UDP.`
        : `ARP is ${comma(story.total.arp)} on every row. No duplicate-account flags were returned.`,
    ],
  ];
  cards.forEach(([color, title, body], index) => {
    const y = 1.15 + index * 1.9;
    slide.addShape('roundRect', { x: 7.85, y, w: 5.05, h: 1.75, fill: { color: CARD }, rectRadius: 0.06 });
    slide.addShape('rect', { x: 7.85, y, w: 0.07, h: 1.75, fill: { color } });
    text(slide, title, { x: 8.1, y: y + 0.12, w: 4.65, h: 0.28, fontSize: 12, bold: true, color });
    text(slide, body, { x: 8.1, y: y + 0.46, w: 4.6, h: 1.15, fontSize: 14, color: NAVY });
  });
  footer(slide, story, 3);
}

function cell(value, opts = {}) {
  return {
    text: String(value),
    options: { fill: { color: WHITE }, color: INK, align: 'right', valign: 'middle', ...opts },
  };
}

function headerCell(value) {
  return cell(value, { fill: { color: NAVY }, color: WHITE, bold: true, align: 'left' });
}

function addSlide4(pptx, story) {
  const slide = pptx.addSlide();
  shell(slide);
  const policy = story.remarks.find((item) => item.key === 'policy');
  text(slide, 'VARIANCE AND CLOSE', { x: 0.42, y: 0.12, w: 12.4, h: 0.22, fontSize: 12, bold: true, color: TEAL });
  text(slide, `Where the ${comma(Math.abs(story.total.gap))} comes from`, {
    x: 0.42, y: 0.32, w: 12.4, h: 0.36, fontSize: 24, bold: true, color: NAVY,
  });
  text(
    slide,
    policy
      ? `Exception rows never reached UDP. Policy_id Not Found is ${comma(policy.total)}, and ${comma(
          policy.byLob.Telemedia
        )} of those are Telemedia.`
      : 'Exception rows are the FX records that did not reach UDP.',
    { x: 0.42, y: 0.68, w: 12.4, h: 0.26, fontSize: 13, color: MUTED }
  );

  const head = ['LOB', 'Units', 'FX feed', 'UDP feed', 'FX − UDP', 'Match', 'ARP', 'Duplicates'].map((item, index) =>
    headerCell(item, index === 0)
  );
  head.forEach((item, index) => {
    item.options.align = index === 0 ? 'left' : 'right';
  });
  const lobRows = LOB_ORDER.map((name) => {
    const lob = story.lobs[name];
    return [
      cell(name, { align: 'left' }),
      cell(comma(lob.units)),
      cell(comma(lob.fx)),
      cell(comma(lob.udp)),
      cell(signed(lob.gap)),
      cell(pct(lob.udp, lob.fx, 2)),
      cell(comma(lob.arp)),
      cell(comma(lob.dup)),
    ];
  });
  const grand = [
    cell('Grand total', { align: 'left', bold: true, fill: { color: CARD } }),
    cell(comma(story.total.units), { bold: true, fill: { color: CARD } }),
    cell(comma(story.total.fx), { bold: true, fill: { color: CARD } }),
    cell(comma(story.total.udp), { bold: true, fill: { color: CARD } }),
    cell(signed(story.total.gap), { bold: true, fill: { color: CARD } }),
    cell(pct(story.total.udp, story.total.fx, 2), { bold: true, fill: { color: CARD } }),
    cell(comma(story.total.arp), { bold: true, fill: { color: CARD } }),
    cell(comma(story.total.dup), { bold: true, fill: { color: CARD } }),
  ];
  slide.addTable([head, ...lobRows, grand], {
    x: 0.42, y: 1.02, w: 12.48, h: 1.7, colW: [1.7, 1.15, 1.55, 1.55, 1.45, 1.35, 1.2, 1.53],
    border: [{ pt: 0.5, color: 'E6E1DA' }], fontFace: 'Calibri', fontSize: 11, color: INK, valign: 'middle',
  });

  const remarkHead = ['Remark', 'Black', 'Mobility', 'Telemedia', 'Total', 'Share'].map((item, index) => {
    const made = headerCell(item);
    made.options.align = index === 0 ? 'left' : 'right';
    return made;
  });
  const remarkRows = story.remarks.map((item) => [
    cell(item.label, { align: 'left' }),
    cell(comma(item.byLob.Black)),
    cell(comma(item.byLob.Mobility)),
    cell(comma(item.byLob.Telemedia)),
    cell(comma(item.total)),
    cell(pct(item.total, story.total.gap || item.total, 1)),
  ]);
  const gapShare = { Black: story.lobs.Black.gap, Mobility: story.lobs.Mobility.gap, Telemedia: story.lobs.Telemedia.gap };
  remarkRows.push([
    cell('Gap total', { align: 'left', bold: true, fill: { color: CARD } }),
    cell(comma(gapShare.Black), { bold: true, fill: { color: CARD } }),
    cell(comma(gapShare.Mobility), { bold: true, fill: { color: CARD } }),
    cell(comma(gapShare.Telemedia), { bold: true, fill: { color: CARD } }),
    cell(comma(story.total.gap), { bold: true, fill: { color: CARD } }),
    cell('100%', { bold: true, fill: { color: CARD } }),
  ]);
  slide.addTable([remarkHead, ...remarkRows], {
    x: 0.42, y: 2.86, w: 12.48, h: 1.98, colW: [3.3, 1.7, 1.9, 2.0, 1.7, 1.88],
    border: [{ pt: 0.5, color: 'E6E1DA' }], fontFace: 'Calibri', fontSize: 11, color: INK, valign: 'middle',
  });

  const actions = actionCards(story);
  actions.forEach((action, index) => {
    const x = 0.42 + index * 4.21;
    slide.addShape('roundRect', { x, y: 5.0, w: 4.05, h: 1.42, fill: { color: CARD }, rectRadius: 0.06 });
    slide.addShape('ellipse', { x: x + 0.12, y: 5.12, w: 0.32, h: 0.32, fill: { color: action.color } });
    text(slide, String(index + 1), {
      x: x + 0.12, y: 5.16, w: 0.32, h: 0.26, fontSize: 12, bold: true, color: WHITE, align: 'center',
    });
    text(slide, action.title, { x: x + 0.5, y: 5.1, w: 3.4, h: 0.34, fontSize: 13, bold: true, color: NAVY });
    text(slide, action.body, { x: x + 0.14, y: 5.48, w: 3.75, h: 0.84, fontSize: 12, color: MUTED });
  });

  const zero = story.zeroRows[0];
  const zeroText = zero ? ` ${zero.lob} ${zero.cu} has a ${zero.remark} remark with zero records.` : '';
  text(
    slide,
    `Publish time ${story.publish.label} ${story.publish.time}. Matched volume is New Profile and WF Opened.${zeroText}`,
    { x: 0.42, y: 6.5, w: 12.48, h: 0.48, fontSize: 12, color: MUTED }
  );
  footer(slide, story, 4);
}

function actionCards(story) {
  const [first, second] = story.focus;
  const sameLob = first && second && first.lob === second.lob ? first.lob : '';
  const policyLed = story.focusGap > 0 && story.focusPolicy / story.focusGap > 0.8;
  const clearTitle = sameLob && policyLed ? `Clear two ${sameLob} policy gaps` : 'Clear the two largest gaps';
  const clearBody = first && second
    ? `${first.cu} and ${second.cu} are ${comma(story.focusGap)} of ${comma(story.total.gap)}. That is ${pct(
        story.focusGap,
        story.total.gap,
        1
      )} of FX − UDP.`
    : 'Open the customer units at the top of the gap chart first.';
  const rest = Math.max(story.total.gap - story.focusGap, 0);
  const dup = duplicatePhrase(story.duplicateCus);
  return [
    { color: RED, title: first && second ? clearTitle : 'Clear the largest gap', body: clearBody },
    { color: AMBER, title: `Sweep the remaining ${comma(rest)}`, body: restBody(story) },
    {
      color: GREEN,
      title: story.total.arp ? 'Review ARP' : 'ARP stays closed',
      body: dup
        ? `Review only ${dup}. Both rows already match.`
        : 'ARP is zero, and no duplicate account was flagged.',
    },
  ];
}

async function renderDeck(story) {
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: 'EXEC', width: 13.33, height: 7.5 });
  pptx.layout = 'EXEC';
  pptx.author = 'UDP Sanity Dashboard';
  pptx.title = `FX vs UDP profile feed ${story.publish.label}`;
  pptx.subject = 'FX vs UDP feed reconciliation';
  addSlide1(pptx, story);
  addSlide2(pptx, story);
  addSlide3(pptx, story);
  addSlide4(pptx, story);
  return pptx.write({ outputType: 'nodebuffer' });
}

function safeIdent(name) {
  return /^[A-Za-z][A-Za-z0-9_$#]*$/.test(String(name || ''));
}

async function loadTrans(conn) {
  let count = 0;
  try {
    const counted = await runQuery(
      conn,
      'SELECT COUNT(*) AS CNT FROM FX_DUNNING_PROFILE_TRANS@PRDK6CAT',
      {},
      { maxRows: 1 }
    );
    count = num(pick(counted[0] || {}, [/^CNT$/i]));
  } catch (err) {
    console.error('[bill-feed] transaction count failed:', err.message);
  }
  if (count > 8000) {
    const sample = await runQuery(
      conn,
      'SELECT * FROM FX_DUNNING_PROFILE_TRANS@PRDK6CAT WHERE ROWNUM <= 1',
      {},
      { maxRows: 1 }
    );
    const keys = keysOf(sample[0]);
    const lob = keys.find((key) => /^LOB$/i.test(key));
    const remark = keys.find((key) => /REMARK/i.test(key));
    const cu = keys.find((key) => /^(CU|CUSTOMER_UNIT|CUST_UNIT|UNIT_CODE|CU_CODE|CU_ID)$/i.test(key));
    const dims = [lob, cu, remark].filter((key) => key && safeIdent(key));
    if (dims.length >= 2) {
      const sql = `SELECT ${dims.join(', ')}, COUNT(*) AS CNT FROM FX_DUNNING_PROFILE_TRANS@PRDK6CAT GROUP BY ${dims.join(', ')}`;
      const rows = await runQuery(conn, sql, {}, { maxRows: 8000 });
      return rows;
    }
    return [];
  }
  const result = await runQueryCapped(conn, TRANS_SQL, {}, 8000);
  return result.rows || [];
}

async function buildExecutivePpt(conn) {
  const summary = await runQueryCapped(conn, SUMMARY_SQL, {}, 2000);
  if (!summary.rows || !summary.rows.length) {
    const error = new Error('BILL_FEED_RECO_SUMMARY returned no rows, so the executive deck was not created.');
    error.status = 404;
    throw error;
  }
  let cuRows = [];
  try {
    const cu = await runQueryCapped(conn, CU_SQL, {}, 8000);
    cuRows = cu.rows || [];
  } catch (err) {
    console.error('[bill-feed] customer-unit query failed:', err.message);
  }
  let transRows = [];
  try {
    transRows = await loadTrans(conn);
  } catch (err) {
    console.error('[bill-feed] transaction query failed:', err.message);
  }
  const story = buildStory(summary.rows, cuRows, transRows);
  const buffer = await renderDeck(story);
  const stamp = story.publish.label.replace(/\s+/g, '');
  return { buffer, filename: `FX_UDP_Profile_Feed_Executive_${stamp}.pptx` };
}

module.exports = { buildStory, renderDeck, buildExecutivePpt, parsePublish };
