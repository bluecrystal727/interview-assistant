const { test } = require('node:test');
const assert = require('node:assert/strict');
const { exportPrep, importPrep } = require('../prep-docx.cjs');

test('prepared answers round-trip through a Word document with multiline and escaped text', async () => {
  const pairs = [
    { question: 'How do you test C++ & SQL?', answer: 'I test boundary conditions.\nThen I check a < 5.' },
    { question: 'Parlez-moi de votre rôle.', answer: 'Je travaille en équipe.' },
  ];
  assert.deepEqual(await importPrep(exportPrep(pairs)), pairs);
  await assert.rejects(importPrep(Buffer.alloc(4 * 1024 * 1024 + 1)), /4 MB/);
  assert.throws(() => exportPrep([{ question: ' ', answer: 'Sample' }]), /Prepared question 1 has no question text/);
});
