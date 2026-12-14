/**
 * Alert States record-popup email.
 * Edit this file to change recipients, wording, the CSV attachment, or a single category.
 * A category rule replaces only the fields it sets. The name must match the Alert States
 * category, ignoring case. The button opens an Outlook draft. It does not send the message.
 *
 * Placeholders: {category} {check} {alertType} {severity} {count} {errorDetails}
 * {timestamp} {scope} {filter}
 */

export interface AlertEmailRule {
  to?: string[];
  cc?: string[];
  subject?: string;
  bodyHtml?: string;
  attachCsv?: boolean;
  csvFileName?: string;
}

export interface CategoryEmailRule extends AlertEmailRule {
  category: string;
}

const BODY = [
  '<div style="font-family:Segoe UI,Tahoma,sans-serif;font-size:14px;color:#222;line-height:1.45">',
  '<p>Hi Team,</p>',
  '<p>Please review the UDP alert below. The matching records are attached as a CSV.</p>',
  '<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:12px 0">',
  '<tr><td style="padding:6px 12px;border:1px solid #d0d7e2;background:#f4f7fb;font-weight:600">Category</td><td style="padding:6px 12px;border:1px solid #d0d7e2">{category}</td></tr>',
  '<tr><td style="padding:6px 12px;border:1px solid #d0d7e2;background:#f4f7fb;font-weight:600">Check</td><td style="padding:6px 12px;border:1px solid #d0d7e2">{check}</td></tr>',
  '<tr><td style="padding:6px 12px;border:1px solid #d0d7e2;background:#f4f7fb;font-weight:600">Alert type</td><td style="padding:6px 12px;border:1px solid #d0d7e2">{alertType}</td></tr>',
  '<tr><td style="padding:6px 12px;border:1px solid #d0d7e2;background:#f4f7fb;font-weight:600">Severity</td><td style="padding:6px 12px;border:1px solid #d0d7e2">{severity}</td></tr>',
  '<tr><td style="padding:6px 12px;border:1px solid #d0d7e2;background:#f4f7fb;font-weight:600">Matching records</td><td style="padding:6px 12px;border:1px solid #d0d7e2">{count}</td></tr>',
  '<tr><td style="padding:6px 12px;border:1px solid #d0d7e2;background:#f4f7fb;font-weight:600">Filter</td><td style="padding:6px 12px;border:1px solid #d0d7e2">{filter}</td></tr>',
  '<tr><td style="padding:6px 12px;border:1px solid #d0d7e2;background:#f4f7fb;font-weight:600;vertical-align:top">Error details</td><td style="padding:6px 12px;border:1px solid #d0d7e2">{errorDetails}</td></tr>',
  '<tr><td style="padding:6px 12px;border:1px solid #d0d7e2;background:#f4f7fb;font-weight:600">Generated</td><td style="padding:6px 12px;border:1px solid #d0d7e2">{timestamp}</td></tr>',
  '</table>',
  '<p style="color:#555">{scope}</p>',
  '<p>Regards,<br>UDP Operations</p>',
  '</div>',
].join('');

export const alertRecordEmail = {
  to: ['SmartOpsiMEAAirtelUDP@amdocs.com'],
  cc: ['Bijender.Singh@amdocs.com', 'Jhalak.Goswami@amdocs.com'],
  attachCsv: true,
  csvFileName: '{check}-records.csv',
  subject: 'UDP {severity} | {category} | {check} | {alertType} | {count} records',
  bodyHtml: BODY,
  categories: [
    // Example:
    // { category: 'BLACK RETRIABLE ERROR LOG', subject: 'UDP {severity} | {check} | {count} records' },
  ] as CategoryEmailRule[],
};

export interface AlertEmailFields {
  category: string;
  check: string;
  alertType: string;
  severity: string;
  count: string;
  errorDetails: string;
  timestamp: string;
  scope: string;
  filter: string;
}

export interface ResolvedAlertEmail {
  to: string[];
  cc: string[];
  subject: string;
  bodyHtml: string;
  attachCsv: boolean;
  csvFileName: string;
}

function fill(template: string, fields: AlertEmailFields, escapeHtml: boolean) {
  return String(template || '').replace(/\{([A-Za-z0-9_]+)\}/g, (match, key) => {
    const found = (Object.keys(fields) as Array<keyof AlertEmailFields>).find((name) => name.toLowerCase() === String(key).toLowerCase());
    if (!found) return match;
    const value = fields[found] ?? '';
    if (!escapeHtml) return value;
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  });
}

export function resolveAlertEmail(category: string, fields: AlertEmailFields): ResolvedAlertEmail {
  const rule = alertRecordEmail.categories.find((item) => item.category.trim().toLowerCase() === category.trim().toLowerCase());
  const to = rule?.to?.length ? rule.to : alertRecordEmail.to;
  const cc = rule?.cc?.length ? rule.cc : alertRecordEmail.cc;
  const subjectTemplate = rule?.subject || alertRecordEmail.subject;
  const bodyTemplate = rule?.bodyHtml || alertRecordEmail.bodyHtml;
  const attachCsv = rule?.attachCsv ?? alertRecordEmail.attachCsv;
  const fileTemplate = rule?.csvFileName || alertRecordEmail.csvFileName;
  return {
    to,
    cc,
    subject: fill(subjectTemplate, fields, false).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180),
    bodyHtml: fill(bodyTemplate, fields, true),
    attachCsv,
    csvFileName: fill(fileTemplate, fields, false).replace(/[^\w. -]+/g, '-').replace(/^-|-$/g, '') || 'records.csv',
  };
}
