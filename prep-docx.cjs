const { crc32 } = require('node:zlib');

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MAX_BYTES = 4 * 1024 * 1024;

// Validation messages that are safe and useful to show to the user.
class PrepError extends Error {}

function validatePairs(pairs) {
  if (!Array.isArray(pairs) || pairs.length > 100) throw new PrepError('Use up to 100 prepared questions.');
  pairs.forEach((pair, index) => {
    const item = 'Prepared question ' + (index + 1);
    if (!pair || typeof pair.question !== 'string' || typeof pair.answer !== 'string') throw new PrepError(item + ' is invalid.');
    if (!pair.question.trim()) throw new PrepError(item + ' has no question text. Add a question or delete it.');
    if (pair.question.length > 2000) throw new PrepError(item + ' is longer than 2,000 characters.');
    if (pair.answer.length > 6000) throw new PrepError(item + ' has an answer longer than 6,000 characters.');
  });
  return pairs.map(({ question, answer }) => ({ question: question.trim(), answer: answer.trim() }));
}

function paragraph(text, style) {
  const escaped = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const runs = escaped.split(/\r?\n/).map(line => '<w:t xml:space="preserve">' + line + '</w:t>');
  return '<w:p>' + (style ? '<w:pPr><w:pStyle w:val="' + style + '"/></w:pPr>' : '') +
    '<w:r>' + runs.join('<w:br/>') + '</w:r></w:p>';
}

// Store the three required OOXML parts as uncompressed ZIP entries.
function zip(parts) {
  const local = [];
  const directory = [];
  let offset = 0;
  for (const [name, content] of Object.entries(parts)) {
    const filename = Buffer.from(name);
    const data = Buffer.from(content);
    const header = Buffer.alloc(30);
    const entry = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(filename.length, 26);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    header.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    local.push(header, filename, data);
    directory.push(entry, filename);
    offset += header.length + filename.length + data.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, central, end]);
}

function exportPrep(pairs) {
  const body = validatePairs(pairs).map(({ question, answer }) =>
    paragraph('Q: ' + question, 'Heading1') + paragraph('A: ' + answer)).join('');
  return zip({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': '<w:document xmlns:w="' + WORD + '"><w:body>' + body + '</w:body></w:document>',
  });
}

async function importPrep(buffer) {
  if (buffer.length > MAX_BYTES) throw new PrepError('Choose a DOCX file smaller than 4 MB.');
  const archive = await require('unzipper').Open.buffer(buffer);
  const document = archive.files.find(entry => entry.path === 'word/document.xml');
  if (!document || document.uncompressedSize > MAX_BYTES) throw new PrepError('The file has no readable Word document.');
  const chunks = [];
  let size = 0;
  for await (const chunk of document.stream()) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new PrepError('The Word document is too large.');
    chunks.push(chunk);
  }
  const xml = Buffer.concat(chunks).toString('utf8');
  if (/<!DOCTYPE/i.test(xml)) throw new PrepError('Unsupported Word document.');
  const { DOMParser } = require('@xmldom/xmldom');
  const parsed = new DOMParser({ errorHandler: (_level, message) => { throw new Error(message); } })
    .parseFromString(xml, 'application/xml');
  const pairs = [];
  let current;
  for (const node of Array.from(parsed.getElementsByTagNameNS(WORD, 'p'))) {
    const text = Array.from(node.getElementsByTagNameNS(WORD, '*'))
      .map(child => child.localName === 't' ? child.textContent : child.localName === 'br' ? '\n' : '').join('');
    if (/^(?:Q|Question):\s*/i.test(text)) {
      current = { question: text.replace(/^(?:Q|Question):\s*/i, ''), answer: '' };
      pairs.push(current);
    } else if (current && text.trim()) {
      const answer = text.replace(/^(?:A|Answer):\s*/i, '');
      current.answer += (current.answer ? '\n' : '') + answer;
    }
  }
  if (!pairs.length) throw new PrepError('Use Q: and A: labels in the Word document.');
  return validatePairs(pairs);
}

module.exports = { exportPrep, importPrep, validatePairs, MAX_BYTES, PrepError };
