import { queryJsonPath } from './vendor.js';

// The query engine supplies normalized path components with escaped object keys.
function normalizedKey(key) {
  return key.replace(/[\u0000-\u001f'\\]/g, (character) =>
    character === "'" ? "\\'" : JSON.stringify(character).slice(1, -1));
}

export function selectNodes(model, expression) {
  const objectKeys = new WeakMap();
  const nodes = [];
  queryJsonPath(model.value, expression, (_, path) => {
    let node = model.root;
    for (const key of path) {
      if (typeof key === 'number') {
        node = node.children[key];
        continue;
      }
      if (!objectKeys.has(node)) {
        objectKeys.set(node, new Map(node.children.map((child) => [normalizedKey(JSON.parse(child.key)), child])));
      }
      node = objectKeys.get(node).get(key);
    }
    nodes.push(node);
  });
  return nodes;
}

export function exampleContext(value) {
  let base = '$';
  let collection = value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const found = Object.entries(value).find(([, entry]) => Array.isArray(entry) && entry.some(isObject));
    if (found) {
      const [key, entry] = found;
      base += bracket(key);
      collection = entry;
    }
  }
  const isArray = Array.isArray(collection);
  const fields = new Map();

  function collect(item, path = [], depth = 0) {
    if (!isObject(item) || fields.size >= 60) return;
    for (const [key, example] of Object.entries(item)) {
      const segments = [...path, key];
      const selector = segments.map(bracket).join('');
      if (isObject(example) && depth < 2) collect(example, segments, depth + 1);
      if (example !== null && typeof example === 'object') continue;
      if (!fields.has(selector)) fields.set(selector, { selector, label: segments.join('.'), example: JSON.stringify(example) });
      if (fields.size >= 60) break;
    }
  }

  for (const item of isArray ? collection.slice(0, 25) : [collection]) collect(item);
  return { base, isArray, fields: [...fields.values()] };
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function bracket(key) {
  return `[${JSON.stringify(key)}]`;
}

export function buildExampleQuery(context, field, operation, text) {
  if (!field) throw new Error('Choose a field from the document.');
  if (!context.isArray) return context.base + field;
  if (operation === 'field') return `${context.base}[*]${field}`;
  if (operation === 'exists') return `${context.base}[?@${field}]`;
  const candidate = text.trim();
  if (!candidate) throw new Error('Enter a comparison value.');
  let value;
  try {
    value = JSON.parse(candidate);
  } catch {
    value = candidate;
  }
  if (value !== null && typeof value === 'object') throw new Error('Use a string, number, boolean, or null.');
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Use a finite number.');
  return `${context.base}[?@${field} ${operation} ${JSON.stringify(value)}]`;
}
