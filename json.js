import { applyEdits, createScanner, format, parseTree, printParseErrorCode, SyntaxKind } from './vendor.js';

const types = {
  [SyntaxKind.StringLiteral]: 'string',
  [SyntaxKind.NumericLiteral]: 'number',
  [SyntaxKind.FalseKeyword]: 'boolean',
  [SyntaxKind.TrueKeyword]: 'boolean',
  [SyntaxKind.NullKeyword]: 'null',
  [SyntaxKind.LineCommentTrivia]: 'comment',
  [SyntaxKind.BlockCommentTrivia]: 'comment',
  [SyntaxKind.OpenBraceToken]: 'punctuation',
  [SyntaxKind.CloseBraceToken]: 'punctuation',
  [SyntaxKind.OpenBracketToken]: 'punctuation',
  [SyntaxKind.CloseBracketToken]: 'punctuation',
  [SyntaxKind.CommaToken]: 'punctuation',
  [SyntaxKind.ColonToken]: 'punctuation',
};

export function tokenize(source) {
  const tokens = [];
  const scanner = createScanner(source);
  let previous;
  for (let kind = scanner.scan(); kind !== SyntaxKind.EOF; kind = scanner.scan()) {
    const type = types[kind];
    if (!type) continue;
    const index = scanner.getTokenOffset();
    const value = source.slice(index, scanner.getPosition());
    const token = { value, type, index };
    if (kind === SyntaxKind.ColonToken && previous?.type === 'string') previous.type = 'key';
    tokens.push(token);
    if (type !== 'comment') previous = token;
  }
  return tokens;
}

// Build from validated tokens so the tree retains duplicate keys and exact numbers.
function buildTree(tokens, { start = 0, depth = 0, rootKey = null, offset = 0 } = {}) {
  const parents = [];
  let root;
  let key = rootKey;
  let keyStart;
  let id = start;
  for (const token of tokens) {
    if (token.type === 'comment') continue;
    if (token.type === 'key') {
      key = token.value;
      keyStart = offset + token.index;
      continue;
    }
    if (token.value === '}' || token.value === ']') {
      parents.pop().end = offset + token.index + token.value.length;
      continue;
    }
    const group = token.value === '{' || token.value === '[';
    if (token.type === 'punctuation' && !group) continue;
    const parent = parents.at(-1);
    const node = {
      id: id++,
      keyStart,
      depth: depth + parents.length,
      key: parent?.type === 'array' ? String(parent.children.length) : key,
      value: token.value,
      type: group ? (token.value === '{' ? 'object' : 'array') : token.type,
      children: group ? [] : null,
      start: offset + token.index,
      end: offset + token.index + token.value.length,
    };
    if (parent) parent.children.push(node);
    else root = node;
    if (group) parents.push(node);
    key = null;
    keyStart = undefined;
  }
  return { root, count: id - start };
}

function formatTokens(tokens, compact, inline = false) {
  if (compact) return tokens.map(({ value }) => value).join('');
  let depth = 0;
  const separator = () => inline ? '' : '\n' + '  '.repeat(depth);
  return tokens.map(({ value }, index) => {
    const previous = tokens[index - 1]?.value;
    const next = tokens[index + 1]?.value;
    if (value === '{' || value === '[') {
      depth++;
      return value + (next === '}' || next === ']' ? '' : separator());
    }
    if (value === '}' || value === ']') {
      depth--;
      return (previous === '{' || previous === '[' ? '' : separator()) + value;
    }
    if (value === ',') return value + (inline ? ' ' : separator());
    if (value === ':') return ': ';
    return value;
  }).join('');
}

export function hasJsonLinesExtension(fileName) {
  return /\.(jsonl|ndjson)$/i.test(fileName);
}

export function parseDocument(source, tokens, mode = 'auto') {
  if (mode === 'jsonl') return parseLines(source);
  if (mode === 'jsonc') return parseJsonc(source, tokens);
  let value;
  try {
    value = JSON.parse(source);
  } catch (jsonError) {
    if (mode !== 'auto') throw jsonError;
    try {
      return parseLines(source);
    } catch {
      if (tokens.some((token) => token.type === 'comment')) return parseJsonc(source, tokens);
      try {
        return parseJsonc(source, tokens);
      } catch {
        throw jsonError;
      }
    }
  }
  return { ...buildTree(tokens), tokens, value, source, kind: 'json' };
}

function parseJsonc(source, tokens) {
  const errors = [];
  parseTree(source, errors, { allowTrailingComma: true });
  if (errors.length) {
    const { error, offset } = errors[0];
    const lines = source.slice(0, offset).split('\n');
    throw new SyntaxError(`Invalid JSONC at line ${lines.length}, column ${lines.at(-1).length + 1} (${printParseErrorCode(error)}).`);
  }
  const significant = tokens.filter((token) => token.type !== 'comment');
  const value = JSON.parse(significant
    .filter((token, index) => token.value !== ',' || !['}', ']'].includes(significant[index + 1]?.value))
    .map((token) => token.value).join(''));
  return { ...buildTree(tokens), tokens, value, source, kind: 'jsonc' };
}

function parseLines(source) {
  const children = [];
  const records = [];
  const value = [];
  let count = 1;
  let nextOffset = 0;
  for (const [index, line] of source.split('\n').entries()) {
    const offset = nextOffset;
    nextOffset += line.length + 1;
    if (!line.trim()) continue;
    try {
      value.push(JSON.parse(line));
    } catch (error) {
      throw new SyntaxError(`Invalid JSON on line ${index + 1}. ${error.message}`);
    }
    const tokens = tokenize(line);
    const record = buildTree(tokens, { start: count, depth: 1, rootKey: String(index + 1), offset });
    records.push(tokens);
    children.push(record.root);
    count += record.count;
  }
  return { root: { id: 0, depth: 0, key: null, type: 'array', value: '[', children }, count, records, value, source, kind: 'jsonl' };
}

export function formatDocument(model, compact = false) {
  if (model.records) {
    return model.records.map((tokens) => formatTokens(tokens, compact, true)).join('\n') + '\n';
  }
  if (model.kind === 'jsonc') {
    if (compact) {
      return model.tokens.map(({ value, type }) => value + (type === 'comment' && value.startsWith('//') ? '\n' : '')).join('');
    }
    return applyEdits(model.source, format(model.source, undefined, { insertSpaces: true, tabSize: 2, eol: '\n' }));
  }
  return formatTokens(model.tokens, compact);
}

export function formatSelection(model, nodes) {
  if (nodes.length === 1 && nodes[0] === model.root) return formatDocument(model);
  const fragments = nodes.map(({ start, end }) => model.source.slice(start, end));
  if (model.records) return fragments.map((source) => formatTokens(tokenize(source), false, true)).join('\n') + '\n';
  const source = '[' + fragments.join(',') + ']';
  if (model.kind === 'jsonc') {
    return applyEdits(source, format(source, undefined, { insertSpaces: true, tabSize: 2, eol: '\n' }));
  }
  return formatTokens(tokenize(source), false);
}

export function* walkTree(root) {
  const pending = [root];
  while (pending.length) {
    const node = pending.pop();
    yield node;
    if (node.children) {
      for (let index = node.children.length - 1; index >= 0; index--) pending.push(node.children[index]);
    }
  }
}
