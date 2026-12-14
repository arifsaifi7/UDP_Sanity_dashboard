/** Opens a local Outlook compose window. The message is not sent. */

export interface OutlookDraft {
  to: string[];
  cc: string[];
  subject: string;
  html: string;
  attachment?: { fileName: string; content: string };
}

function utf8Base64(value: string) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  const size = 0x8000;
  for (let index = 0; index < bytes.length; index += size) {
    binary += String.fromCharCode(...bytes.subarray(index, index + size));
  }
  return btoa(binary).replace(/.{1,76}/g, '$&\r\n').replace(/\r\n$/, '');
}

function headerValue(value: string) {
  const clean = value.replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  const bytes = new TextEncoder().encode(clean);
  const words: string[] = [];
  for (let index = 0; index < bytes.length; index += 45) {
    let binary = '';
    bytes.subarray(index, index + 45).forEach((byte) => {
      binary += String.fromCharCode(byte);
    });
    words.push(`=?UTF-8?B?${btoa(binary)}?=`);
  }
  return words.join('\r\n ');
}

function addressList(values: string[]) {
  return values.map((item) => item.trim()).filter(Boolean).join(', ');
}

function fileToken(name: string) {
  const clean = name.replace(/[\r\n"]/g, '').trim() || 'records.csv';
  return clean;
}

export function buildOutlookDraft(draft: OutlookDraft) {
  const boundary = `----=_UDP_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
  const lines = [
    `To: ${addressList(draft.to)}`,
    `Cc: ${addressList(draft.cc)}`,
    `Subject: ${headerValue(draft.subject)}`,
    'X-Unsent: 1',
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    utf8Base64(draft.html),
  ];
  if (draft.attachment) {
    const name = fileToken(draft.attachment.fileName);
    lines.push(
      `--${boundary}`,
      `Content-Type: text/csv; charset="utf-8"; name="${name}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${name}"`,
      '',
      utf8Base64(draft.attachment.content)
    );
  }
  lines.push(`--${boundary}--`, '');
  return lines.join('\r\n');
}

export function openOutlookDraft(draft: OutlookDraft) {
  const eml = buildOutlookDraft(draft);
  const blob = new Blob([eml], { type: 'message/rfc822' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'UDP-alert-draft.eml';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
