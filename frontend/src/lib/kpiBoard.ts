import type { Scenario } from './types';

export interface KpiBoardRow {
  row: number;
  across: number;
  slots: Array<Scenario | null>;
}

export function looseKpi(scenario: Partial<Scenario>) {
  if (scenario.chart_type !== 'kpi' && scenario.chart_type !== 'gauge') return false;
  return !(scenario.status_row || '').trim() || !(scenario.lob || '').trim();
}

export function cardsAcross(width?: number | null) {
  const span = width ?? 6;
  if (span <= 3) return 4;
  if (span <= 4) return 3;
  return 2;
}

export function widthForAcross(across: number) {
  if (across >= 4) return 3;
  if (across === 3) return 4;
  return 6;
}

function chosenAcross(cards: Scenario[]) {
  const counts = new Map<number, number>();
  cards.forEach((card) => {
    const across = cardsAcross(card.width);
    counts.set(across, (counts.get(across) || 0) + 1);
  });
  let best = 3;
  let bestCount = -1;
  counts.forEach((count, across) => {
    if (count > bestCount || (count === bestCount && across > best)) {
      best = across;
      bestCount = count;
    }
  });
  return Math.min(4, Math.max(2, best));
}

function placeRow(row: number, cards: Scenario[]): { placed: KpiBoardRow; overflow: Scenario[] } {
  const across = chosenAcross(cards);
  const slots: Array<Scenario | null> = Array(across).fill(null);
  const overflow: Scenario[] = [];
  const ordered = [...cards].sort(
    (a, b) =>
      (Number(a.kpi_slot) || 99) - (Number(b.kpi_slot) || 99) ||
      (a.name || '').localeCompare(b.name || '')
  );
  ordered.forEach((card) => {
    let index = Math.min(across, Math.max(1, Number(card.kpi_slot) || 1)) - 1;
    if (slots[index]) {
      const next = slots.findIndex((cell, cellIndex) => cellIndex > index && !cell);
      if (next >= 0) index = next;
      else {
        overflow.push(card);
        return;
      }
    }
    slots[index] = card;
  });
  return { placed: { row, across, slots }, overflow };
}

/** Free KPI cards grouped into equal columns. A skipped seat stays empty so the next card keeps its column. */
export function kpiBoard(scenarios: Scenario[]): KpiBoardRow[] {
  const cards = scenarios.filter(looseKpi);
  const explicit = cards.filter((card) => Number(card.kpi_row) > 0);
  const implicit = cards
    .filter((card) => !(Number(card.kpi_row) > 0))
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || (a.name || '').localeCompare(b.name || ''));

  const byRow = new Map<number, Scenario[]>();
  explicit.forEach((card) => {
    const row = Math.min(12, Math.max(1, Math.round(Number(card.kpi_row))));
    const list = byRow.get(row) || [];
    list.push(card);
    byRow.set(row, list);
  });

  const rows: KpiBoardRow[] = [];
  const rowNumbers = [...byRow.keys()].sort((a, b) => a - b);
  rowNumbers.forEach((row) => {
    let overflow = byRow.get(row) || [];
    let cursor = row;
    while (overflow.length) {
      const next = placeRow(cursor, overflow);
      rows.push(next.placed);
      overflow = next.overflow;
      cursor += 1;
      while (byRow.has(cursor)) cursor += 1;
    }
  });

  if (implicit.length) {
    const across = chosenAcross(implicit);
    let cursor = rows.reduce((max, row) => Math.max(max, row.row), 0) + 1;
    for (let index = 0; index < implicit.length; index += across) {
      const chunk = implicit.slice(index, index + across);
      const slots: Array<Scenario | null> = Array(across).fill(null);
      chunk.forEach((card, slot) => {
        slots[slot] = card;
      });
      rows.push({ row: cursor, across, slots });
      cursor += 1;
    }
  }

  return rows.sort((a, b) => a.row - b.row);
}

export function seatOf(scenarios: Scenario[], id: string) {
  for (const row of kpiBoard(scenarios)) {
    const index = row.slots.findIndex((card) => card?.id === id);
    if (index >= 0) return { row: row.row, slot: index + 1, across: row.across };
  }
  return null;
}
