import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ClipboardPaste,
  Terminal,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';

/**
 * Inline "Import from cURL" panel used inside the Job Editor.
 *
 * Paste any curl command (Postman/Insomnia/terminal) → the panel parses the
 * command → shows Method / URL / Headers / Body / detected variables →
 * Apply overwrites those four fields in the parent form.
 *
 * Postman-style {{VAR}} placeholders are auto-converted to our ${VAR} form
 * so column names from the SELECT query flow straight through.
 */

export type CurlImport = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
};

type Props = {
  open: boolean;
  onClose: () => void;
  onApply: (imp: CurlImport) => void;
};

export default function CurlImporter({ open, onClose, onApply }: Props) {
  const [text, setText] = useState('');
  const parsed = useMemo(
    () => (text.trim() ? parseCurl(text) : null),
    [text]
  );

  if (!open) return null;

  const pasteFromClipboard = async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (t) setText(t);
    } catch {
      toast.error('Clipboard read blocked — paste with Ctrl+V');
    }
  };

  return (
    <div className="rounded-lg border-2 border-brand-primary/30 bg-white p-3 mt-2 shadow-sm">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
          <Terminal size={14} className="text-brand-primary" />
          Import from cURL
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={pasteFromClipboard}
            className="text-[11px] text-brand-primary hover:underline flex items-center gap-1"
          >
            <ClipboardPaste size={11} /> Paste from clipboard
          </button>
          <button
            type="button"
            onClick={onClose}
            className="btn-ghost !px-1.5 !py-1"
            title="Close"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      <div className="text-[11px] text-slate-500 mb-1.5">
        Paste anything from Postman / Insomnia / your terminal. Supports{' '}
        <code className="bg-slate-100 px-1 rounded">-X</code>{' '}
        <code className="bg-slate-100 px-1 rounded">-H</code>{' '}
        <code className="bg-slate-100 px-1 rounded">-d</code>{' '}
        <code className="bg-slate-100 px-1 rounded">--data-raw</code>{' '}
        <code className="bg-slate-100 px-1 rounded">--location</code>, line
        continuations, and Postman{' '}
        <code className="bg-slate-100 px-1 rounded">{'{{'}var{'}}'}</code>{' '}
        (auto-converted to <code className="bg-slate-100 px-1 rounded">${'{'}var{'}'}</code>).
      </div>

      <textarea
        className="input font-mono text-xs h-40"
        placeholder={"curl --location --request GET 'http://…/api/v1/…?businessKey={{BILLABLE_ACCOUNT_ID}}' \\\n  --header 'Cookie: session=abc'"}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />

      {parsed && (
        <div className="mt-2 rounded-md border border-slate-200 bg-slate-50 p-2 space-y-2">
          {parsed.error ? (
            <div className="flex items-start gap-1.5 text-[12px] text-red-700">
              <AlertCircle size={13} className="mt-0.5" />
              <span>Could not parse: {parsed.error}</span>
            </div>
          ) : (
            <>
              <div className="flex items-start gap-1.5 text-[12px] text-emerald-700">
                <CheckCircle2 size={13} className="mt-0.5" />
                <span>Parsed successfully. Review below and click Apply.</span>
              </div>

              <div className="grid grid-cols-12 gap-2 text-[11px]">
                <FieldPreview label="Method" cols="col-span-2">
                  <code className="bg-white border border-slate-200 rounded px-1.5 py-0.5">
                    {parsed.method}
                  </code>
                </FieldPreview>
                <FieldPreview label="URL" cols="col-span-10">
                  <code className="bg-white border border-slate-200 rounded px-1.5 py-0.5 text-slate-800 block break-all">
                    {parsed.url || <span className="text-red-500">missing</span>}
                  </code>
                </FieldPreview>

                <FieldPreview
                  label={`Headers (${Object.keys(parsed.headers).length})`}
                  cols="col-span-12"
                >
                  {Object.keys(parsed.headers).length === 0 ? (
                    <span className="text-slate-400">(none)</span>
                  ) : (
                    <div className="space-y-1 max-h-32 overflow-auto pretty-scroll">
                      {Object.entries(parsed.headers).map(([k, v]) => (
                        <div
                          key={k}
                          className="flex items-start gap-1 text-[10px] bg-white border border-slate-200 rounded p-1"
                        >
                          <span className="text-slate-500 font-semibold w-32 shrink-0">
                            {k}
                          </span>
                          <span className="text-slate-700 break-all">{v}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </FieldPreview>

                {parsed.body && (
                  <FieldPreview
                    label={`Body (${parsed.body.length} chars)`}
                    cols="col-span-12"
                  >
                    <pre className="bg-white border border-slate-200 rounded p-1.5 text-[10px] max-h-32 overflow-auto pretty-scroll whitespace-pre-wrap break-all">
                      {parsed.body}
                    </pre>
                  </FieldPreview>
                )}

                <FieldPreview
                  label={`Detected variables (${parsed.variables.length})`}
                  cols="col-span-12"
                >
                  {parsed.variables.length === 0 ? (
                    <span className="text-slate-400 text-[11px]">
                      No placeholders detected. Add{' '}
                      <code className="bg-white border border-slate-200 rounded px-1">
                        ${'{'}COLUMN_NAME{'}'}
                      </code>{' '}
                      anywhere to bind row values.
                    </span>
                  ) : (
                    <div className="flex flex-wrap gap-1">
                      {parsed.variables.map((v) => (
                        <span
                          key={v}
                          className="inline-flex items-center gap-1 text-[10px] bg-brand-primary/10 border border-brand-primary/30 text-brand-primary rounded-full px-2 py-0.5 font-mono"
                          title={`Will bind to the ${v} column of your SELECT query result`}
                        >
                          ${'{'}{v}{'}'}
                        </span>
                      ))}
                    </div>
                  )}
                </FieldPreview>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={onClose}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    if (!parsed.url) {
                      toast.error('No URL found in the cURL command');
                      return;
                    }
                    onApply({
                      method: parsed.method,
                      url: parsed.url,
                      headers: parsed.headers,
                      body: parsed.body,
                    });
                    toast.success('Fields updated from cURL');
                    setText('');
                    onClose();
                  }}
                >
                  <ArrowRight size={13} /> Apply to fields
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function FieldPreview({
  label,
  cols,
  children,
}: {
  label: string;
  cols: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cols}>
      <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold mb-0.5">
        {label}
      </div>
      {children}
    </div>
  );
}

// ─── parser ─────────────────────────────────────────────────────────────

type ParseResult = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  variables: string[];
  error?: string;
};

/**
 * Tokenize a shell-style command respecting single quotes, double quotes,
 * and backslash line-continuations. Not a full shell parser — just enough
 * for real-world curl commands.
 */
function tokenize(input: string): string[] {
  const tokens: string[] = [];
  let buf = '';
  let inSingle = false;
  let inDouble = false;
  let hasContent = false; // was any char (even empty '') added to this token?
  const flush = () => {
    if (hasContent) tokens.push(buf);
    buf = '';
    hasContent = false;
  };

  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (inSingle) {
      if (c === "'") {
        inSingle = false;
      } else {
        buf += c;
        hasContent = true;
      }
      continue;
    }
    if (inDouble) {
      if (c === '\\' && i + 1 < input.length) {
        // Handle common escape sequences inside double quotes
        const n = input[i + 1];
        if (n === '"' || n === '\\' || n === '`' || n === '$') {
          buf += n;
          i++;
        } else if (n === 'n') {
          buf += '\n';
          i++;
        } else if (n === 't') {
          buf += '\t';
          i++;
        } else {
          buf += c;
        }
        hasContent = true;
      } else if (c === '"') {
        inDouble = false;
      } else {
        buf += c;
        hasContent = true;
      }
      continue;
    }
    // Not in any quote
    if (c === "'") {
      inSingle = true;
      hasContent = true;
      continue;
    }
    if (c === '"') {
      inDouble = true;
      hasContent = true;
      continue;
    }
    // Line continuation
    if (c === '\\' && (input[i + 1] === '\n' || input[i + 1] === '\r')) {
      i++;
      if (input[i + 1] === '\n' && input[i] === '\r') i++;
      continue;
    }
    // Escape next char (unquoted)
    if (c === '\\' && i + 1 < input.length) {
      buf += input[i + 1];
      hasContent = true;
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      flush();
      continue;
    }
    // Powershell-style backtick line continuation
    if (c === '`' && (input[i + 1] === '\n' || input[i + 1] === '\r')) {
      i++;
      continue;
    }
    buf += c;
    hasContent = true;
  }
  flush();
  return tokens;
}

const IGNORED_BOOL_FLAGS = new Set([
  '--location',
  '-L',
  '--insecure',
  '-k',
  '--silent',
  '-s',
  '--show-error',
  '-S',
  '--verbose',
  '-v',
  '--fail',
  '-f',
  '--compressed',
  '--include',
  '-i',
  '--head',
  '-I',
  '--globoff',
  '-g',
  '--tlsv1.2',
  '--tlsv1.3',
]);

const VALUE_FLAGS_TO_SKIP = new Set([
  '--user',
  '-u',
  '--cookie',
  '-b',
  '--cookie-jar',
  '-c',
  '--user-agent',
  '-A',
  '--referer',
  '-e',
  '--output',
  '-o',
  '--max-time',
  '-m',
  '--connect-timeout',
  '--cacert',
  '--cert',
  '--key',
  '--proxy',
  '-x',
  '--form',
  '-F',
]);

function parseCurl(cmd: string): ParseResult {
  try {
    // Strip leading "curl " (case-insensitive) — including any PowerShell prefix
    let src = cmd.trim();
    // Some copy-paste has newlines with `^` (CMD) or backtick (PowerShell) continuations
    src = src
      .replace(/[\r]/g, '')
      .replace(/\^\s*\n/g, ' ')
      .replace(/`\s*\n/g, ' ');
    const tokens = tokenize(src);
    if (tokens.length === 0) return blank('empty input');
    if (tokens[0].toLowerCase() === 'curl') tokens.shift();

    const result: ParseResult = {
      method: 'GET',
      url: '',
      headers: {},
      body: '',
      variables: [],
    };
    let hasBody = false;
    let methodExplicit = false;

    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t === '-X' || t === '--request') {
        result.method = (tokens[++i] || 'GET').toUpperCase();
        methodExplicit = true;
        continue;
      }
      if (t === '-H' || t === '--header') {
        const raw = tokens[++i] || '';
        const colon = raw.indexOf(':');
        if (colon > 0) {
          const k = raw.slice(0, colon).trim();
          const v = raw.slice(colon + 1).trim();
          if (k) result.headers[k] = v;
        }
        continue;
      }
      if (
        t === '-d' ||
        t === '--data' ||
        t === '--data-raw' ||
        t === '--data-binary' ||
        t === '--data-urlencode' ||
        t === '--data-ascii'
      ) {
        const val = tokens[++i] || '';
        result.body = result.body ? result.body + '&' + val : val;
        hasBody = true;
        continue;
      }
      if (t === '--url') {
        result.url = tokens[++i] || '';
        continue;
      }
      if (IGNORED_BOOL_FLAGS.has(t)) continue;
      if (VALUE_FLAGS_TO_SKIP.has(t)) {
        i++; // consume the value
        continue;
      }
      if (t.startsWith('-')) {
        // Unknown flag — skip conservatively. If the next token doesn't
        // look like another flag or a URL, assume it's a value.
        const next = tokens[i + 1];
        if (
          next &&
          !next.startsWith('-') &&
          !/^https?:\/\//i.test(next)
        ) {
          i++;
        }
        continue;
      }
      // Positional — most likely the URL
      if (!result.url) {
        result.url = t;
      }
    }

    // If body present but no explicit method, curl defaults to POST
    if (hasBody && !methodExplicit) result.method = 'POST';

    // Postman {{var}} → ${var}
    const convert = (s: string) =>
      s ? s.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, '${$1}') : s;
    result.url = convert(result.url);
    result.body = convert(result.body);
    for (const k of Object.keys(result.headers)) {
      result.headers[k] = convert(result.headers[k]);
    }

    // Try to prettify JSON body if it looks like JSON
    if (result.body) {
      const trimmed = result.body.trim();
      if (
        (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']'))
      ) {
        try {
          result.body = JSON.stringify(JSON.parse(trimmed), null, 2);
        } catch {
          // Leave as-is if not valid JSON
        }
      }
    }

    // Collect variables
    const vars = new Set<string>();
    const scan = (s: string) => {
      if (!s) return;
      const re = /\$\{\s*([A-Za-z0-9_]+)\s*\}/g;
      let m;
      while ((m = re.exec(s))) vars.add(m[1]);
    };
    scan(result.url);
    scan(result.body);
    for (const v of Object.values(result.headers)) scan(v);
    result.variables = Array.from(vars).sort();

    return result;
  } catch (e: any) {
    return blank(e?.message || 'unknown error');
  }
}

function blank(err: string): ParseResult {
  return {
    method: 'GET',
    url: '',
    headers: {},
    body: '',
    variables: [],
    error: err,
  };
}
