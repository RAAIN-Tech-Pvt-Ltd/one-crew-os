// The text of the files a company keeps: Word, Excel, PowerPoint, PDF and plain text, read whole and in parts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { kindOf, pieces, readDocument, type Part } from '../src/core/documents/text.ts';
import { zip } from './office-file.ts';

const p = (text: string, style = ''): string => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const all = (parts: Part[]): string => parts.map((x) => `${x.title}\n${x.text}`).join('\n');

test('a Word file gives its headings, words, tables and footnotes', async () => {
  const doc = zip({
    'word/styles.xml': '<w:styles><w:style w:type="paragraph" w:styleId="Titre1"><w:name w:val="heading 1"/></w:style></w:styles>',
    'word/document.xml': `<w:document><w:body>${p('Before')}${p('Leave &amp; pay', 'Titre1')}${p('Everyone gets 25 days.')}<w:tbl><w:tr><w:tc>${p('Grade')}</w:tc><w:tc>${p('Days')}</w:tc></w:tr><w:tr><w:tc>${p('Senior')}</w:tc><w:tc>${p('30')}</w:tc></w:tr></w:tbl></w:body></w:document>`,
    'word/footnotes.xml': `<w:footnotes><w:footnote>${p('From 2027.')}</w:footnote></w:footnotes>`,
  });
  const parts = await readDocument('Leave.docx', '', doc);
  assert.deepEqual(parts.map((x) => x.title), ['', 'Leave & pay', 'Footnotes']);
  assert.match(parts[1]!.text, /25 days\.\nGrade \| Days\nSenior \| 30/);
});

test('a workbook gives every sheet, with dates as dates and empty cells kept in their column', async () => {
  const book = zip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Costs" sheetId="1" r:id="rId1"/><sheet name="Plan &amp; dates" sheetId="2" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>Item</t></si><si><r><t>Ren</t></r><r><t>t</t></r></si></sst>',
    'xl/styles.xml': '<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Cost</t></is></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"/><c r="C2"><f>1+1</f><v>1200.5</v></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>46022</v></c><c r="B1" t="b"><v>1</v></c></row></sheetData></worksheet>',
  });
  const parts = await readDocument('Budget.xlsx', '', book);
  assert.deepEqual(parts.map((x) => [x.title, x.text]), [['Sheet Costs', 'Item |  | Cost\nRent |  | 1200.5'], ['Sheet Plan & dates', '2025-12-31 | yes']]);
});

test('a presentation gives its slides in order, with what the speaker says', async () => {
  const a = (t: string): string => `<p:sld><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:sld>`;
  const parts = await readDocument('Pitch.pptx', '', zip({ 'ppt/slides/slide10.xml': a('Ask'), 'ppt/slides/slide2.xml': a('Problem'), 'ppt/slides/_rels/slide2.xml.rels': '<Relationship Target="../notesSlides/notesSlide1.xml"/>', 'ppt/notesSlides/notesSlide1.xml': a('Say it slowly') }));
  assert.deepEqual(parts.map((x) => x.title), ['Slide 2: Problem', 'Slide 10: Ask']);
  assert.match(parts[0]!.text, /Notes: Say it slowly/);
});

const pdf = (text: string): Buffer => {
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', `<</Length ${text.length + 32}>>stream\nBT /F1 12 Tf 20 200 Td (${text}) Tj ET\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let out = '%PDF-1.4\n';
  const at = objects.map((o, i) => { const n = out.length; out += `${i + 1} 0 obj${o}endobj\n`; return n; });
  return Buffer.from(`${out}xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${out.length}\n%%EOF`);
};
test('a PDF gives its pages, and one with only pictures says so', { skip: spawnSync('pdftotext', ['-v']).error ? 'pdftotext is not on this computer' : false }, async () => {
  assert.match(all(await readDocument('Contract.pdf', 'application/pdf', pdf('Notice is 90 days'))), /Page 1\nNotice is 90 days/);
  await assert.rejects(readDocument('Scan.pdf', 'application/pdf', pdf('')), /pictures of pages and no text/);
  await assert.rejects(readDocument('Broken.pdf', 'application/pdf', Buffer.from('no')), /locked or damaged/);
});

test('without the PDF reader the person is told how to get it', async () => {
  await assert.rejects(readDocument('a.pdf', '', Buffer.from('x'), () => Promise.reject(Object.assign(new Error('x'), { code: 'ENOENT' }))), /needs pdftotext/);
});

test('a damaged file, a huge one in a small zip and a picture are refused in plain words', async () => {
  await assert.rejects(readDocument('a.docx', '', Buffer.from('not a zip')), /damaged/);
  await assert.rejects(readDocument('a.docx', '', zip({ 'word/document.xml': Buffer.alloc(90 * 1024 * 1024) })), /too large/);
  await assert.rejects(readDocument('a.png', 'image/png', Buffer.alloc(3)), /cannot be read/);
});

test('a long table is cut into pieces that each begin with its columns', () => {
  const cut = pieces([{ title: 'Sheet A', table: true, text: ['Name | Pay', ...Array.from({ length: 60 }, (_, i) => `Person ${i} | ${i}`)].join('\n') }], 300);
  assert.ok(cut.length > 2 && cut.every((c) => c.text.startsWith('Name | Pay\n') && c.text.length < 360));
  assert.equal(cut.flatMap((c) => c.text.match(/Person \d+/g)!).length, 60);
});

test('the kinds of file that are read, and the ones known by name only', () => {
  for (const n of ['a.docx', 'a.xlsx', 'a.pptx', 'a.pdf', 'a.md', 'a.csv', 'a.json', 'a.yaml', 'a.xml', 'a.html']) assert.ok(kindOf(n, ''), n);
  for (const n of ['a.doc', 'a.xls', 'a.zip', 'a.png', 'a.mp4']) assert.equal(kindOf(n, ''), undefined, n);
});
