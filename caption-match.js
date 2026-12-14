function captionWords(text) {
  return [...text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)].map(match => ({
    word: match[0].toLowerCase().replaceAll('’', "'"), index: match.index,
    end: match.index + match[0].length,
  }));
}

function captionKey(text) {
  return captionWords(text).map(token => token.word).join(' ');
}

// Whether a caption key contains another key as whole words.
function containsWords(key, part) {
  return (' ' + key + ' ').includes(' ' + part + ' ');
}

// Numbers and negations change the meaning, so they never count as OCR misreadings.
const negations = 'no|not|never|none|nothing|nobody';
const meaningfulWord = new RegExp(`\\d|^(?:${negations})$|n't$`);
const meaningfulWords = new RegExp(`\\d+|\\b(?:${negations}|\\w+n't)\\b`, 'g');

// Edit distance, or limit + 1 as soon as it exceeds limit. Only a band of limit cells around
// the diagonal is computed, so long caption keys stay cheap.
function editDistance(first, second, limit) {
  const outside = limit + 1;
  if (Math.abs(first.length - second.length) > limit) return outside;
  let previous = new Uint16Array(second.length + 1).fill(outside);
  let current = previous.slice();
  for (let j = 0; j <= Math.min(limit, second.length); j++) previous[j] = j;
  for (let i = 1; i <= first.length; i++) {
    const start = Math.max(1, i - limit);
    const end = Math.min(second.length, i + limit);
    current[start - 1] = start === 1 ? Math.min(i, outside) : outside;
    let best = current[start - 1];
    for (let j = start; j <= end; j++) {
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1,
        previous[j - 1] + Number(first[i - 1] !== second[j - 1]));
      best = Math.min(best, current[j]);
    }
    if (best > limit) return outside;
    if (end < second.length) current[end + 1] = outside;
    [previous, current] = [current, previous];
  }
  return Math.min(previous[second.length], outside);
}

function sameScreenText(firstKey, secondKey) {
  if (firstKey === secondKey) return true;
  const first = firstKey.replaceAll(' ', '');
  const second = secondKey.replaceAll(' ', '');
  if (first === second) return true;

  // Allow a few OCR errors while keeping changes to numbers or negation.
  const limit = Math.min(3, Math.floor(Math.max(first.length, second.length) / 16));
  if (!limit || (firstKey.match(meaningfulWords) || []).join(' ') !==
      (secondKey.match(meaningfulWords) || []).join(' ')) return false;
  return editDistance(first, second, limit) <= limit;
}

// A word with its OCR-normalized spelling, fixing common confusions in caption fonts.
function wordForm(word) {
  return { word, ocr: word.replace(/rn/g, 'm').replace(/vv/g, 'w'), meaningful: meaningfulWord.test(word) };
}

// Words that are the same apart from an OCR misreading. OCR usually swaps characters, so
// short words must keep their length: "test" and "tesl" match, "you" and "your" do not.
function similarWord(first, second) {
  if (first.word === second.word) return true;
  if (first.meaningful || second.meaningful) return false;
  const a = first.ocr;
  const b = second.ocr;
  if (a === b) return true;
  const length = Math.max(a.length, b.length);
  if (length < 4 || (a.length !== b.length && Math.min(a.length, b.length) < 6)) return false;
  const limit = length >= 8 ? 2 : 1;
  return editDistance(a, b, limit) <= limit;
}

// A looser test for one word swapped for another between two matching words.
function lookAlikeWord(first, second) {
  if (first.meaningful || second.meaningful) return false;
  const limit = Math.max(1, Math.floor(Math.max(first.ocr.length, second.ocr.length) / 2));
  return editDistance(first.ocr, second.ocr, limit) <= limit;
}

const maxRevisedWords = 4;
const maxSearchWords = 400;

// Word forms for both texts, and the similarity of every old word to every frame word,
// computed once per distinct word pair.
function compareWords(oldWords, newWords) {
  const forms = new Map();
  const form = token => forms.get(token.word) ?? forms.set(token.word, { ...wordForm(token.word), id: forms.size })
    .get(token.word);
  const oldForms = oldWords.map(form);
  const newForms = newWords.map(form);
  const known = new Map();
  const same = oldForms.map(first => newForms.map(second => {
    const key = first.id * forms.size + second.id;
    if (!known.has(key)) known.set(key, similarWord(first, second));
    return known.get(key);
  }));
  return { same, oldForms, newForms };
}

// Captions roll: each OCR frame shows the end of the conversation. Find where the new frame
// starts in the previous text, keep the earlier words, and take the frame from there on.
// Live captions revise their newest words, so an unfinished ending may change. Words misread
// by OCR keep their first reading. Returns null when the frame does not continue the text.
function mergeScreenCaption(previous, next) {
  const allOldWords = captionWords(previous);
  let newWords = captionWords(next);
  if (!allOldWords.length || !newWords.length) return null;
  // A wrapped subtitle can show the previous line and its expanded version together.
  for (let size = Math.floor(newWords.length / 2); size >= 3; size--) {
    if (newWords.slice(0, size).every((token, index) => token.word === newWords[size + index].word)) {
      next = next.slice(newWords[size].index);
      newWords = captionWords(next);
      break;
    }
  }
  const oldWords = allOldWords.slice(-Math.min(newWords.length * 2 + 10, maxSearchWords));
  // Words up to the last sentence end are final and cannot be revised.
  let finished = -1;
  oldWords.forEach((token, index) => {
    if (/[.?!]/.test(previous.slice(token.end, oldWords[index + 1]?.index ?? previous.length))) finished = index;
  });
  // table[i][j] is the longest common subsequence of similar words in oldWords[i..] and newWords[j..].
  const { same, oldForms, newForms } = compareWords(oldWords, newWords);
  const rows = oldWords.length;
  const columns = newWords.length;
  const table = Array.from({ length: rows + 1 }, () => new Uint16Array(columns + 1));
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      table[i][j] = same[i][j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  let best;
  let partial = false;
  for (let start = 0; start < rows; start++) {
    // The first words of a frame can be clipped while they scroll out of the region.
    for (let lead = 0; lead <= Math.min(2, columns - 1); lead++) {
      if (!same[start][lead]) continue;
      // Pairs are [oldIndex, newIndex] relative to the anchor.
      const pairs = [[0, 0]];
      for (let i = start + 1, j = lead + 1; i < rows && j < columns;) {
        if (same[i][j] && table[i][j] === table[i + 1][j + 1] + 1) pairs.push([i++ - start, j++ - lead]);
        else if (table[i + 1][j] >= table[i][j + 1]) i++;
        else j++;
      }
      // A one-for-one swap of look-alike words between two matches is an OCR misreading.
      for (let index = pairs.length - 1; index > 0; index--) {
        const [oldBefore, newBefore] = pairs[index - 1];
        const [oldAfter, newAfter] = pairs[index];
        const count = oldAfter - oldBefore - 1;
        if (!count || count !== newAfter - newBefore - 1) continue;
        const swaps = Array.from({ length: count }, (_, offset) => [oldBefore + 1 + offset, newBefore + 1 + offset]);
        if (swaps.every(([i, j]) => lookAlikeWord(oldForms[start + i], newForms[lead + j]))) {
          pairs.splice(index, 0, ...swaps);
        }
      }
      const tailLength = rows - start;
      const revised = tailLength - pairs.length;
      const added = columns - lead - pairs.length;
      // A frame with no new words shows only part of the text, for example when OCR misses a line.
      if (!added && revised && pairs.length >= Math.min(2, columns - lead)) {
        partial = true;
        continue;
      }
      const enough = pairs.length >= Math.ceil(tailLength * 0.6) &&
        (pairs.length >= 2 || (tailLength === 1 && oldWords[start].word.length >= 6));
      if (!enough || revised > maxRevisedWords) continue;
      // Pairs are sorted and start at 0, so every finished word is kept when the pair for the
      // last finished word is in place.
      const lastFinished = finished - start;
      if (lastFinished >= 0 && pairs[lastFinished]?.[0] !== lastFinished) continue;
      const score = pairs.length - revised - lead;
      if (!best || score > best.score) best = { score, start, lead, pairs, revised, added };
    }
  }
  if (!best) return partial ? { text: previous, revised: 0, added: 0 } : null;
  const { start, lead, pairs, revised, added } = best;
  const tail = oldWords.slice(start);
  const frame = newWords.slice(lead);
  const kept = new Map(pairs.map(([i, j]) => [j, tail[i]]));
  let text = previous.slice(0, tail[0].index);
  frame.forEach((token, index) => {
    const old = kept.get(index);
    text += old ? previous.slice(old.index, old.end) : next.slice(token.index, token.end);
    text += next.slice(token.end, frame[index + 1]?.index ?? next.length);
  });
  text = text.replace(/\s+/g, ' ').trim();
  return text === previous ? { text: previous, revised: 0, added: 0 } : { text, revised, added };
}

// Whether a frame adds nothing to a caption: the same text, a part of it, or an OCR misreading.
// Pass the merge result when it is already known.
function captionShows(text, key, frame, frameKey, merged) {
  if ((frameKey.includes(' ') && containsWords(key, frameKey)) || sameScreenText(key, frameKey)) return true;
  return (merged === undefined ? mergeScreenCaption(text, frame) : merged)?.added === 0;
}

// Meeting apps can add a role, such as "(Guest)", or a time after a speaker name.
const labelSuffix = /\s*(?:\([^()]{1,30}\)|\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AaPp]\.?[Mm]\.?)?)\s*$/;
function speakerName(line) {
  let name = line;
  for (let count = 0; count < 3 && labelSuffix.test(name); count++) name = name.replace(labelSuffix, '');
  return name.trim();
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The candidate's caption label: "You", or the display name the meeting app shows, such as in
// Microsoft Teams. Returns the caption text after the label, or null for other lines.
function candidateLabel(line, selfName) {
  const name = selfName.replace(/\s+/g, ' ').trim();
  const names = name ? 'You|' + escapeRegExp(name) : 'You';
  const labelled = line.match(new RegExp('^(?:' + names + ')\\s*(?:\\([^()]{1,30}\\))?\\s*[:：]\\s*', 'i'));
  if (labelled) return { text: line.slice(labelled[0].length), standalone: false };
  const standalone = speakerName(line);
  if (standalone === 'You' || (name && standalone.toLowerCase() === name.toLowerCase())) return { text: '', standalone: true };
  return null;
}

// A standalone name has capitalized words of two or more letters and no sentence punctuation.
const nameLine = /^\p{Lu}[\p{L}\p{M}'’.-]+(?:,? \p{Lu}[\p{L}\p{M}'’.-]+){0,3}$/u;

function filterInterviewerCaption(frame, previous = {}, selfName = '') {
  const groups = [];
  let self = Boolean(previous.self);
  // Some meeting apps put the speaker name on its own line above the caption.
  let nameLines = Boolean(previous.nameLines);
  let startGroup = false;
  const append = (text, candidate) => {
    if (!text) return;
    if (!startGroup && groups.at(-1)?.self === candidate) groups.at(-1).text += ' ' + text;
    else groups.push({ text, self: candidate });
    startGroup = false;
  };
  let leading = true;
  const priorSelfKey = captionKey(previous.selfText || '');
  for (const raw of frame.split(/\r?\n/)) {
    const line = raw.replace(/\s+\+\s+/g, ' ').trim();
    if (!line) continue;
    const label = candidateLabel(line, selfName);
    if (label) {
      self = startGroup = true;
      nameLines ||= label.standalone;
      leading = false;
      append(label.text, true);
      continue;
    }
    // A visible speaker label ends the candidate's wrapped caption.
    const name = speakerName(line);
    if (/^[\p{L}][\p{L}\p{M}.'’ -]{0,59}(?:\([^()]{1,30}\))?\s*[:：]/u.test(line) ||
        (nameLines && name.length <= 40 && nameLine.test(name) && !/[.]$/.test(name))) {
      self = false;
      leading = false;
    }
    const key = captionKey(line);
    if (self || (leading && key && containsWords(priorSelfKey, key))) append(line, true);
    else {
      leading = false;
      append(line, false);
    }
  }
  const lastSelf = groups.findLast(group => group.self);
  return { groups, self, nameLines, selfText: lastSelf?.text || previous.selfText || '' };
}

if (typeof module === 'object') {
  module.exports = { captionKey, containsWords, sameScreenText, mergeScreenCaption, captionShows, filterInterviewerCaption };
}

