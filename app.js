import { formatDocument, formatSelection, hasJsonLinesExtension, parseDocument, tokenize, walkTree } from './json.js';
import { icon } from './icons.js';
import { buildExampleQuery, exampleContext, selectNodes } from './query.js';
import { compileSchema, validateDocument } from './schema.js';
import { restoreRestartState, setupUpdates } from './updates.js';
import { openDocumentStore, restoreDocument, saveDocument } from './document-store.js';

const sample = {
  name: 'JSON Studio',
  version: '1.0.0',
  description: 'A workspace for JSON',
  settings: {
    theme: 'dark',
    autoFormat: true,
    indentSize: 2,
  },
  features: ['Syntax highlighting', 'Interactive tree', 'Offline access'],
  metadata: {
    author: 'JSON Studio',
    license: 'MIT',
    homepage: null,
  },
  active: true,
};
const sampleText = JSON.stringify(sample, null, 2);
const byId = (id) => document.getElementById(id);
const input = byId('input');
const highlight = byId('highlight');
const lineNumbers = byId('line-numbers');
const output = byId('output');
const resultKind = byId('result-kind');
const resultStats = byId('result-stats');
const search = byId('search');
const filePicker = byId('file');
const reloadFileButton = byId('reload-file');
const dialog = byId('dialog');
const treeTab = byId('tree-tab');
const rawTab = byId('raw-tab');
const formatControl = byId('input-format');
const queryPanel = byId('query-panel');
const queryInput = byId('query-input');
const schemaDialog = byId('schema-dialog');
const formatLabels = { auto: 'JSON', json: 'JSON', jsonc: 'JSONC', jsonl: 'JSON Lines' };

let model = null;
let expanded = new Set();
const revealed = new Set();
let lineStarts = [];
let activeLineNumber = null;
let activeNodeId = null;
let editorPath = new Set();

function sourceLine(offset) {
  let low = 0, high = lineStarts.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (lineStarts[mid] <= offset) low = mid + 1;
    else high = mid;
  }
  return low;
}

function linkSource(button, offset, length) {
  button.type = 'button';
  button.dataset.offset = offset;
  button.dataset.length = length;
  button.dataset.line = sourceLine(offset);
  button.title = 'Go to source line ' + button.dataset.line;
}

function jumpToSource(button) {
  const offset = Number(button.dataset.offset);
  const line = Number(button.dataset.line);
  const style = getComputedStyle(input);
  const ruler = element('span', 'editor-layer');
  ruler.style.cssText = 'position:absolute;visibility:hidden;width:max-content;height:auto;padding:0';
  ruler.textContent = input.value.slice(lineStarts[line - 1], offset);
  document.body.append(ruler);
  const x = ruler.getBoundingClientRect().width;
  ruler.remove();
  input.focus({ preventScroll: true });
  input.setSelectionRange(offset, offset + Number(button.dataset.length));
  input.scrollTop = (line - 0.5) * parseFloat(style.lineHeight) + parseFloat(style.paddingTop) - input.clientHeight / 2;
  input.scrollLeft = x - input.clientWidth / 3;
  syncScroll();
  input.scrollIntoView({ block: 'nearest' });
}

function markActiveNode(id) {
  activeNodeId = id;
  output.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
  const row = output.querySelector(`[data-tree-id="${id}"]`);
  row?.setAttribute('aria-current', 'true');
  return row;
}

function revealEditorNode() {
  syncActiveLine();
  if (!model) return;
  const { selectionStart: start, selectionEnd: end } = input;
  let node = model.root;
  editorPath = new Set([node.id]);
  while (node.children?.length) {
    expanded.add(node.id);
    const children = node.children;
    let low = 0;
    let high = children.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const child = children[middle];
      if ((child.keyStart ?? child.start) <= start) low = middle + 1;
      else high = middle;
    }
    const child = children[low - 1];
    if (!child || end > child.end || start === child.end) break;
    node = child;
    editorPath.add(node.id);
  }
  activeNodeId = node.id;
  if (mode === 'raw') useMode('tree');
  else renderOutput();
  const row = markActiveNode(node.id);
  if (!row) return;
  const bounds = output.getBoundingClientRect();
  const target = row.getBoundingClientRect();
  if (target.top < bounds.top || target.bottom > bounds.bottom) {
    output.scrollTop += target.top - bounds.top - (bounds.height - target.height) / 2;
  }
  if (target.left < bounds.left || target.left >= bounds.right) {
    output.scrollLeft += target.left - bounds.left - 30;
  }
}
let mode = 'tree';
let fileName = 'document.json';
let loadedFile = false;
let fileHandle = null;
let edited = false;
let documentDatabase;
let reselectRevision = null;
let recoveryUnavailable = false;
let pendingDocument = null;
let importRevision = 0;
let installPrompt;
let toastTimer;
let expression = '';
let selection = null;
let examples = null;
let schemaValidator = null;
let activeSchemaSource = '';

function storage(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch {
    // Editing also works when browser storage is unavailable or full.
  }
}

function persistDocument() {
  const snapshot = { source: input.value, fileName, format: formatControl.value, loadedFile, fileHandle, edited, savedAt: performance.timeOrigin + performance.now() };
  const saveFallback = () => {
    try {
      saveFallbackDocument(snapshot);
      recoveryUnavailable = false;
    } catch {
      if (!recoveryUnavailable) {
        recoveryUnavailable = true;
        toast('This document could not be saved for reload. Download a copy before closing.');
      }
    }
  };
  if (!documentDatabase) {
    saveFallback();
    return Promise.resolve();
  }
  pendingDocument = snapshot;
  return saveDocument(documentDatabase, snapshot).then(() => {
    recoveryUnavailable = false;
  }).catch(async (error) => {
    if (snapshot.fileHandle && error?.name === 'DataCloneError') {
      try {
        await saveDocument(documentDatabase, { ...snapshot, fileHandle: null });
        recoveryUnavailable = false;
        return;
      } catch {
        // Fall back to local storage below.
      }
    }
    saveFallback();
  }).finally(() => {
    if (pendingDocument === snapshot) pendingDocument = null;
  });
}

function saveFallbackDocument(snapshot) {
  localStorage.setItem('json-studio-document', JSON.stringify({ ...snapshot, fileHandle: null }));
}

window.addEventListener('pagehide', () => {
  if (!pendingDocument) return;
  try {
    saveFallbackDocument(pendingDocument);
  } catch {
    // Large documents use IndexedDB, since they may not fit in local storage.
  }
});

async function getSavedDocument() {
  let fallback;
  try {
    fallback = JSON.parse(storage('json-studio-document') ?? 'null');
  } catch {
    // Continue with IndexedDB if the fallback cannot be decoded.
  }
  try {
    documentDatabase = await openDocumentStore();
    const saved = await restoreDocument(documentDatabase);
    return (fallback?.savedAt ?? 0) > (saved?.savedAt ?? 0) ? fallback : saved;
  } catch {
    return fallback;
  }
}

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function markMatches(node, text, query, sourceOffset) {
  if (!query) {
    node.append(text);
    return 0;
  }
  const lower = text.toLowerCase();
  let start = 0;
  let found = lower.indexOf(query);
  let count = 0;
  while (found >= 0) {
    const mark = element('mark', '', text.slice(found, found + query.length));
    let target = mark;
    if (sourceOffset !== undefined) {
      target = element('button', 'raw-hit');
      linkSource(target, sourceOffset + found, query.length);
      target.append(mark);
    }
    node.append(text.slice(start, found), target);
    start = found + query.length;
    found = lower.indexOf(query, start);
    count++;
  }
  node.append(text.slice(start));
  return count;
}

// Formatting changes whitespace and adds wrapper punctuation for JSONPath results.
function* sourceOffsets() {
  for (const node of selection ?? [model.root]) {
    const start = node.start ?? 0;
    const tokens = node === model.root && model.tokens ? model.tokens : tokenize(model.source.slice(start, node.end));
    for (const token of tokens) if (token.type !== 'punctuation') yield start + token.index;
  }
}

function highlighted(source, tokens, query = '') {
  const offsets = query && sourceOffsets();
  const fragment = document.createDocumentFragment();
  let offset = 0;
  let matches = 0;
  for (const { value, type, index } of tokens) {
    if (offset < index) fragment.append(source.slice(offset, index));
    const token = element('span', `token-${type}`);
    const searchable = query && type !== 'punctuation';
    matches += markMatches(token, value, searchable ? query : '', searchable ? offsets.next().value : undefined);
    fragment.append(token);
    offset = index + value.length;
  }
  fragment.append(source.slice(offset));
  if (source.endsWith('\n')) fragment.append(' ');
  return { fragment, matches };
}

function syncScroll() {
  highlight.style.width = `${input.clientWidth}px`;
  highlight.style.height = `${input.clientHeight}px`;
  highlight.scrollTop = input.scrollTop;
  highlight.scrollLeft = input.scrollLeft;
  byId('gutter').scrollTop = input.scrollTop;
  syncActiveLine();
}

function syncActiveLine() {
  const hasSource = input.value.length > 0;
  const index = sourceLine(input.selectionStart) - 1;
  const current = hasSource ? lineNumbers.children[index] : null;
  if (activeLineNumber !== current) {
    activeLineNumber?.classList.remove('active-line-number');
    activeLineNumber = current;
    activeLineNumber?.classList.add('active-line-number');
  }
  highlight.classList.toggle('has-active-line', Boolean(current));
  highlight.style.setProperty('--active-line-index', index);
  highlight.style.setProperty('--editor-scroll-top', `${input.scrollTop}px`);
}

function setDefaultExpansion() {
  expanded = new Set();
  if (!model) return;
  if (model.records) {
    expanded.add(model.root.id);
    return;
  }
  for (const node of [model.root, ...(model.root.children ?? [])]) {
    if (node.children?.length) expanded.add(node.id);
  }
}

function update(resetTree = false) {
  revealed.clear();
  activeNodeId = null;
  editorPath.clear();
  const source = input.value;
  lineStarts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') lineStarts.push(i + 1);
  const tokens = tokenize(source);
  highlight.replaceChildren(highlighted(source, tokens).fragment);
  const lines = lineStarts.length;
  if (lineNumbers.children.length !== lines) {
    const numbers = document.createDocumentFragment();
    for (let line = 1; line <= lines; line++) numbers.append(element('div', '', line));
    lineNumbers.replaceChildren(numbers);
  }
  // Keep the gutter scrollable through the last line even with a horizontal scrollbar.
  lineNumbers.style.paddingBottom = `${input.offsetHeight - input.clientHeight}px`;
  syncScroll();

  const previousModel = model;
  let inputFormat = formatControl.value;
  if (inputFormat === 'auto') {
    if (hasJsonLinesExtension(fileName)) inputFormat = 'jsonl';
    if (/\.jsonc$/i.test(fileName)) inputFormat = 'jsonc';
  }
  model = null;
  let state = 'empty';
  let message = 'Waiting for JSON';
  if (source.trim()) {
    try {
      model = parseDocument(source, tokens, inputFormat);
      state = 'valid';
      message = `Valid ${formatLabels[model.kind]}`;
    } catch (error) {
      state = 'invalid';
      message = `Invalid ${formatLabels[inputFormat]}`;
      byId('validation').title = error.message;
    }
  }
  if (state !== 'invalid') byId('validation').removeAttribute('title');
  if (resetTree || previousModel?.kind !== model?.kind) {
    setDefaultExpansion();
  }
  const validation = byId('validation');
  const statusIcon = state === 'valid' ? 'check' : state === 'invalid' ? 'alert' : 'code';
  validation.dataset.state = state;
  if (validation.textContent !== message) validation.replaceChildren(icon(statusIcon), element('span', '', message));
  const bytes = new TextEncoder().encode(source).length;
  const size = bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
  byId('source-stats').replaceChildren(`${lines.toLocaleString()} ${lines === 1 ? 'line' : 'lines'}`, element('span', 'stat-dot', '·'), size);
  for (const id of ['format', 'minify', 'copy', 'download', 'search']) byId(id).disabled = !model;
  byId('clear').disabled = !source;
  if (!queryPanel.hidden) updateExamples();
  evaluateQuery();
  updateSchemaResults();
  renderOutput();
  return persistDocument();
}

function treeRow(node, isOpen, query, visibleChildren, full) {
  const canExpand = Boolean(node.children?.length);
  const interactive = canExpand && !query && selection === null;
  const row = element('button', 'tree-row');
  row.dataset.treeId = node.id;
  if (node.id === activeNodeId) row.setAttribute('aria-current', 'true');
  const start = node.keyStart ?? node.start ?? 0;
  linkSource(row, start, (node.end ?? model.source.length) - start);
  if (query && node.start !== undefined) {
    const keyIndex = node.keyStart === undefined ? -1 : node.key.toLowerCase().indexOf(query);
    const valueIndex = node.children ? -1 : node.value.toLowerCase().indexOf(query);
    const offset = keyIndex >= 0 ? node.keyStart + keyIndex : node.start + Math.max(0, valueIndex);
    linkSource(row, offset, keyIndex >= 0 || valueIndex >= 0 ? query.length : node.value.length);
    row.classList.add('search-row');
    row.append(element('span', 'source-line', 'L' + row.dataset.line));
  }
  const toggle = element('span', 'tree-toggle');
  if (interactive) {
    const expand = element('button', 'reveal');
    expand.type = 'button';
    expand.dataset.node = node.id;
    expand.setAttribute('aria-expanded', String(isOpen));
    expand.setAttribute('aria-label', isOpen ? 'Collapse node' : 'Expand node');
    expand.append(icon(isOpen ? 'down' : 'right'));
    toggle.append(expand);
  }
  if (canExpand && query && !full) {
    const reveal = element('button', 'reveal');
    reveal.type = 'button';
    reveal.dataset.reveal = node.id;
    reveal.title = revealed.has(node.id) ? 'Show matches only' : 'Show full contents';
    reveal.setAttribute('aria-label', reveal.title);
    reveal.setAttribute('aria-pressed', String(revealed.has(node.id)));
    reveal.append(icon(revealed.has(node.id) ? 'down' : 'right'));
    toggle.append(reveal);
  } else if (canExpand && !query && !interactive) toggle.append(icon(isOpen ? 'down' : 'right'));
  if (node.key !== null) {
    const key = element('span', node.key[0] === '"' ? 'token-key' : 'token-punctuation');
    markMatches(key, node.key, query);
    row.append(key, ': ');
  }
  if (node.children) {
    const close = node.type === 'object' ? '}' : ']';
    row.append(isOpen ? node.value : `${node.value}${canExpand ? '…' : ''}${close}`);
    const label = model.records && node === model.root ? 'record' : node.type === 'object' ? 'key' : 'item';
    const count = node.children.length;
    const labelCount = visibleChildren !== count
      ? `${visibleChildren.toLocaleString()} of ${count.toLocaleString()}`
      : count.toLocaleString();
    row.append(element('span', 'tree-count', `${labelCount} ${label}${count === 1 ? '' : 's'}`));
  } else {
    const value = element('span', `tree-value token-${node.type}`);
    markMatches(value, node.value, query);
    row.append(value);
  }
  const wrapper = element('div', query ? 'tree-entry search-result' : 'tree-entry');
  wrapper.append(toggle, row);
  return wrapper;
}

function emptyOutput(title, description, symbol) {
  const empty = element('div', 'empty');
  const image = element('span');
  image.append(icon(symbol));
  empty.append(image, element('strong', '', title), element('p', '', description));
  output.replaceChildren(empty);
}

function filterTree(query) {
  const selected = selection === null ? null : new Set(selection.map((node) => node.id));
  const visible = new Set();
  let matches = 0;
  const nodes = [];
  const pending = [{ node: model.root, within: !selected }];
  while (pending.length) {
    const { node, within } = pending.pop();
    const inScope = within || selected.has(node.id);
    nodes.push({ node, inScope });
    for (const child of node.children ?? []) pending.push({ node: child, within: inScope });
  }
  for (let index = nodes.length - 1; index >= 0; index--) {
    const { node, inScope } = nodes[index];
    const match = inScope && (!query || node.key?.toLowerCase().includes(query)
      || (!node.children && node.value.toLowerCase().includes(query)));
    if (match) matches++;
    if (match || editorPath.has(node.id) || node.children?.some((child) => visible.has(child.id))) visible.add(node.id);
  }
  return { visible, matches };
}

function renderTree(query) {
  const filter = query || selection !== null ? filterTree(query) : null;
  if (filter && !filter.matches && !editorPath.size) {
    emptyOutput('No matching keys or values', 'Try a different search term.', 'search');
    return 0;
  }
  const tree = element('div', 'tree');
  const pending = [{ node: model.root, parent: tree }];
  while (pending.length) {
    const { node, parent, full } = pending.pop();
    const showAll = full || (query && revealed.has(node.id));
    const children = filter && !showAll ? node.children?.filter((child) => filter.visible.has(child.id)) : node.children;
    const isOpen = Boolean(children?.length && (filter || expanded.has(node.id)));
    parent.append(treeRow(node, isOpen, query, children?.length, full));
    if (!isOpen) continue;
    const group = element('div', 'tree-group');
    const close = element('div', 'tree-row');
    close.append(element('span', 'tree-toggle'), node.type === 'object' ? '}' : ']');
    parent.append(group, close);
    for (let index = children.length - 1; index >= 0; index--) pending.push({ node: children[index], parent: group, full: showAll });
  }
  output.replaceChildren(tree);
  return filter?.matches ?? model.count;
}

function renderOutput() {
  const query = search.value.trim().toLowerCase();
  byId('tree-actions').hidden = mode !== 'tree' || selection !== null;
  byId('expand').disabled = !model?.root.children?.length || Boolean(query) || selection !== null;
  byId('collapse').disabled = byId('expand').disabled;
  resultKind.replaceChildren();
  if (!model) {
    if (input.value.trim()) {
      emptyOutput('Check your JSON', byId('validation').title, 'alert');
    } else {
      emptyOutput('No JSON to display', 'Paste JSON into the editor or open a file to get started.', 'braces');
    }
    resultStats.textContent = '';
    return;
  }
  const kind = model.kind !== 'json' ? formatLabels[model.kind] : model.root.type[0].toUpperCase() + model.root.type.slice(1);
  resultKind.append(icon('braces'), kind);
  if (selection?.length === 0 && (mode === 'raw' || !editorPath.size)) {
    emptyOutput('No JSONPath results', 'Try a different expression or clear the filter.', 'filter');
    resultStats.textContent = '0 results';
    return;
  }
  let matches;
  if (mode === 'tree') {
    matches = renderTree(query);
  } else {
    const raw = selection ? formatSelection(model, selection) : formatDocument(model);
    const pre = element('pre', 'raw-output');
    const rendered = highlighted(raw, tokenize(raw), query);
    pre.append(rendered.fragment);
    output.replaceChildren(pre);
    matches = rendered.matches;
  }
  const count = query ? matches : selection?.length ?? model.records?.length ?? model.count;
  const label = query ? 'match' : selection ? 'result' : model.records ? 'record' : 'node';
  const plural = label === 'match' ? 'matches' : `${label}s`;
  resultStats.textContent = `${count.toLocaleString()} ${count === 1 ? label : plural}`;
}

function useMode(next) {
  mode = next;
  const selected = mode === 'tree' ? treeTab : rawTab;
  for (const tab of [treeTab, rawTab]) {
    tab.setAttribute('aria-selected', String(tab === selected));
    tab.tabIndex = tab === selected ? 0 : -1;
  }
  output.setAttribute('aria-labelledby', selected.id);
  renderOutput();
  output.scrollTop = 0;
  output.scrollLeft = 0;
}

function setSource(source, name, format = 'auto', file = {}) {
  importRevision++;
  fileName = name;
  loadedFile = Boolean(file.loadedFile);
  fileHandle = file.fileHandle ?? null;
  edited = Boolean(file.edited);
  reloadFileButton.disabled = !loadedFile;
  reloadFileButton.title = loadedFile ? `Reload ${fileName} from disk` : 'Reload file from disk';
  search.value = '';
  queryInput.value = '';
  expression = '';
  formatControl.value = Object.hasOwn(formatLabels, format) ? format : 'auto';
  input.value = source;
  input.scrollTop = 0;
  input.scrollLeft = 0;
  const saved = update(true);
  output.scrollTop = 0;
  output.scrollLeft = 0;
  return saved;
}

function reformat(compact) {
  if (!model) return;
  const formatted = formatDocument(model, compact);
  if (formatted === input.value) return;
  importRevision++;
  edited = true;
  const position = Math.min(input.selectionStart, formatted.length);
  input.value = formatted;
  input.setSelectionRange(position, position);
  update();
}

async function readFile(fileOrHandle, reload = false) {
  if (!fileOrHandle) return;
  const revision = ++importRevision;
  try {
    const handle = 'getFile' in fileOrHandle ? fileOrHandle : null;
    const file = handle ? await handle.getFile() : fileOrHandle;
    const source = await file.text();
    if (revision !== importRevision) return;
    let saved;
    if (reload) {
      fileHandle = handle;
      edited = false;
      const caret = input.selectionStart;
      input.value = source;
      input.setSelectionRange(caret, caret);
      saved = update();
    } else {
      saved = setSource(source, file.name, 'auto', { loadedFile: true, fileHandle: handle });
    }
    const currentRevision = importRevision;
    await saved;
    if (currentRevision === importRevision && !recoveryUnavailable) {
      toast(`${reload ? 'Reloaded' : 'Opened'} ${file.name}`);
    }
  } catch {
    if (revision === importRevision) {
      if (reload && fileHandle) {
        fileHandle = null;
        persistDocument();
        toast('Could not read the original file. Click Reload file again to select it.');
      } else {
        toast('Could not read this file.');
      }
    }
  }
}

async function openFile() {
  const revision = ++importRevision;
  reselectRevision = null;
  if (window.showOpenFilePicker && location.protocol !== 'file:') {
    try {
      const [handle] = await window.showOpenFilePicker({
        types: [{ description: 'JSON files', accept: { 'application/json': ['.json', '.jsonc', '.jsonl', '.ndjson'] } }],
      });
      if (revision === importRevision) readFile(handle);
      return;
    } catch (error) {
      if (error.name === 'AbortError' || revision !== importRevision) return;
    }
  }
  filePicker.click();
}

async function reloadFile() {
  if (!loadedFile || (edited && !window.confirm(`Reload ${fileName} and discard your editor changes?`))) return;
  const revision = ++importRevision;
  if (fileHandle) {
    try {
      if (await fileHandle.requestPermission({ mode: 'read' }) === 'granted') {
        if (revision === importRevision) await readFile(fileHandle, true);
        return;
      }
    } catch {
      // Some browsers require the user to select the file again.
    }
  }
  if (revision !== importRevision) return;
  if (fileHandle && navigator.userActivation?.isActive === false) {
    fileHandle = null;
    persistDocument();
    toast(`Click Reload file again to select ${fileName}.`);
    return;
  }
  reselectRevision = revision;
  toast(`Select ${fileName} again to reload it from disk.`);
  filePicker.click();
}

function toast(message) {
  const alert = byId('toast');
  alert.textContent = message;
  alert.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { alert.hidden = true; }, 2800);
}

function setQueryStatus(message, state = 'ready') {
  const status = byId('query-status');
  status.textContent = message;
  status.dataset.state = state;
  status.hidden = !message;
  queryInput.setAttribute('aria-invalid', String(state === 'error'));
}

function evaluateQuery() {
  editorPath.clear();
  revealed.clear();
  selection = null;
  const emptyMessage = model ? '' : 'Load valid JSON to run a query.';
  setQueryStatus(emptyMessage);
  if (expression && model) {
    try {
      selection = selectNodes(model, expression);
      const count = selection.length;
      setQueryStatus(`${count.toLocaleString()} JSONPath ${count === 1 ? 'result' : 'results'}`);
    } catch (error) {
      setQueryStatus(error.message || 'Invalid JSONPath expression.', 'error');
    }
  }
  byId('query-toggle').dataset.active = String(selection !== null);
  for (const [id, label] of [['copy', 'Copy'], ['download', 'Download']]) {
    const control = byId(id);
    const normal = id === 'copy' ? 'Copy output' : 'Download JSON';
    control.title = selection === null ? normal : `${label} full document`;
    control.setAttribute('aria-label', control.title);
  }
}

function applyQuery() {
  expression = queryInput.value.trim();
  evaluateQuery();
  renderOutput();
  output.scrollTop = 0;
  output.scrollLeft = 0;
}

function updateBuilderControls() {
  const field = examples?.fields.find(({ selector }) => selector === byId('query-field').value);
  const operation = byId('query-operator');
  const value = byId('query-value');
  operation.disabled = !field || !examples.isArray;
  value.disabled = operation.disabled || ['field', 'exists'].includes(operation.value);
  value.placeholder = field?.example ?? '"value"';
  byId('query-build').disabled = !field;
}

function updateExamples() {
  examples = model ? exampleContext(model.value) : null;
  queryInput.placeholder = examples?.isArray ? `${examples.base}[*]` : '$.name';
  const field = byId('query-field');
  const previous = field.value;
  const placeholder = element('option', '', examples?.fields.length ? 'Choose a field' : 'No fields available');
  placeholder.value = '';
  field.replaceChildren(placeholder);
  for (const { selector, label } of examples?.fields ?? []) {
    const option = element('option', '', label);
    option.value = selector;
    field.append(option);
  }
  if (examples?.fields.some(({ selector }) => selector === previous)) field.value = previous;
  field.disabled = !examples?.fields.length;
  byId('query-example').disabled = !model;
  updateBuilderControls();
}

function updateSchemaResults() {
  const indicator = byId('schema-indicator');
  const status = byId('schema-status');
  const errorList = byId('schema-errors');
  let validation = null;
  let message = 'No schema applied';
  let state = 'pending';
  if (schemaValidator && !model) message = 'Load valid JSON to check the schema.';
  if (schemaValidator && model) {
    try {
      validation = validateDocument(schemaValidator, model);
    } catch (error) {
      message = `Schema validation could not run. ${error.message}`;
      state = 'error';
    }
  }
  if (validation) {
    const { count, errors } = validation;
    state = count ? 'error' : 'passed';
    message = count ? `${count.toLocaleString()} schema ${count === 1 ? 'error' : 'errors'}` : 'Schema validation passed';
    const list = errors.map(({ line, path, message, property }) => {
      const row = element('li');
      if (line) row.append(`Line ${line} · `);
      row.append(element('code', '', path || '(root)'), ` ${message}`);
      if (property) row.append(' ', element('code', '', property));
      return row;
    });
    if (count > errors.length) list.push(element('li', '', `Showing the first ${errors.length} errors.`));
    errorList.replaceChildren(...list);
  } else {
    errorList.replaceChildren();
  }
  errorList.hidden = !validation?.count;
  status.textContent = message;
  status.dataset.state = state;
  indicator.hidden = !schemaValidator;
  indicator.dataset.state = state;
  byId('schema-button').title = message;
  byId('schema-button').setAttribute('aria-label', `Schema. ${message}`);
  byId('schema-remove').disabled = !schemaValidator;
}

function setSchemaMessage(message) {
  const status = byId('schema-edit-error');
  status.textContent = message;
  status.hidden = !message;
}

async function copyOutput() {
  if (!model) return;
  const source = formatDocument(model);
  try {
    await navigator.clipboard.writeText(source);
    toast('Copied JSON to clipboard');
  } catch {
    const temporary = element('textarea');
    temporary.value = source;
    temporary.style.position = 'fixed';
    temporary.style.opacity = '0';
    document.body.append(temporary);
    temporary.select();
    try {
      toast(document.execCommand('copy') ? 'Copied JSON to clipboard' : 'Clipboard access is unavailable.');
    } catch {
      toast('Clipboard access is unavailable.');
    } finally {
      temporary.remove();
      byId('copy').focus();
    }
  }
}

function downloadOutput() {
  if (!model) return;
  const mime = { json: 'application/json', jsonc: 'application/jsonc', jsonl: 'application/x-ndjson' };
  const blob = new Blob([formatDocument(model)], { type: mime[model.kind] });
  const url = URL.createObjectURL(blob);
  const link = element('a');
  link.href = url;
  const extensionMatches = fileName.toLowerCase().endsWith(`.${model.kind}`)
    || (model.records && hasJsonLinesExtension(fileName));
  link.download = extensionMatches ? fileName
    : `${fileName.replace(/\.(json|jsonc|jsonl|ndjson)$/i, '')}.${model.kind}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showDialog(title, content) {
  byId('dialog-title').textContent = title;
  byId('dialog-content').replaceChildren(content);
  if (!dialog.open) dialog.showModal();
}

function showShortcuts() {
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const modifier = isMac ? '⌘' : 'Ctrl';
  const shortcuts = [
    ['Search JSON', ['/']],
    ['Format JSON', [modifier, 'Enter']],
    ['Open file', [modifier, 'O']],
    ['Show keyboard shortcuts', ['?']],
    ['Close dialog or clear search', ['Esc']],
  ];
  const content = document.createDocumentFragment();
  for (const [label, keys] of shortcuts) {
    const row = element('div', 'shortcut-row');
    const caps = element('span');
    caps.append(...keys.map((key) => element('kbd', '', key)));
    row.append(element('span', '', label), caps);
    content.append(row);
  }
  showDialog('Keyboard shortcuts', content);
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const isDark = theme === 'dark';
  document.querySelector('meta[name="theme-color"]').content = isDark ? '#101217' : '#f3f4f7';
  byId('theme').replaceChildren(icon(isDark ? 'sun' : 'moon'));
  byId('theme').setAttribute('aria-label', `Switch to ${isDark ? 'light' : 'dark'} theme`);
  storage('json-studio-theme', theme);
}

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
});
window.addEventListener('appinstalled', () => {
  installPrompt = undefined;
  byId('install').hidden = true;
  toast('JSON Studio installed');
});

async function install() {
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = undefined;
    await prompt.prompt();
    return;
  }
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const help = ios
    ? 'Open the Share menu, then choose Add to Home Screen.'
    : 'Open your browser’s menu and look for Install app, Add to Home Screen, or Add to Dock.';
  showDialog('Install JSON Studio', element('p', '', help));
}

for (const target of document.querySelectorAll('[data-icon]')) target.append(icon(target.dataset.icon));
formatControl.addEventListener('change', () => {
  update(true);
});
byId('query-toggle').addEventListener('click', () => {
  queryPanel.hidden = !queryPanel.hidden;
  byId('query-toggle').setAttribute('aria-expanded', String(!queryPanel.hidden));
  if (!queryPanel.hidden) {
    updateExamples();
    queryInput.focus();
  }
});
byId('query-form').addEventListener('submit', (event) => {
  event.preventDefault();
  applyQuery();
});
byId('query-clear').addEventListener('click', () => {
  queryInput.value = '';
  applyQuery();
  queryInput.focus();
});
byId('query-example').addEventListener('click', () => {
  if (!examples) return;
  const { base, isArray, fields } = examples;
  const first = fields[0];
  queryInput.value = first ? buildExampleQuery(examples, first.selector, '==', first.example)
    : isArray ? `${base}[0]` : base;
  applyQuery();
});
byId('query-field').addEventListener('change', () => {
  const selected = examples?.fields.find(({ selector }) => selector === byId('query-field').value);
  byId('query-value').value = selected?.example ?? '';
  updateBuilderControls();
});
byId('query-operator').addEventListener('change', updateBuilderControls);
byId('query-build').addEventListener('click', () => {
  try {
    queryInput.value = buildExampleQuery(examples, byId('query-field').value, byId('query-operator').value, byId('query-value').value);
    applyQuery();
  } catch (error) {
    setQueryStatus(error.message, 'error');
  }
});
byId('schema-button').addEventListener('click', () => schemaDialog.showModal());
byId('schema-close').addEventListener('click', () => schemaDialog.close());
byId('schema-open').addEventListener('click', () => byId('schema-file').click());
async function readSchemaFile(file) {
  if (!file) return;
  try {
    byId('schema-input').value = await file.text();
    setSchemaMessage('');
  } catch {
    setSchemaMessage('Could not read the schema file.');
  }
}
byId('schema-file').addEventListener('change', (event) => {
  readSchemaFile(event.target.files[0]);
  event.target.value = '';
});
byId('schema-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const source = byId('schema-input').value;
  try {
    schemaValidator = compileSchema(source);
    activeSchemaSource = source;
    storage('json-studio-schema', source);
    setSchemaMessage('');
    updateSchemaResults();
  } catch (error) {
    setSchemaMessage(error.message || 'Could not compile the schema.');
  }
});
byId('schema-remove').addEventListener('click', () => {
  schemaValidator = null;
  activeSchemaSource = '';
  byId('schema-input').value = '';
  storage('json-studio-schema', '');
  setSchemaMessage('');
  updateSchemaResults();
});
byId('open').addEventListener('click', openFile);
reloadFileButton.addEventListener('click', reloadFile);
filePicker.addEventListener('cancel', () => { reselectRevision = null; });
filePicker.addEventListener('change', () => {
  const file = filePicker.files[0];
  const reselect = reselectRevision;
  reselectRevision = null;
  filePicker.value = '';
  if (!file || (reselect !== null && reselect !== importRevision)) return;
  if (reselect !== null && file.name !== fileName) {
    toast(`Choose ${fileName} to reload it, or use Open file for a different document.`);
    return;
  }
  readFile(file, reselect !== null);
});
byId('sample').addEventListener('click', () => {
  setSource(sampleText, 'sample.json');
  toast('Sample JSON loaded');
});
byId('clear').addEventListener('click', () => {
  setSource('', 'document.json');
  input.focus();
});
byId('format').addEventListener('click', () => reformat(false));
byId('minify').addEventListener('click', () => reformat(true));
byId('copy').addEventListener('click', copyOutput);
byId('download').addEventListener('click', downloadOutput);
byId('theme').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
byId('install').addEventListener('click', install);
byId('shortcuts').addEventListener('click', showShortcuts);
byId('footer-shortcuts').addEventListener('click', showShortcuts);
byId('dialog-close').addEventListener('click', () => dialog.close());
input.addEventListener('input', () => {
  importRevision++;
  edited = true;
  update();
});
input.addEventListener('scroll', syncScroll);
input.addEventListener('select', syncActiveLine);
input.addEventListener('pointerup', () => requestAnimationFrame(() => {
  if (document.activeElement === input) revealEditorNode();
}));
input.addEventListener('keyup', (event) => {
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)
    || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')) revealEditorNode();
});
if ('ResizeObserver' in window) {
  new ResizeObserver(() => {
    byId('line-numbers').style.paddingBottom = `${input.offsetHeight - input.clientHeight}px`;
    syncScroll();
  }).observe(input);
}
search.addEventListener('input', () => {
  revealed.clear();
  editorPath.clear();
  renderOutput();
  output.scrollTop = 0;
});
treeTab.addEventListener('click', () => useMode('tree'));
rawTab.addEventListener('click', () => useMode('raw'));
for (const tab of [treeTab, rawTab]) {
  tab.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' || (event.key !== 'End' && mode === 'raw') ? 'tree' : 'raw';
    useMode(next);
    (next === 'tree' ? treeTab : rawTab).focus();
  });
}
byId('expand').addEventListener('click', () => {
  expanded = new Set(Array.from(walkTree(model.root)).filter((node) => node.children?.length).map((node) => node.id));
  renderOutput();
});
byId('collapse').addEventListener('click', () => {
  expanded.clear();
  renderOutput();
  output.scrollTop = 0;
});
output.addEventListener('click', (event) => {
  const reveal = event.target.closest('[data-reveal]');
  if (reveal) {
    const id = Number(reveal.dataset.reveal);
    if (revealed.has(id)) revealed.delete(id);
    else revealed.add(id);
    renderOutput();
    output.querySelector(`[data-reveal="${id}"]`)?.focus({ preventScroll: true });
    return;
  }
  const hit = event.target.closest('[data-offset]');
  if (hit) {
    if (hit.dataset.treeId !== undefined) markActiveNode(Number(hit.dataset.treeId));
    jumpToSource(hit);
    return;
  }
  const toggle = event.target.closest('[data-node]');
  if (!toggle || search.value.trim()) return;
  const id = Number(toggle.dataset.node);
  if (expanded.has(id)) expanded.delete(id);
  else expanded.add(id);
  renderOutput();
  output.querySelector(`[data-node="${id}"]`)?.focus({ preventScroll: true });
});

document.addEventListener('keydown', (event) => {
  if (dialog.open || schemaDialog.open) return;
  const shortcut = event.ctrlKey || event.metaKey;
  const isTyping = event.target.matches('input, textarea, [contenteditable="true"]');
  if (shortcut && !event.altKey && event.key.toLowerCase() === 'o') {
    event.preventDefault();
    openFile();
  } else if (shortcut && !event.altKey && event.key === 'Enter') {
    event.preventDefault();
    reformat(false);
  } else if (!shortcut && !event.altKey && !isTyping && event.key === '/' && !search.disabled) {
    event.preventDefault();
    search.focus();
  } else if (!shortcut && !event.altKey && !isTyping && event.key === '?') {
    showShortcuts();
  } else if (event.key === 'Escape' && event.target === search && search.value) {
    search.value = '';
    renderOutput();
  }
});

let dragDepth = 0;
const dropOverlay = byId('drop-overlay');
document.addEventListener('dragenter', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  dragDepth++;
  if (!schemaDialog.open) dropOverlay.hidden = false;
});
document.addEventListener('dragover', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
document.addEventListener('dragleave', () => {
  if (dragDepth > 0) dragDepth--;
  if (dragDepth === 0) dropOverlay.hidden = true;
});
document.addEventListener('drop', (event) => {
  const file = event.dataTransfer.files[0];
  if (!file) return;
  event.preventDefault();
  dragDepth = 0;
  dropOverlay.hidden = true;
  if (schemaDialog.open) readSchemaFile(file);
  else readFile(file);
});

setTheme(storage('json-studio-theme') === 'light' ? 'light' : 'dark');
if (location.protocol === 'file:' || window.matchMedia('(display-mode: standalone)').matches || navigator.standalone) {
  byId('install').hidden = true;
}
async function restoreWorkspace() {
  const revision = importRevision;
  const restarted = restoreRestartState();
  const saved = await getSavedDocument();
  const savedSchema = restarted?.schema ?? storage('json-studio-schema');
  if (savedSchema && !schemaValidator) {
    try {
      schemaValidator = compileSchema(savedSchema);
      activeSchemaSource = savedSchema;
    } catch (error) {
      setSchemaMessage(error.message);
    }
  }
  if (revision !== importRevision) return;
  byId('schema-input').value = restarted?.schemaDraft ?? savedSchema ?? '';
  const source = restarted?.source ?? saved?.source ?? storage('json-studio-source');
  const name = restarted?.fileName ?? saved?.fileName ?? storage('json-studio-filename');
  setSource(
    source ?? sampleText,
    name ?? (source == null ? 'sample.json' : 'document.json'),
    restarted?.format ?? saved?.format ?? storage('json-studio-format') ?? 'auto',
    {
      loadedFile: restarted?.loadedFile ?? saved?.loadedFile ?? Boolean(name && name !== 'sample.json' && name !== 'document.json'),
      fileHandle: name === saved?.fileName ? saved?.fileHandle : null,
      edited: restarted?.edited ?? saved?.edited,
    },
  );
  if (!restarted) return;
  storage('json-studio-schema', activeSchemaSource);
  input.setSelectionRange(restarted.selectionStart, restarted.selectionEnd);
  search.value = restarted.search;
  expression = restarted.expression;
  queryInput.value = restarted.queryDraft;
  queryPanel.hidden = !restarted.queryOpen;
  byId('query-toggle').setAttribute('aria-expanded', String(restarted.queryOpen));
  if (restarted.queryOpen) updateExamples();
  evaluateQuery();
  useMode(restarted.mode === 'raw' ? 'raw' : 'tree');
}
const workspaceReady = restoreWorkspace();
window.launchQueue?.setConsumer(async ({ files = [] }) => {
  await workspaceReady;
  readFile(files[0]);
});
setupUpdates(() => ({
  source: input.value,
  fileName,
  loadedFile,
  edited,
  format: formatControl.value,
  selectionStart: input.selectionStart,
  selectionEnd: input.selectionEnd,
  schema: activeSchemaSource,
  schemaDraft: byId('schema-input').value,
  search: search.value,
  expression,
  queryDraft: queryInput.value,
  queryOpen: !queryPanel.hidden,
  mode,
})).catch((error) => console.warn('Offline setup failed:', error));
