// 0.24.2: speaker notes of a .pptx read slide by slide (presentation order, notes body only) and the office conversion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { notesText, pptxNotes, findSoffice, officePdf, isOffice } from '../officeview.mjs';

const NOTE = (body: string) => `<p:notes><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody>${body}</p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>7</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`;

test('notes text: the body placeholder only, paragraphs and line breaks, entities', () => {
  assert.equal(notesText(NOTE('<a:p><a:r><a:t>Hi, we&apos;re </a:t></a:r><a:r><a:t>Acme &amp; co</a:t></a:r></a:p><a:p><a:r><a:t>line</a:t></a:r><a:br/><a:r><a:t>two</a:t></a:r></a:p>')), "Hi, we're Acme & co\nline\ntwo");
  assert.equal(notesText(NOTE('')), '');
});

test('a pptx: notes in the presentation order (not the file names), slides without notes are empty', () => {
  const d = mkdtempSync(join(tmpdir(), 'lh-pptx-'));
  const put = (p: string, s: string) => { mkdirSync(join(d, p, '..'), { recursive: true }); writeFileSync(join(d, p), s); };
  put('ppt/presentation.xml', '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId7"/><p:sldId id="257" r:id="rId3"/><p:sldId id="258" r:id="rId4"/></p:sldIdLst></p:presentation>');
  put('ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="rId3" Type="http://x/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId4" Type="http://x/relationships/slide" Target="slides/slide3.xml"/><Relationship Id="rId7" Type="http://x/relationships/slide" Target="slides/slide2.xml"/></Relationships>');
  put('ppt/slides/_rels/slide1.xml.rels', '<Relationships><Relationship Id="rId1" Type="http://x/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>');
  put('ppt/slides/_rels/slide2.xml.rels', '<Relationships><Relationship Id="rId1" Type="http://x/relationships/notesSlide" Target="../notesSlides/notesSlide2.xml"/></Relationships>');
  put('ppt/slides/_rels/slide3.xml.rels', '<Relationships></Relationships>');
  put('ppt/notesSlides/notesSlide1.xml', NOTE('<a:p><a:r><a:t>second shown</a:t></a:r></a:p>'));
  put('ppt/notesSlides/notesSlide2.xml', NOTE('<a:p><a:r><a:t>first shown</a:t></a:r></a:p>'));
  const f = join(d, 'deck.pptx');
  execFileSync('zip', ['-qr', f, 'ppt'], { cwd: d });
  return pptxNotes(f).then(n => assert.deepEqual(n, [{ slide: 1, text: 'first shown' }, { slide: 2, text: 'second shown' }, { slide: 3, text: '' }]));
});

test('office files are recognised; not a pptx = no notes', async () => {
  for (const f of ['a.pptx', 'b.PPT', 'c.docx', 'd.xlsx', 'e.key', 'f.odp']) assert.ok(isOffice(f), f);
  assert.ok(!isOffice('a.pdf'));
  assert.equal(await pptxNotes('/w/a.docx'), null);
});

test('conversion to PDF with LibreOffice, cached (only where LibreOffice is installed)', { skip: !findSoffice() && 'no LibreOffice here' }, async () => {
  const d = mkdtempSync(join(tmpdir(), 'lh-office-'));
  process.env.LONGHALL_STATE_DIR = join(d, 'state');
  const f = join(d, 'note.rtf');
  writeFileSync(f, '{\\rtf1\\ansi Hello from Longhall}');
  const pdf = await officePdf(f);
  assert.ok(existsSync(pdf) && statSync(pdf).size > 500);
  assert.equal(await officePdf(f), pdf, 'the same version is converted once');
});
