// Markdown -> Word (.docx) and PDF, with an optional letterhead image and footer line.
const fs = require('fs');
const path = require('path');
const { marked } = require('marked');
const {
  Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType,
  ImageRun, Header, Footer, AlignmentType, BorderStyle, PageNumber, ExternalHyperlink,
} = require('docx');

// Single line breaks are kept (letters and notices rely on them).
marked.setOptions({ gfm: true, breaks: true });

const FONT = 'Calibri';
const HINDI = 'Nirmala UI'; // ships with Windows; Word on Mac falls back to Kohinoor/Devanagari MT

// ---- inline tokens -> TextRuns ----
function runs(tokens, style = {}) {
  const out = [];
  for (const t of tokens || []) {
    switch (t.type) {
      case 'strong': out.push(...runs(t.tokens, { ...style, bold: true })); break;
      case 'em': out.push(...runs(t.tokens, { ...style, italics: true })); break;
      case 'del': out.push(...runs(t.tokens, { ...style, strike: true })); break;
      case 'codespan': out.push(new TextRun({ text: unescape(t.text), font: 'Consolas', ...style })); break;
      case 'br': out.push(new TextRun({ text: '', break: 1 })); break;
      case 'link': out.push(new ExternalHyperlink({ link: t.href, children: [new TextRun({ text: unescape(t.text), style: 'Hyperlink', ...style })] })); break;
      case 'text':
        if (t.tokens) out.push(...runs(t.tokens, style));
        else out.push(...textRuns(unescape(t.text), style));
        break;
      default: if (t.text) out.push(...textRuns(unescape(t.text), style));
    }
  }
  return out;
}
function textRuns(text, style) {
  // keep explicit line breaks inside a paragraph
  return text.split('\n').map((line, i) => new TextRun({ text: line, break: i ? 1 : 0, font: { ascii: FONT, hAnsi: FONT, cs: HINDI }, ...style }));
}
function unescape(s) { return String(s).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"); }

// ---- block tokens -> paragraphs/tables ----
function blocks(tokens, listLevel = 0) {
  const out = [];
  for (const t of tokens) {
    switch (t.type) {
      case 'heading':
        out.push(new Paragraph({ heading: [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4][Math.min(t.depth, 4) - 1], children: runs(t.tokens), spacing: { before: 200, after: 100 } }));
        break;
      case 'paragraph': out.push(new Paragraph({ children: runs(t.tokens), spacing: { after: 120 } })); break;
      case 'list':
        t.items.forEach((item, i) => {
          const [first, ...rest] = item.tokens;
          const inline = first && (first.type === 'text' || first.type === 'paragraph') ? runs(first.tokens || [{ type: 'text', text: first.text }]) : [];
          out.push(new Paragraph(t.ordered
            ? { children: [new TextRun({ text: `${(t.start || 1) + i}. ` }), ...inline], indent: { left: 360 * (listLevel + 1), hanging: 260 }, spacing: { after: 60 } }
            : { children: inline, bullet: { level: Math.min(listLevel, 8) }, spacing: { after: 60 } }));
          out.push(...blocks(rest.filter((x) => x.type !== 'space'), listLevel + 1));
        });
        break;
      case 'table': {
        const border = { style: BorderStyle.SINGLE, size: 4, color: '999999' };
        const cell = (c, header) => new TableCell({
          children: [new Paragraph({ children: runs(c.tokens, header ? { bold: true } : {}) })],
          shading: header ? { fill: 'EDEFF3' } : undefined,
          borders: { top: border, bottom: border, left: border, right: border },
          margins: { top: 60, bottom: 60, left: 100, right: 100 },
        });
        out.push(new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [new TableRow({ tableHeader: true, children: t.header.map((c) => cell(c, true)) }), ...t.rows.map((r) => new TableRow({ children: r.map((c) => cell(c, false)) }))],
        }));
        out.push(new Paragraph({ text: '' }));
        break;
      }
      case 'blockquote': out.push(...blocks(t.tokens).map((p) => p)); break;
      case 'code': out.push(new Paragraph({ children: textRuns(t.text, { font: 'Consolas', size: 19 }), spacing: { after: 120 } })); break;
      case 'hr': out.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: '999999' } }, spacing: { after: 120 } })); break;
      case 'html': if (t.text.trim()) out.push(new Paragraph({ children: textRuns(t.text.replace(/<[^>]+>/g, '').trim(), {}) })); break;
      case 'space': break;
      default: if (t.text) out.push(new Paragraph({ children: textRuns(unescape(t.text), {}) }));
    }
  }
  return out;
}

// letterhead: { imagePath, imageSize: {width, height}, footer }
async function markdownToDocx(md, letterhead) {
  const headers = {};
  const footers = {};
  if (letterhead?.imagePath && fs.existsSync(letterhead.imagePath)) {
    const data = fs.readFileSync(letterhead.imagePath);
    const type = /\.jpe?g$/i.test(letterhead.imagePath) ? 'jpg' : 'png';
    const maxW = 624; // ~6.5 in at 96 dpi = A4 width minus margins
    const { width = maxW, height = 100 } = letterhead.imageSize || {};
    const w = Math.min(maxW, width); const h = Math.round(height * (w / width));
    headers.default = new Header({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ type, data, transformation: { width: w, height: h } })] })] });
  }
  footers.default = new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [
    ...(letterhead?.footer ? [new TextRun({ text: letterhead.footer + '   ', size: 16, color: '666666' })] : []),
    new TextRun({ children: ['Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES], size: 16, color: '666666' }),
  ] })] });
  const doc = new Document({
    styles: { default: { document: { run: { font: FONT, size: 22 } } } },
    sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } }, headers, footers, children: blocks(marked.lexer(md)) }],
  });
  return Packer.toBuffer(doc);
}

function markdownToHtml(md, letterhead) {
  let head = '';
  if (letterhead?.imagePath && fs.existsSync(letterhead.imagePath)) {
    const mime = /\.jpe?g$/i.test(letterhead.imagePath) ? 'image/jpeg' : 'image/png';
    head = `<img class="lh" src="data:${mime};base64,${fs.readFileSync(letterhead.imagePath).toString('base64')}">`;
  }
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 18mm 18mm 20mm; }
    body { font: 11pt/1.5 Calibri, "Segoe UI", "Noto Sans", "Noto Sans Devanagari", "Kohinoor Devanagari", Arial, sans-serif; color: #111; }
    .lh { display:block; width:100%; max-height:40mm; object-fit:contain; margin:0 0 6mm; }
    h1 { font-size: 18pt; } h2 { font-size: 15pt; } h3 { font-size: 13pt; } h1,h2,h3 { margin: 10pt 0 6pt; }
    table { border-collapse: collapse; width: 100%; margin: 8pt 0; } th, td { border: 1px solid #999; padding: 4pt 6pt; text-align: left; vertical-align: top; }
    th { background: #edeff3; } code, pre { font-family: Consolas, Menlo, monospace; font-size: 9.5pt; } pre { white-space: pre-wrap; }
    hr { border: 0; border-top: 1px solid #999; }
  </style></head><body>${head}${marked.parse(md)}</body></html>`;
}

// printPdf(html) is provided by main (hidden window + printToPDF) so this module stays Electron-free.
async function exportMarkdown(mdPath, kind, { letterhead, printPdf }) {
  const md = fs.readFileSync(mdPath, 'utf8');
  const base = mdPath.replace(/\.(md|markdown|txt)$/i, '');
  if (kind === 'docx') {
    const out = base + '.docx';
    fs.writeFileSync(out, await markdownToDocx(md, letterhead));
    return out;
  }
  const out = base + '.pdf';
  const footer = letterhead?.footer ? letterhead.footer.replace(/[<>&]/g, '') + ' &nbsp; ' : '';
  fs.writeFileSync(out, await printPdf(markdownToHtml(md, letterhead), footer));
  return out;
}

module.exports = { exportMarkdown, markdownToDocx, markdownToHtml };
