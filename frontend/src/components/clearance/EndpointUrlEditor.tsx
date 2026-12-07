import { useEffect, useRef, useState } from 'react';
import { Copy, Link2, Plus, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';

/**
 * Postman-style Query Params editor.
 *
 * The parent stores the whole endpoint URL (base + query string) as a single
 * string (form.endpoint_url). This component splits it into a base URL and a
 * list of {enabled, key, value} rows so users can edit them individually —
 * exactly like Postman's Params tab — and re-joins them on every edit.
 *
 * Placeholders like ${COLUMN_NAME} inside values are preserved intact
 * (never URL-encoded) so the clearance engine can substitute them at
 * runtime.
 */

export type QueryParam = {
  key: string;
  value: string;
  enabled: boolean;
};

type Props = {
  value: string;
  onChange: (fullUrl: string) => void;
};

// ─── URL split / join ───────────────────────────────────────────────────

function splitUrl(url: string): { base: string; params: QueryParam[] } {
  if (!url) return { base: '', params: [] };
  const q = url.indexOf('?');
  if (q < 0) return { base: url, params: [] };
  const base = url.slice(0, q);
  const qs = url.slice(q + 1);
  // Strip a trailing fragment (#…) if any — extremely rare here but safe
  const hashIdx = qs.indexOf('#');
  const clean = hashIdx >= 0 ? qs.slice(0, hashIdx) : qs;
  const params = clean
    .split('&')
    .filter(Boolean)
    .map((pair) => {
      const eq = pair.indexOf('=');
      if (eq < 0) return { key: safeDecode(pair), value: '', enabled: true };
      return {
        key: safeDecode(pair.slice(0, eq)),
        value: safeDecode(pair.slice(eq + 1)),
        enabled: true,
      };
    });
  return { base, params };
}

function joinUrl(base: string, params: QueryParam[]): string {
  const qs = params
    .filter((p) => p.enabled && p.key.trim())
    .map(
      (p) => `${safeEncode(p.key.trim())}=${safeEncode(p.value)}`
    )
    .join('&');
  return qs ? `${base}?${qs}` : base;
}

// Preserve placeholder patterns across encode/decode so the runtime can
// still substitute them (backend accepts ${VAR}, {{VAR}}, {VAR}, and their
// URL-encoded forms, but keeping the raw form makes the URL readable and
// avoids double-encoding surprises).
function safeEncode(v: string): string {
  const placeholders: string[] = [];
  const marker = (i: number) => `\u0000${i}\u0000`;
  const push = (m: string) => {
    placeholders.push(m);
    return marker(placeholders.length - 1);
  };
  // Order matters — more specific first so ${VAR} doesn't get eaten by {VAR}
  let withMarkers = v
    .replace(/\$\{[^}]+\}/g, push) // ${VAR}
    .replace(/\{\{[^}]+\}\}/g, push) // {{VAR}}
    .replace(/\{[A-Z_][A-Z0-9_]*\}/g, push); // {VAR} (UPPER_SNAKE only)
  let out = encodeURIComponent(withMarkers);
  placeholders.forEach((p, i) => {
    out = out.replace(encodeURIComponent(marker(i)), p);
  });
  return out;
}

function safeDecode(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

// ─── component ──────────────────────────────────────────────────────────

export default function EndpointUrlEditor({ value, onChange }: Props) {
  // Local state so in-progress empty rows aren't dropped on every keystroke
  const initial = splitUrl(value || '');
  const [base, setBase] = useState(initial.base);
  const [params, setParams] = useState<QueryParam[]>(initial.params);
  const lastPushed = useRef(value || '');

  // Sync down: parent changed URL (e.g. cURL import) and it doesn't match
  // what we last emitted → re-split.
  useEffect(() => {
    if (value !== lastPushed.current) {
      const s = splitUrl(value || '');
      setBase(s.base);
      setParams(s.params);
      lastPushed.current = value || '';
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const push = (newBase: string, newParams: QueryParam[]) => {
    const full = joinUrl(newBase, newParams);
    lastPushed.current = full;
    onChange(full);
  };

  const updateBase = (b: string) => {
    setBase(b);
    push(b, params);
  };
  const updateParams = (p: QueryParam[]) => {
    setParams(p);
    push(base, p);
  };

  const addParam = () =>
    updateParams([...params, { key: '', value: '', enabled: true }]);
  const removeParam = (i: number) => {
    const next = params.slice();
    next.splice(i, 1);
    updateParams(next);
  };
  const patchParam = (i: number, patch: Partial<QueryParam>) => {
    const next = params.slice();
    next[i] = { ...next[i], ...patch };
    updateParams(next);
  };

  const copyFullUrl = async () => {
    const full = joinUrl(base, params);
    try {
      await navigator.clipboard.writeText(full);
      toast.success('URL copied');
    } catch {
      toast.error('Clipboard blocked');
    }
  };

  const enabledCount = params.filter((p) => p.enabled && p.key.trim()).length;

  return (
    <div className="space-y-2">
      {/* Base URL */}
      <div>
        <label className="label">Base URL *</label>
        <div className="relative">
          <input
            className="input pr-9"
            value={base}
            onChange={(e) => updateBase(e.target.value)}
            placeholder="http://host/path (no query string)"
          />
          <Link2
            size={14}
            className="absolute right-2.5 top-2.5 text-slate-400 pointer-events-none"
          />
        </div>
        <div className="text-[10px] text-slate-500 mt-0.5">
          Everything before the <code>?</code>. Add query params in the table
          below.
        </div>
      </div>

      {/* Params table */}
      <div className="rounded-md border border-slate-200 bg-white">
        <div className="flex items-center justify-between px-2 py-1.5 border-b border-slate-100 bg-slate-50">
          <div className="text-[11px] font-semibold text-slate-700">
            Query params{' '}
            <span className="text-slate-400 font-normal">
              ({enabledCount} active / {params.length} total)
            </span>
          </div>
          <button
            type="button"
            className="btn-secondary !py-0.5 !px-2 !text-[11px]"
            onClick={addParam}
          >
            <Plus size={11} /> Add param
          </button>
        </div>
        {params.length === 0 ? (
          <div className="text-[11px] text-slate-400 px-3 py-3 text-center">
            No query params. Click <b>+ Add param</b>, or paste a full URL in
            Base URL and they'll be pulled out automatically.
          </div>
        ) : (
          <table className="w-full text-xs">
            <thead className="text-[10px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="w-8"></th>
                <th className="text-left px-2 py-1 font-semibold">Key</th>
                <th className="text-left px-2 py-1 font-semibold">Value</th>
                <th className="w-8"></th>
              </tr>
            </thead>
            <tbody>
              {params.map((p, i) => {
                const isPlaceholder =
                  /\$\{[^}]+\}|\{\{[^}]+\}\}|\{[A-Z_][A-Z0-9_]*\}/.test(p.value);
                return (
                  <tr
                    key={i}
                    className={`border-t border-slate-100 ${
                      p.enabled ? '' : 'opacity-50'
                    }`}
                  >
                    <td className="px-2 py-1 text-center">
                      <input
                        type="checkbox"
                        checked={p.enabled}
                        onChange={(e) =>
                          patchParam(i, { enabled: e.target.checked })
                        }
                        title={p.enabled ? 'Disable this param' : 'Enable this param'}
                      />
                    </td>
                    <td className="px-2 py-1">
                      <input
                        className="input !py-1 !text-xs !px-1.5 w-full"
                        placeholder="key"
                        value={p.key}
                        onChange={(e) => patchParam(i, { key: e.target.value })}
                      />
                    </td>
                    <td className="px-2 py-1">
                      <input
                        className={`input !py-1 !text-xs !px-1.5 w-full ${
                          isPlaceholder
                            ? '!text-brand-primary font-mono'
                            : ''
                        }`}
                        placeholder="value  (e.g. ${COLUMN_NAME})"
                        value={p.value}
                        onChange={(e) =>
                          patchParam(i, { value: e.target.value })
                        }
                      />
                    </td>
                    <td className="px-2 py-1 text-right">
                      <button
                        type="button"
                        className="btn-ghost !px-1.5 !py-0.5"
                        onClick={() => removeParam(i)}
                        title="Remove"
                      >
                        <Trash2 size={11} className="text-red-500" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Live preview of the composed URL */}
      <div className="rounded-md border border-slate-200 bg-slate-50 p-2">
        <div className="flex items-center justify-between mb-1">
          <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
            Final URL (composed)
          </div>
          <button
            type="button"
            onClick={copyFullUrl}
            className="text-[10px] text-brand-primary hover:underline flex items-center gap-1"
          >
            <Copy size={10} /> copy
          </button>
        </div>
        <code className="text-[11px] bg-white border border-slate-200 rounded px-1.5 py-1 block break-all font-mono text-slate-800">
          {joinUrl(base, params) || (
            <span className="text-slate-400">(empty)</span>
          )}
        </code>
      </div>
    </div>
  );
}
