import { lower } from './owner-terms';
import { wordLists } from './tenure-patterns';

// A repeatable random number, so a failure can be run again.
let state = 1;
const random = () => (state = state * 48271 % 2147483647) / 2147483647;
const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)];

// Write a text that a pattern is likely to match. Lookarounds and boundaries add nothing, so check the text afterwards.
function writer(source: string) {
  let i = 0;
  type Write = () => string;
  const classes: Record<string, string[]> = { s: [' ', '\n', '  '], d: [...'0123456789'], w: [...'abz_9'], b: [''], n: ['\n'] };
  function choice(): Write {
    const options = [sequence()];
    while (source[i] === '|') { i++; options.push(sequence()); }
    return () => pick(options)();
  }
  function sequence(): Write {
    const parts: Write[] = [];
    while (i < source.length && source[i] !== '|' && source[i] !== ')') parts.push(repeated(part()));
    return () => parts.map(write => write()).join('');
  }
  function repeated(write: Write): Write {
    const [all, sign, low, comma, high] = source.slice(i).match(/^(?:([?*+])|\{(\d+)(,?)(\d*)\})\??/) ?? [''];
    if (!all) return write;
    i += all.length;
    const least = sign ? Number(sign === '+') : Number(low);
    const most = sign ? (sign === '?' ? 1 : 3) : comma ? Number(high || least + 3) : least;
    return () => Array.from({ length: least + Math.floor(random() * (most - least + 1)) }, write).join('');
  }
  function part(): Write {
    const char = source[i++];
    if (char === '(') {
      const kind = source.slice(i).match(/^\?(?:<?[=!]|:)/)?.[0] ?? '';
      i += kind.length;
      const write = choice();
      i++;
      return /[=!]/.test(kind) ? () => '' : write;
    }
    if (char === '[') {
      const end = i + source.slice(i).search(/(?<!\\)\]/);
      const allowed = new RegExp(source.slice(i - 1, end + 1), 'u');
      i = end + 1;
      const chars = [...' \n0123456789abcdefghijklmnopqrstuvwxyzäöüß,.:;-–—€(/_'].filter(x => allowed.test(x));
      return () => pick(chars);
    }
    if (char === '\\') { const next = source[i++]; return () => pick(classes[next] ?? [next]); }
    return () => char === '^' || char === '$' ? '' : char;
  }
  return choice();
}

it.each(wordLists)('finds a listed word in every match of %s', (pattern, list) => {
  const once = new RegExp(pattern.source, pattern.flags.replace('g', ''));
  const write = writer(pattern.source);
  const matches = Array.from({ length: 5000 }, write).flatMap(text => [text, text.toUpperCase()]).filter(text => once.test(text));
  expect(matches.length).toBeGreaterThan(200);
  expect(matches.filter(text => !list.test(lower(text)))).toEqual([]);
});
