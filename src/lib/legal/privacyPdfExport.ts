/**
 * Zero-dependency, standards-compliant PDF 1.4 generator for client-side
 * personal data portability exports (GDPR Art. 20 / CCPA / India DPDP Act).
 *
 * Runs entirely in the browser—zero user data is ever sent to a server.
 */

export interface LocalStorageExportEntry {
  key: string;
  storage: 'localStorage' | 'sessionStorage';
  present: boolean;
  valuePreview: string;
  purpose: string;
}

export interface PrivacyPdfExportInput {
  exportedAtIso: string;
  selectedJurisdictionLabel: string;
  browserGpcDetected: boolean;
  localKeys: LocalStorageExportEntry[];
  savedOfferSlugs: string[];
}

interface PdfLine {
  text: string;
  font: 'F1' | 'F2'; // F1 = Helvetica, F2 = Helvetica-Bold
  size: number;
  indent?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  isRule?: boolean;
}

const PAGE_WIDTH = 612; // US Letter 8.5 in * 72 pt
const PAGE_HEIGHT = 792; // US Letter 11 in * 72 pt
const MARGIN_X = 48;
const MARGIN_TOP = 54;
const MARGIN_BOTTOM = 56;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2;

/**
 * Sanitizes text to safe printable ASCII for Helvetica (WinAnsi) and escapes
 * PDF literal string delimiters.
 */
function sanitizePdfText(input: string): string {
  return input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022|\u00B7/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapText(text: string, fontSize: number, indent = 0): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [''];
  // Conservative average character width for Helvetica (~0.53 * fontSize)
  const usableWidth = Math.max(120, CONTENT_WIDTH - indent);
  const maxChars = Math.max(24, Math.floor(usableWidth / (fontSize * 0.54)));

  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      if (word.length <= maxChars) {
        current = word;
      } else {
        // Hard-break very long tokens (e.g. long slugs or keys)
        for (let i = 0; i < word.length; i += maxChars) {
          const chunk = word.slice(i, i + maxChars);
          if (i + maxChars < word.length) {
            lines.push(chunk);
          } else {
            current = chunk;
          }
        }
      }
      continue;
    }

    if (current.length + 1 + word.length <= maxChars) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      if (word.length <= maxChars) {
        current = word;
      } else {
        current = '';
        for (let i = 0; i < word.length; i += maxChars) {
          const chunk = word.slice(i, i + maxChars);
          if (i + maxChars < word.length) {
            lines.push(chunk);
          } else {
            current = chunk;
          }
        }
      }
    }
  }

  if (current) lines.push(current);
  return lines;
}

function buildDocumentLines(input: PrivacyPdfExportInput): PdfLine[] {
  const lines: PdfLine[] = [];

  lines.push({
    text: 'FreeStack - Local Browser Data Export',
    font: 'F2',
    size: 18,
    spaceAfter: 4,
  });
  lines.push({
    text: 'Self-Service Data Portability Report (India DPDP Act 2023, US CCPA/CPRA, EU/UK GDPR Art. 20)',
    font: 'F1',
    size: 10,
    spaceAfter: 10,
  });
  lines.push({ text: '', font: 'F1', size: 10, isRule: true, spaceAfter: 10 });

  lines.push({ text: '1. Export Summary', font: 'F2', size: 13, spaceBefore: 4, spaceAfter: 4 });
  lines.push({
    text: `Platform: FreeStack Public Developer Directory`,
    font: 'F1',
    size: 10,
    indent: 8,
  });
  lines.push({
    text: `Exported At (UTC): ${input.exportedAtIso}`,
    font: 'F1',
    size: 10,
    indent: 8,
  });
  lines.push({
    text: `Selected Jurisdiction View: ${input.selectedJurisdictionLabel}`,
    font: 'F1',
    size: 10,
    indent: 8,
  });
  lines.push({
    text: 'Server-Side Account or Profile Data Stored by FreeStack: None (Zero accounts, zero login)',
    font: 'F1',
    size: 10,
    indent: 8,
    spaceAfter: 8,
  });

  lines.push({
    text: '2. Cookies, Trackers & US Opt-Out / GPC Status',
    font: 'F2',
    size: 13,
    spaceBefore: 6,
    spaceAfter: 4,
  });
  lines.push({
    text: 'HTTP Cookies Set by FreeStack: 0 (Server cookie guardrail strips Set-Cookie headers; no cookie banner required)',
    font: 'F1',
    size: 10,
    indent: 8,
  });
  lines.push({
    text: 'Third-Party Trackers, Analytics, or Ad Networks: 0 (Fonts and brand icons are self-hosted)',
    font: 'F1',
    size: 10,
    indent: 8,
  });
  lines.push({
    text: 'US Do Not Sell or Share (CCPA/CPRA, VCDPA, CPA, CTDPA, TDPSA): Opt-Out Enforced (Locked On - 0% data sold or shared)',
    font: 'F1',
    size: 10,
    indent: 8,
  });
  lines.push({
    text: `Global Privacy Control (Sec-GPC: 1): Opt-Out Enforced by Default (${
      input.browserGpcDetected
        ? 'Browser GPC Signal Detected'
        : 'Browser GPC Header Not Sent - Default Protection Active'
    })`,
    font: 'F1',
    size: 10,
    indent: 8,
    spaceAfter: 8,
  });

  lines.push({
    text: '3. Local & Session Browser Storage Snapshot',
    font: 'F2',
    size: 13,
    spaceBefore: 6,
    spaceAfter: 4,
  });

  for (const entry of input.localKeys) {
    lines.push({
      text: `- ${entry.key} (${entry.storage}) | Status: ${entry.present ? entry.valuePreview : 'Empty / Not Set'}`,
      font: 'F2',
      size: 10,
      indent: 8,
      spaceBefore: 2,
    });
    lines.push({
      text: `Purpose: ${entry.purpose}`,
      font: 'F1',
      size: 9.5,
      indent: 18,
      spaceAfter: 4,
    });
  }

  lines.push({
    text: `4. Saved Tool Bookmarks (${input.savedOfferSlugs.length})`,
    font: 'F2',
    size: 13,
    spaceBefore: 8,
    spaceAfter: 4,
  });

  if (input.savedOfferSlugs.length === 0) {
    lines.push({
      text: 'No bookmarked offers are currently saved in this browser.',
      font: 'F1',
      size: 10,
      indent: 8,
      spaceAfter: 6,
    });
  } else {
    const chunkSize = 3;
    for (let i = 0; i < input.savedOfferSlugs.length; i += chunkSize) {
      const slice = input.savedOfferSlugs.slice(i, i + chunkSize);
      lines.push({
        text: `- ${slice.join(', ')}`,
        font: 'F1',
        size: 9.5,
        indent: 8,
      });
    }
  }

  lines.push({ text: '', font: 'F1', size: 10, isRule: true, spaceBefore: 12, spaceAfter: 6 });
  lines.push({
    text: 'Privacy Note: This PDF was generated 100% locally in your browser. FreeStack did not transmit, log, or store a copy of this report on any server.',
    font: 'F1',
    size: 9,
  });

  return lines;
}

/**
 * Generates a valid binary PDF 1.4 document containing the user's local browser
 * data snapshot and compliance posture.
 */
export function buildPrivacyExportPdfBytes(input: PrivacyPdfExportInput): Uint8Array {
  const logicalLines = buildDocumentLines(input);
  const pageStreams: string[] = [];

  let ops: string[] = [];
  let y = PAGE_HEIGHT - MARGIN_TOP;

  const pushPage = () => {
    pageStreams.push(ops.join('\n'));
    ops = [];
    y = PAGE_HEIGHT - MARGIN_TOP;
  };

  for (const item of logicalLines) {
    if (item.spaceBefore) {
      y -= item.spaceBefore;
    }

    if (item.isRule) {
      if (y < MARGIN_BOTTOM + 16) {
        pushPage();
      }
      ops.push('0.82 0.84 0.88 RG 0.8 w');
      ops.push(`${MARGIN_X} ${y.toFixed(2)} m ${(PAGE_WIDTH - MARGIN_X).toFixed(2)} ${y.toFixed(2)} l S`);
      y -= item.spaceAfter ?? 8;
      continue;
    }

    const indent = item.indent ?? 0;
    const lineHeight = Math.round(item.size * 1.45);
    const wrapped = wrapText(item.text, item.size, indent);

    for (const row of wrapped) {
      if (y - lineHeight < MARGIN_BOTTOM) {
        pushPage();
      }
      const x = MARGIN_X + indent;
      const escaped = sanitizePdfText(row);
      ops.push(`0.08 0.08 0.11 rg BT /${item.font} ${item.size} Tf ${x} ${y.toFixed(2)} Td (${escaped}) Tj ET`);
      y -= lineHeight;
    }

    if (item.spaceAfter) {
      y -= item.spaceAfter;
    }
  }

  if (ops.length > 0 || pageStreams.length === 0) {
    pushPage();
  }

  // Append page footer with page numbers to each page stream
  const totalPages = pageStreams.length;
  const finalizedStreams = pageStreams.map((stream, index) => {
    const footer = sanitizePdfText(
      `FreeStack Privacy Data Portability Export | Page ${index + 1} of ${totalPages}`
    );
    const footerOp = `0.42 0.44 0.48 rg BT /F1 8.5 Tf ${MARGIN_X} 30 Td (${footer}) Tj ET`;
    return `${stream}\n${footerOp}`;
  });

  // Assemble PDF objects:
  // 1: Catalog, 2: Pages, 3: Helvetica, 4: Helvetica-Bold
  // For each page i: contentObj = 5 + i*2, pageObj = 6 + i*2
  const encoder = new TextEncoder();
  const objects: string[] = [];

  const pageObjectIds: number[] = [];
  for (let i = 0; i < totalPages; i += 1) {
    pageObjectIds.push(6 + i * 2);
  }

  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${totalPages} >>\nendobj\n`
  );
  objects.push(
    '3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n'
  );
  objects.push(
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n'
  );

  for (let i = 0; i < totalPages; i += 1) {
    const contentId = 5 + i * 2;
    const pageId = 6 + i * 2;
    const streamStr = finalizedStreams[i];
    const streamByteLen = encoder.encode(streamStr).byteLength;

    objects.push(
      `${contentId} 0 obj\n<< /Length ${streamByteLen} >>\nstream\n${streamStr}\nendstream\nendobj\n`
    );
    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`
    );
  }

  const header = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const parts: Uint8Array[] = [encoder.encode(header)];
  let offset = parts[0].byteLength;

  const offsets: number[] = [0]; // Object 0 is always free
  for (const objStr of objects) {
    offsets.push(offset);
    const bytes = encoder.encode(objStr);
    parts.push(bytes);
    offset += bytes.byteLength;
  }

  const xrefOffset = offset;
  const xrefLines = [`xref\n0 ${offsets.length}\n0000000000 65535 f \n`];
  for (let i = 1; i < offsets.length; i += 1) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  parts.push(encoder.encode(xrefLines.join('') + trailer));

  const totalBytes = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const output = new Uint8Array(totalBytes);
  let cursor = 0;
  for (const p of parts) {
    output.set(p, cursor);
    cursor += p.byteLength;
  }
  return output;
}

/**
 * Triggers a browser download of the generated PDF portability report.
 */
export function downloadPrivacyExportPdf(input: PrivacyPdfExportInput): void {
  const bytes = buildPrivacyExportPdfBytes(input);
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `freestack-privacy-export-${input.exportedAtIso.slice(0, 10)}.pdf`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
