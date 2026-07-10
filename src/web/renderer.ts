type AttributeMap = Record<string, string>;

type Snapshot = {
  runId: string;
  seq: number;
  document: {
    url: string;
    title: string;
    doctype: string;
    head: string;
    body: string;
    htmlAttrs: AttributeMap;
    bodyAttrs: AttributeMap;
    hash: string;
  };
  viewport: {
    width: number;
    height: number;
    deviceScaleFactor?: number;
    scrollX?: number;
    scrollY?: number;
  };
  fidelity: unknown;
  adoptedStyles?: Array<{ hostId: string; css: string; sheetCount: number }>;
};

type Patch = {
  runId: string;
  seq: number;
  previousSeq: number;
  operations: unknown[];
};

type MirrorAction = {
  targetId: string;
  kind: 'click' | 'input' | 'change' | 'key' | 'scroll';
  value?: string;
  checked?: boolean;
  key?: string;
  x?: number;
  y?: number;
  tag?: string;
  role?: string;
  label?: string;
};

type MirrorInteractionMode = 'observer' | 'interactive';

type SemanticSummary = {
  runId: string;
  seq: number;
  url: string;
  title: string;
  headings: Array<{ targetId?: string; level: number; text: string }>;
  landmarks: Array<{ targetId?: string; role: string; label: string }>;
  controls: Array<{
    targetId?: string;
    tag: string;
    kind: string;
    role?: string;
    label: string;
    disabled: boolean;
    checked?: boolean;
  }>;
  links: Array<{ targetId?: string; text: string; href: string }>;
  forms: Array<{ targetId?: string; label: string; controls: number }>;
  counts: { headings: number; landmarks: number; controls: number; links: number; forms: number };
  render: {
    elements: number;
    visibleElements: number;
    styleSheets: number;
    pendingStyleLinks: number;
    resourceEntries: number;
    imageEntries: number;
    scrollWidth: number;
    scrollHeight: number;
    bodyDisplay: string;
    bodyVisibility: string;
    bodyOpacity: string;
    bodyColor: string;
    bodyBackground: string;
    viewportVisibleElements: number;
    firstPainted: Array<{ tag: string; text: string; rect: [number, number, number, number]; color: string; background: string }>;
  };
};

const PARENT_CHANNEL = 'unchained-mirror';
const RENDERER_CHANNEL = 'unchained-mirror-renderer';
const TARGET_ATTRIBUTES = ['data-ucm-id', 'data-mirror-id', 'data-unchained-id', 'data-uc-id', 'data-node-id'] as const;
const DOCUMENT_TARGET_ID = 'document';
const MAX_VALUE_LENGTH = 2048;
const MAX_LABEL_LENGTH = 240;
const MAX_ATTRIBUTE_LENGTH = 32_768;
const MAX_SUMMARY_ITEMS = 80;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const FORBIDDEN_TAGS = new Set([
  'script',
  'noscript',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'portal',
  'base',
  'meta'
]);
const FORBIDDEN_ATTRIBUTES = new Set([
  'action',
  'autofocus',
  'autoplay',
  'commandfor',
  'data-mirror-sensitive',
  'data-mirror-was-disabled',
  'formaction',
  'formmethod',
  'formtarget',
  'http-equiv',
  'is',
  'nonce',
  'ping',
  'popover',
  'popovertarget',
  'srcdoc'
]);
const URL_ATTRIBUTES = new Set(['href', 'src', 'poster', 'cite', 'background', 'xlink:href']);
const SENSITIVE_INPUT_TYPES = new Set(['file', 'hidden', 'password']);
const SENSITIVE_AUTOCOMPLETE = /^(?:cc-.+|current-password|new-password|one-time-code|webauthn)$/i;
const SENSITIVE_DESCRIPTOR = /(?:cardnumber|creditcard|securitycode|onetimecode|verificationcode|passcode|cvc|cvv|csc|otp)/i;
const LANDMARK_ROLES = new Set(['banner', 'complementary', 'contentinfo', 'form', 'main', 'navigation', 'region', 'search']);

const nonce = window.name;
const mirrorRoot = document.body;
let currentRunId: string | null = null;
let currentSeq: number | null = null;
let sourceUrl = '';
let sourceTitle = '';
let targetIndex = new Map<string, Element>();
let sourceHeadNodes: HTMLElement[] = [];
let sourceAdoptedHeadNodes: HTMLStyleElement[] = [];
let sourceHeadSignature = '';
let sourceHtmlAttributes = new Set<string>();
let sourceBodyAttributes = new Set<string>();
let suppressScrollUntil = 0;
let scrollFrame = 0;
let pendingScrollTarget: EventTarget | null = null;
let interactionMode: MirrorInteractionMode = 'observer';

class ResyncError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSafeSequence(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isAttributeMap(value: unknown): value is AttributeMap {
  return isRecord(value) && Object.values(value).every((item) => typeof item === 'string');
}

function isAdoptedStyles(value: unknown): value is NonNullable<Snapshot['adoptedStyles']> | undefined {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > 10_000) return false;
  let totalCss = 0;
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.hostId !== 'string' || !entry.hostId || entry.hostId.length > 512 ||
        typeof entry.css !== 'string' || !Number.isSafeInteger(entry.sheetCount) ||
        Number(entry.sheetCount) < 1 || Number(entry.sheetCount) > 10_000) {
      return false;
    }
    totalCss += entry.css.length;
    if (totalCss > 512 * 1024) return false;
  }
  return true;
}

function isSnapshot(value: unknown): value is Snapshot {
  if (!isRecord(value) || typeof value.runId !== 'string' || !value.runId || !isSafeSequence(value.seq)) return false;
  if (!isRecord(value.document) || !isRecord(value.viewport)) return false;
  const sourceDocument = value.document;
  return (
    typeof sourceDocument.url === 'string' &&
    typeof sourceDocument.title === 'string' &&
    typeof sourceDocument.doctype === 'string' &&
    typeof sourceDocument.head === 'string' &&
    typeof sourceDocument.body === 'string' &&
    isAttributeMap(sourceDocument.htmlAttrs) &&
    isAttributeMap(sourceDocument.bodyAttrs) &&
    typeof sourceDocument.hash === 'string' &&
    isAdoptedStyles(value.adoptedStyles) &&
    typeof value.viewport.width === 'number' &&
    typeof value.viewport.height === 'number'
  );
}

function isPatch(value: unknown): value is Patch {
  return (
    isRecord(value) &&
    typeof value.runId === 'string' &&
    Boolean(value.runId) &&
    isSafeSequence(value.seq) &&
    isSafeSequence(value.previousSeq) &&
    Array.isArray(value.operations)
  );
}

function post(kind: 'ready' | 'semantic' | 'action' | 'resync', payload: Record<string, unknown> = {}) {
  if (!NONCE_PATTERN.test(nonce)) return;
  window.parent.postMessage({ channel: RENDERER_CHANNEL, nonce, kind, ...payload }, '*');
}

function requestResync(reason: string) {
  post('resync', { reason: reason.slice(0, 160) });
}

function capText(value: string, limit: number) {
  return value.replace(/\s+/g, ' ').trim().slice(0, limit);
}

function safeBaseUrl(value: string) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
  } catch {
    // Invalid and non-network source URLs deliberately receive an inert base.
  }
  return 'https://invalid.invalid/';
}

function sanitizeUrl(value: string, attributeName: string, tagName: string, baseUrl: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('#')) return trimmed.slice(0, MAX_ATTRIBUTE_LENGTH);

  const compact = trimmed.replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
  if (compact.startsWith('javascript:') || compact.startsWith('vbscript:')) return null;
  if (compact.startsWith('data:')) {
    if (
      (attributeName === 'src' || attributeName === 'poster') &&
      /^(?:data:image\/(?:avif|gif|jpeg|png|webp)|data:(?:audio|video)\/)/i.test(compact)
    ) {
      return trimmed.slice(0, MAX_ATTRIBUTE_LENGTH);
    }
    return null;
  }

  try {
    const parsed = new URL(trimmed, baseUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'blob:') return parsed.href;
    if (attributeName.endsWith('href') && (parsed.protocol === 'mailto:' || parsed.protocol === 'tel:')) return parsed.href;
  } catch {
    return null;
  }

  if (tagName === 'use' && trimmed.startsWith('#')) return trimmed;
  return null;
}

function sanitizeSrcset(value: string, baseUrl: string) {
  const candidates = value.split(',').flatMap((candidate) => {
    const match = candidate.trim().match(/^(\S+)(\s+.+)?$/);
    if (!match) return [];
    const url = sanitizeUrl(match[1], 'src', 'img', baseUrl);
    return url ? [`${url}${match[2] ?? ''}`] : [];
  });
  return candidates.length > 0 ? candidates.join(', ') : null;
}

function sanitizeCssText(value: string) {
  return value
    .replace(/expression\s*\(/gi, 'blocked(')
    .replace(/(?:^|[;{])\s*(?:behavior|-moz-binding)\s*:[^;}]*[;}]/gi, '')
    .replace(/url\s*\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)/gi, (token) => {
      const compact = token.replace(/[\s'"\\]+/g, '').toLowerCase();
      return compact.includes('javascript:') || compact.includes('vbscript:') ? 'url("")' : token;
    })
    .replace(/@import\s+(?:url\s*\()?\s*["']?\s*(?:javascript|vbscript)\s*:[^;]+;?/gi, '');
}

function sanitizeStyleAttribute(value: string) {
  const probe = document.createElement('span');
  probe.style.cssText = sanitizeCssText(value);
  for (const property of Array.from(probe.style)) {
    const propertyValue = probe.style.getPropertyValue(property);
    const compact = `${property}:${propertyValue}`.replace(/[\s'"\\]+/g, '').toLowerCase();
    if (compact.includes('javascript:') || compact.includes('vbscript:') || compact.includes('expression(')) {
      probe.style.removeProperty(property);
    }
  }
  return probe.style.cssText.slice(0, MAX_ATTRIBUTE_LENGTH);
}

function validAttributeName(name: string) {
  return /^[A-Za-z_:][A-Za-z0-9_.:-]*$/.test(name);
}

function sanitizeAttribute(element: Element, name: string, value: string, baseUrl: string): string | null {
  const lowerName = name.toLowerCase();
  if (!validAttributeName(name) || lowerName.startsWith('on') || FORBIDDEN_ATTRIBUTES.has(lowerName)) return null;
  if (lowerName === 'style') return sanitizeStyleAttribute(value);
  if (lowerName === 'srcset' || lowerName === 'imagesrcset') return sanitizeSrcset(value, baseUrl);
  if (URL_ATTRIBUTES.has(lowerName)) return sanitizeUrl(value, lowerName, element.localName, baseUrl);
  if (lowerName === 'value' && element.matches('input, select, textarea')) return value.slice(0, MAX_VALUE_LENGTH);
  return value.slice(0, MAX_ATTRIBUTE_LENGTH);
}

function isSensitiveControl(element: Element) {
  if (element instanceof HTMLInputElement && SENSITIVE_INPUT_TYPES.has(element.type.toLowerCase())) return true;
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
    const autocomplete = element.getAttribute('autocomplete') || '';
    const descriptor = [
      element.getAttribute('type'), element.getAttribute('name'), element.id,
      autocomplete, element.getAttribute('placeholder'), element.getAttribute('aria-label'),
      element.getAttribute('inputmode')
    ].filter(Boolean).join('').toLowerCase().replace(/[^a-z0-9]/g, '');
    return SENSITIVE_AUTOCOMPLETE.test(autocomplete) || SENSITIVE_DESCRIPTOR.test(descriptor);
  }
  return false;
}

function protectSensitiveControl(element: Element) {
  if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) return;
  const wasProtected = element.hasAttribute('data-mirror-sensitive');
  if (!isSensitiveControl(element)) {
    if (wasProtected) {
      if (element.getAttribute('data-mirror-was-disabled') === 'false') element.removeAttribute('disabled');
      element.removeAttribute('data-mirror-sensitive');
      element.removeAttribute('data-mirror-was-disabled');
    }
    return;
  }

  if (!wasProtected) element.setAttribute('data-mirror-was-disabled', String(element.disabled));
  element.setAttribute('data-mirror-sensitive', '');
  element.value = '';
  element.removeAttribute('value');
  element.disabled = true;
}

function sanitizeElement(element: Element, baseUrl: string) {
  for (const attribute of Array.from(element.attributes)) {
    const sanitized = sanitizeAttribute(element, attribute.name, attribute.value, baseUrl);
    if (sanitized === null || sanitized === '') {
      if (sanitized === null || attribute.value !== '') element.removeAttribute(attribute.name);
    } else if (sanitized !== attribute.value) {
      element.setAttribute(attribute.name, sanitized);
    }
  }
  protectSensitiveControl(element);
}

function sanitizeTree(root: ParentNode, baseUrl: string) {
  for (const element of Array.from(root.querySelectorAll('*'))) {
    if (FORBIDDEN_TAGS.has(element.localName)) {
      element.remove();
      continue;
    }
    if (element.localName === 'link' && !(element.getAttribute('rel') || '').toLowerCase().split(/\s+/).includes('stylesheet')) {
      element.remove();
      continue;
    }
    if (element.localName === 'template' && element.getAttribute('shadowrootmode') !== 'open') {
      element.remove();
      continue;
    }
    sanitizeElement(element, baseUrl);
    if (element.localName === 'style') element.textContent = sanitizeCssText(element.textContent || '');
  }
}

function prepareBody(body: string, baseUrl: string) {
  const parsed = new DOMParser().parseFromString(
    `<!doctype html><html><head></head><body>${body}</body></html>`,
    'text/html'
  );
  sanitizeTree(parsed.body, baseUrl);
  const fragment = document.createDocumentFragment();
  for (const child of Array.from(parsed.body.childNodes)) fragment.append(document.importNode(child, true));
  return fragment;
}

function prepareReplacement(html: string, baseUrl: string, target: Element) {
  const range = document.createRange();
  range.selectNode(target);
  const fragment = range.createContextualFragment(html);
  sanitizeTree(fragment, baseUrl);
  return fragment;
}

function installHead(head: string, baseUrl: string) {
  const parsed = new DOMParser().parseFromString(
    `<!doctype html><html><head>${head}</head><body></body></html>`,
    'text/html'
  );
  const styleSources = Array.from(parsed.head.querySelectorAll('style'));
  const linkSources = Array.from(parsed.head.querySelectorAll('link')).flatMap((sourceLink) => {
    const rel = new Set((sourceLink.getAttribute('rel') ?? '').toLowerCase().split(/\s+/));
    if (!rel.has('stylesheet')) return [];
    const href = sanitizeUrl(sourceLink.getAttribute('href') ?? '', 'href', 'link', baseUrl);
    if (!href || (!href.startsWith('https:') && !href.startsWith('http:'))) return [];
    return [{ sourceLink, href }];
  });
  const signature = JSON.stringify([
    styleSources.map((style) => [style.getAttribute('media') || '', style.textContent || '']),
    linkSources.map(({ sourceLink, href }) => [sourceLink.getAttribute('media') || '', href])
  ]);
  if (signature === sourceHeadSignature) return;
  const nextHeadNodes: HTMLElement[] = [];

  for (const sourceStyle of styleSources) {
    const style = document.createElement('style');
    style.dataset.mirrorSourceHead = '';
    style.textContent = sanitizeCssText(sourceStyle.textContent ?? '');
    const media = sourceStyle.getAttribute('media');
    if (media) style.media = media.slice(0, 512);
    nextHeadNodes.push(style);
  }

  for (const { sourceLink, href } of linkSources) {
    const link = document.createElement('link');
    link.dataset.mirrorSourceHead = '';
    link.rel = 'stylesheet';
    link.href = href;
    link.referrerPolicy = 'no-referrer';
    const media = sourceLink.getAttribute('media');
    if (media) link.media = media.slice(0, 512);
    nextHeadNodes.push(link);
  }

  for (const node of sourceHeadNodes) node.remove();
  sourceHeadNodes = nextHeadNodes;
  sourceHeadSignature = signature;
  document.head.append(...sourceHeadNodes);
}

function applySourceAttributes(
  element: HTMLElement,
  attributes: AttributeMap,
  previousNames: Set<string>,
  baseUrl: string
) {
  for (const name of previousNames) element.removeAttribute(name);
  previousNames.clear();

  for (const [name, value] of Object.entries(attributes)) {
    const sanitized = sanitizeAttribute(element, name, value, baseUrl);
    if (sanitized === null) continue;
    try {
      element.setAttribute(name, sanitized);
      previousNames.add(name);
    } catch {
      // Invalid source attribute names are ignored rather than weakening the boundary.
    }
  }
}

function ownTargetId(element: Element): string | undefined {
  for (const attribute of TARGET_ATTRIBUTES) {
    const value = element.getAttribute(attribute)?.trim();
    if (value) return value.slice(0, 512);
  }
  return undefined;
}

function mirrorElements(root: ParentNode): Element[] {
  const out: Element[] = [];
  const stack = Array.from(root.children || []).reverse();
  while (stack.length) {
    const element = stack.pop()!;
    out.push(element);
    const children = Array.from(element.children).reverse();
    stack.push(...children);
    if (element.shadowRoot) stack.push(...Array.from(element.shadowRoot.children).reverse());
  }
  return out;
}

function hydrateShadowRoots(root: ParentNode) {
  let templates = Array.from(root.querySelectorAll('template[shadowrootmode="open"]'));
  while (templates.length) {
    for (const template of templates) {
      const host = template.parentElement;
      if (!host || host.shadowRoot) {
        template.remove();
        continue;
      }
      if (!(template instanceof HTMLTemplateElement)) continue;
      try {
        const shadow = host.attachShadow({ mode: 'open' });
        shadow.append(template.content.cloneNode(true));
        template.remove();
      } catch {
        template.remove();
      }
    }
    templates = mirrorElements(root).flatMap((element) => element.shadowRoot
      ? Array.from(element.shadowRoot.querySelectorAll('template[shadowrootmode="open"]'))
      : []);
  }
}

function rebuildTargetIndex() {
  if (!mirrorRoot) throw new ResyncError('missing-render-root');
  const nextIndex = new Map<string, Element>();
  for (const element of [document.documentElement, document.body, ...mirrorElements(mirrorRoot)]) {
    const ids = new Set<string>();
    for (const attribute of TARGET_ATTRIBUTES) {
      const value = element.getAttribute(attribute)?.trim();
      if (value) ids.add(value);
    }
    for (const targetId of ids) {
      const existing = nextIndex.get(targetId);
      if (existing && existing !== element) throw new ResyncError(`duplicate-target:${targetId}`);
      nextIndex.set(targetId, element);
    }
  }
  targetIndex = nextIndex;
}

function requireTarget(value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 512) throw new ResyncError('invalid-target-id');
  const target = targetIndex.get(value);
  if (!target) throw new ResyncError(`unknown-target:${value}`);
  return target;
}

function operationKind(operation: Record<string, unknown>) {
  const value = operation.op ?? operation.kind ?? operation.type;
  return typeof value === 'string' ? value : '';
}

function finiteCoordinate(value: unknown, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(-10_000_000, Math.min(10_000_000, value)) : fallback;
}

function applyAttributesOperation(target: Element, operation: Record<string, unknown>) {
  const values = isRecord(operation.attributes)
    ? operation.attributes
    : isRecord(operation.attrs)
      ? operation.attrs
      : typeof operation.name === 'string'
        ? { [operation.name]: operation.value }
        : null;
  if (!values) throw new ResyncError('invalid-attributes-operation');

  const retained = new Set(Object.keys(values));
  for (const attribute of Array.from(target.attributes)) {
    if (attribute.name === 'data-ucm-id' || attribute.name.startsWith('data-mirror-')) continue;
    if (!retained.has(attribute.name)) target.removeAttribute(attribute.name);
  }

  for (const [name, value] of Object.entries(values)) {
    if (value === null || value === undefined) {
      target.removeAttribute(name);
      continue;
    }
    if (typeof value !== 'string') throw new ResyncError('invalid-attribute-value');
    const sanitized = sanitizeAttribute(target, name, value, safeBaseUrl(sourceUrl));
    if (sanitized === null) target.removeAttribute(name);
    else target.setAttribute(name, sanitized);
  }
  protectSensitiveControl(target);
  rebuildTargetIndex();
}

function applyStateOperation(target: Element, operation: Record<string, unknown>) {
  const state = isRecord(operation.state) ? operation.state : operation;
  if ((target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) && isSensitiveControl(target)) {
    protectSensitiveControl(target);
    return;
  }

  if (typeof state.value === 'string') {
    const value = state.value.slice(0, MAX_VALUE_LENGTH);
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
      target.value = value;
    }
  }
  if (typeof state.checked === 'boolean' && target instanceof HTMLInputElement) target.checked = state.checked;
  if (typeof state.selectedIndex === 'number' && Number.isInteger(state.selectedIndex) && target instanceof HTMLSelectElement) {
    target.selectedIndex = Math.max(-1, Math.min(target.options.length - 1, state.selectedIndex));
  }
  if (typeof state.open === 'boolean' && target instanceof HTMLDetailsElement) target.open = state.open;
}

function applyOperation(value: unknown) {
  if (!isRecord(value)) throw new ResyncError('invalid-operation');
  const kind = operationKind(value);

  if (kind === 'scroll') {
    const x = finiteCoordinate(value.x ?? value.left);
    const y = finiteCoordinate(value.y ?? value.top);
    suppressScrollUntil = performance.now() + 150;
    if (value.targetId === undefined || value.targetId === null || value.targetId === DOCUMENT_TARGET_ID) {
      window.scrollTo({ left: x, top: y, behavior: 'auto' });
    } else {
      const target = requireTarget(value.targetId);
      target.scrollTo({ left: x, top: y, behavior: 'auto' });
    }
    return;
  }

  const target = requireTarget(value.targetId);
  if (kind === 'attributes') {
    applyAttributesOperation(target, value);
    return;
  }
  if (kind === 'text') {
    const text = typeof value.text === 'string' ? value.text : value.value;
    if (typeof text !== 'string') throw new ResyncError('invalid-text-operation');
    target.textContent = text;
    rebuildTargetIndex();
    return;
  }
  if (kind === 'replace') {
    const html = typeof value.html === 'string' ? value.html : value.value;
    if (typeof html !== 'string') throw new ResyncError('invalid-replace-operation');
    target.replaceWith(prepareReplacement(html, safeBaseUrl(sourceUrl), target));
    hydrateShadowRoots(mirrorRoot);
    rebuildTargetIndex();
    return;
  }
  if (kind === 'remove') {
    target.remove();
    rebuildTargetIndex();
    return;
  }
  if (kind === 'state') {
    applyStateOperation(target, value);
    return;
  }
  throw new ResyncError(`unknown-operation:${kind || 'missing'}`);
}

function visibleText(element: Element, limit = MAX_LABEL_LENGTH) {
  const text = element instanceof HTMLElement ? element.innerText : element.textContent ?? '';
  return capText(text, limit);
}

function elementLabel(element: Element) {
  const ariaLabel = element.getAttribute('aria-label');
  if (ariaLabel) return capText(ariaLabel, MAX_LABEL_LENGTH);

  const labelledBy = element.getAttribute('aria-labelledby');
  if (labelledBy && mirrorRoot) {
    const text = labelledBy
      .split(/\s+/)
      .flatMap((id) => {
        const label = document.getElementById(id);
        return label && mirrorRoot.contains(label) ? [visibleText(label)] : [];
      })
      .join(' ');
    if (text) return capText(text, MAX_LABEL_LENGTH);
  }

  if (element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement) {
    const labels = Array.from(element.labels ?? []).map((label) => visibleText(label)).join(' ');
    if (labels) return capText(labels, MAX_LABEL_LENGTH);
    if ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && element.placeholder) {
      return capText(element.placeholder, MAX_LABEL_LENGTH);
    }
  }

  return capText(
    visibleText(element) ||
      element.getAttribute('alt') ||
      element.getAttribute('title') ||
      element.getAttribute('name') ||
      '',
    MAX_LABEL_LENGTH
  );
}

function nativeRole(element: Element) {
  const explicit = element.getAttribute('role')?.trim();
  if (explicit) return explicit.split(/\s+/)[0];
  if (element.localName === 'nav') return 'navigation';
  if (element.localName === 'main') return 'main';
  if (element.localName === 'aside') return 'complementary';
  if (element.localName === 'header') return 'banner';
  if (element.localName === 'footer') return 'contentinfo';
  if (element.localName === 'form') return 'form';
  return undefined;
}

function deriveSemanticSummary(): SemanticSummary {
  if (!mirrorRoot || currentRunId === null || currentSeq === null) throw new ResyncError('semantic-without-snapshot');

  const headingElements = Array.from(mirrorRoot.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]'));
  const landmarkElements = Array.from(
    mirrorRoot.querySelectorAll('header, nav, main, aside, footer, form, [role="banner"], [role="complementary"], [role="contentinfo"], [role="main"], [role="navigation"], [role="region"], [role="search"]')
  ).filter((element, index, all) => all.indexOf(element) === index && LANDMARK_ROLES.has(nativeRole(element) ?? ''));
  const controlElements = Array.from(
    mirrorRoot.querySelectorAll('button, input:not([type="hidden"]), select, textarea, [contenteditable="true"], [role="button"], [role="checkbox"], [role="combobox"], [role="link"], [role="menuitem"], [role="radio"], [role="slider"], [role="switch"], [role="textbox"]')
  ).filter((element, index, all) => all.indexOf(element) === index);
  const linkElements = Array.from(mirrorRoot.querySelectorAll('a[href], area[href]'));
  const formElements = Array.from(mirrorRoot.querySelectorAll('form'));
  const renderedElements = mirrorElements(mirrorRoot);
  const paintedElements = renderedElements.filter((element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
  });
  const bodyStyle = getComputedStyle(document.body);
  const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];

  return {
    runId: currentRunId,
    seq: currentSeq,
    url: sourceUrl,
    title: sourceTitle,
    headings: headingElements.slice(0, MAX_SUMMARY_ITEMS).map((element) => ({
      ...(ownTargetId(element) ? { targetId: ownTargetId(element) } : {}),
      level: element.localName.match(/^h[1-6]$/) ? Number(element.localName[1]) : Number(element.getAttribute('aria-level')) || 2,
      text: visibleText(element)
    })),
    landmarks: landmarkElements.slice(0, MAX_SUMMARY_ITEMS).map((element) => ({
      ...(ownTargetId(element) ? { targetId: ownTargetId(element) } : {}),
      role: nativeRole(element) ?? 'region',
      label: elementLabel(element)
    })),
    controls: controlElements.slice(0, MAX_SUMMARY_ITEMS).map((element) => {
      const input = element instanceof HTMLInputElement ? element : null;
      const role = nativeRole(element);
      return {
        ...(ownTargetId(element) ? { targetId: ownTargetId(element) } : {}),
        tag: element.localName,
        kind: input?.type || role || element.localName,
        ...(role ? { role } : {}),
        label: elementLabel(element),
        disabled:
          (element instanceof HTMLButtonElement ||
            element instanceof HTMLInputElement ||
            element instanceof HTMLSelectElement ||
            element instanceof HTMLTextAreaElement) &&
          element.disabled,
        ...(input && (input.type === 'checkbox' || input.type === 'radio') ? { checked: input.checked } : {})
      };
    }),
    links: linkElements.slice(0, MAX_SUMMARY_ITEMS).map((element) => ({
      ...(ownTargetId(element) ? { targetId: ownTargetId(element) } : {}),
      text: elementLabel(element),
      href: (element.getAttribute('href') ?? '').slice(0, MAX_ATTRIBUTE_LENGTH)
    })),
    forms: formElements.slice(0, MAX_SUMMARY_ITEMS).map((element) => ({
      ...(ownTargetId(element) ? { targetId: ownTargetId(element) } : {}),
      label: elementLabel(element),
      controls: element.querySelectorAll('button, input, select, textarea').length
    })),
    counts: {
      headings: headingElements.length,
      landmarks: landmarkElements.length,
      controls: controlElements.length,
      links: linkElements.length,
      forms: formElements.length
    },
    render: {
      elements: renderedElements.length,
      visibleElements: paintedElements.length,
      styleSheets: document.styleSheets.length,
      pendingStyleLinks: Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"]')).filter((link) => !link.sheet).length,
      resourceEntries: resources.length,
      imageEntries: resources.filter((entry) => entry.initiatorType === 'img').length,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
      bodyDisplay: bodyStyle.display,
      bodyVisibility: bodyStyle.visibility,
      bodyOpacity: bodyStyle.opacity,
      bodyColor: bodyStyle.color,
      bodyBackground: bodyStyle.backgroundColor,
      viewportVisibleElements: paintedElements.filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth;
      }).length,
      firstPainted: paintedElements.slice(0, 12).map((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          tag: element.localName,
          text: capText(element.textContent || '', 48),
          rect: [Math.round(rect.x), Math.round(rect.y), Math.round(rect.width), Math.round(rect.height)],
          color: style.color,
          background: style.backgroundColor
        };
      })
    }
  };
}

function postSemantic() {
  try {
    post('semantic', { summary: deriveSemanticSummary() });
  } catch (error) {
    requestResync(error instanceof Error ? error.message : 'semantic-failed');
  }
}

function applyAdoptedStyles(adoptedStyles: Snapshot['adoptedStyles']) {
  for (const style of sourceAdoptedHeadNodes) style.remove();
  sourceAdoptedHeadNodes = [];
  if (!adoptedStyles?.length) return;
  for (const entry of adoptedStyles) {
    if (!entry.hostId || !entry.css) continue;
    const style = document.createElement('style');
    style.dataset.mirrorAdopted = entry.hostId;
    style.textContent = sanitizeCssText(entry.css);
    if (entry.hostId === 'document') {
      document.head.append(style);
      sourceAdoptedHeadNodes.push(style);
      continue;
    }
    const host = targetIndex.get(entry.hostId);
    if (!host || !host.shadowRoot) continue;
    host.shadowRoot.append(style);
  }
}

function renderSnapshot(snapshot: Snapshot) {
  if (!mirrorRoot) throw new ResyncError('missing-render-root');
  const baseUrl = safeBaseUrl(snapshot.document.url);
  sourceUrl = snapshot.document.url;
  sourceTitle = snapshot.document.title;
  const fragment = prepareBody(snapshot.document.body, baseUrl);

  installHead(snapshot.document.head, baseUrl);
  applySourceAttributes(document.documentElement, snapshot.document.htmlAttrs, sourceHtmlAttributes, baseUrl);
  applySourceAttributes(document.body, snapshot.document.bodyAttrs, sourceBodyAttributes, baseUrl);
  mirrorRoot.replaceChildren(fragment);
  hydrateShadowRoots(mirrorRoot);
  rebuildTargetIndex();
  applyAdoptedStyles(snapshot.adoptedStyles);

  document.title = sourceTitle || 'Unchained semantic mirror renderer';
  currentRunId = snapshot.runId;
  currentSeq = snapshot.seq;
  postSemantic();

  const scrollX = finiteCoordinate(snapshot.viewport.scrollX);
  const scrollY = finiteCoordinate(snapshot.viewport.scrollY);
  suppressScrollUntil = performance.now() + 150;
  requestAnimationFrame(() => window.scrollTo({ left: scrollX, top: scrollY, behavior: 'auto' }));
}

function applyPatch(patch: Patch) {
  if (currentRunId === null || currentSeq === null) throw new ResyncError('patch-before-snapshot');
  if (patch.runId !== currentRunId) throw new ResyncError('patch-run-mismatch');
  if (patch.seq <= currentSeq) return;
  if (patch.previousSeq !== currentSeq || patch.seq !== currentSeq + 1) {
    throw new ResyncError(`sequence-gap:${currentSeq}:${patch.previousSeq}:${patch.seq}`);
  }

  for (const operation of patch.operations) applyOperation(operation);
  currentSeq = patch.seq;
  postSemantic();
}

function closestIdentifiedElement(start: Element) {
  let current: Element | null = start;
  while (current && current !== mirrorRoot) {
    if (ownTargetId(current)) return current;
    current = current.parentElement;
  }
  return null;
}

function actionContext(eventTarget: EventTarget | null) {
  if (!mirrorRoot) return null;
  const origin = eventTarget instanceof Element ? eventTarget : eventTarget instanceof Node ? eventTarget.parentElement : null;
  if (!origin || !mirrorRoot.contains(origin)) return null;
  const interactive = origin.closest('a, area, button, input, select, textarea, [contenteditable="true"], [role]');
  const identified = interactive ? closestIdentifiedElement(interactive) : closestIdentifiedElement(origin);
  const targetId = identified ? ownTargetId(identified) : undefined;
  if (!targetId) return null;
  const element = interactive && mirrorRoot.contains(interactive) ? interactive : identified;
  if (!element) return null;
  return { element, targetId };
}

function controlValue(element: Element) {
  if (isSensitiveControl(element)) return undefined;
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
    return element.value.slice(0, MAX_VALUE_LENGTH);
  }
  if (element instanceof HTMLElement && element.isContentEditable) return (element.innerText ?? '').slice(0, MAX_VALUE_LENGTH);
  return undefined;
}

function checkedValue(element: Element) {
  return element instanceof HTMLInputElement && (element.type === 'checkbox' || element.type === 'radio')
    ? element.checked
    : undefined;
}

function emitAction(context: { element: Element; targetId: string }, action: Omit<MirrorAction, 'targetId' | 'tag' | 'role' | 'label'>) {
  if (interactionMode !== 'interactive') return;
  const role = nativeRole(context.element);
  post('action', {
    action: {
      targetId: context.targetId,
      ...action,
      tag: context.element.localName,
      ...(role ? { role } : {}),
      label: elementLabel(context.element)
    }
  });
}

function preventsNavigation(element: Element) {
  const anchor = element.closest('a[href], area[href]');
  if (anchor) return true;
  const button = element.closest('button, input');
  if (button instanceof HTMLButtonElement) return button.type === 'submit';
  if (button instanceof HTMLInputElement) return button.type === 'submit' || button.type === 'image';
  return false;
}

mirrorRoot?.addEventListener('click', (event) => {
  const eventTarget = event.composedPath()[0] || event.target;
  const origin = eventTarget instanceof Element ? eventTarget : null;
  if (interactionMode === 'observer') {
    if (origin?.closest('a, area, button, input, select, textarea, label, summary, [contenteditable="true"], [role]')) {
      event.preventDefault();
    }
    return;
  }
  if (origin && preventsNavigation(origin)) event.preventDefault();
  const context = actionContext(eventTarget);
  if (!context || isSensitiveControl(context.element)) return;
  emitAction(context, {
    kind: 'click',
    value: controlValue(context.element),
    checked: checkedValue(context.element),
    x: Math.round(event.clientX),
    y: Math.round(event.clientY)
  });
});

mirrorRoot?.addEventListener('auxclick', (event) => {
  if (event.target instanceof Element && event.target.closest('a[href], area[href]')) event.preventDefault();
});

mirrorRoot?.addEventListener('input', (event) => {
  if (interactionMode === 'observer') return;
  const context = actionContext(event.composedPath()[0] || event.target);
  if (!context || isSensitiveControl(context.element)) return;
  emitAction(context, { kind: 'input', value: controlValue(context.element), checked: checkedValue(context.element) });
});

mirrorRoot?.addEventListener('change', (event) => {
  if (interactionMode === 'observer') return;
  const context = actionContext(event.composedPath()[0] || event.target);
  if (!context || isSensitiveControl(context.element)) return;
  emitAction(context, { kind: 'change', value: controlValue(context.element), checked: checkedValue(context.element) });
});

mirrorRoot?.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  if (interactionMode === 'observer') return;
  const context = actionContext(event.composedPath()[0] || event.target);
  if (!context || isSensitiveControl(context.element)) return;
  emitAction(context, { kind: 'key', key: 'Enter', value: controlValue(context.element), checked: checkedValue(context.element) });
});

document.addEventListener('submit', (event) => event.preventDefault(), true);
document.addEventListener('beforeinput', (event) => {
  if (interactionMode === 'observer') event.preventDefault();
}, true);

document.addEventListener(
  'scroll',
  (event) => {
    if (performance.now() < suppressScrollUntil) return;
    if (interactionMode === 'observer') return;
    pendingScrollTarget = event.target;
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      const target = pendingScrollTarget;
      pendingScrollTarget = null;
      if (target instanceof Element) {
        const targetId = ownTargetId(target);
        if (!targetId) return;
        post('action', {
          action: {
            targetId,
            kind: 'scroll',
            x: Math.round(target.scrollLeft),
            y: Math.round(target.scrollTop),
            tag: target.localName,
            label: elementLabel(target)
          } satisfies MirrorAction
        });
        return;
      }
      post('action', {
        action: {
          targetId: ownTargetId(document.body) ?? ownTargetId(document.documentElement) ?? DOCUMENT_TARGET_ID,
          kind: 'scroll',
          x: Math.round(window.scrollX),
          y: Math.round(window.scrollY),
          tag: 'document',
          label: sourceTitle.slice(0, MAX_LABEL_LENGTH)
        } satisfies MirrorAction
      });
    });
  },
  true
);

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  if (event.source !== window.parent || !isRecord(event.data)) return;
  if (event.data.channel !== PARENT_CHANNEL || event.data.nonce !== nonce) return;

  try {
    if (event.data.kind === 'interaction-mode') {
      if (event.data.mode !== 'observer' && event.data.mode !== 'interactive') return;
      interactionMode = event.data.mode;
      return;
    }
    if (event.data.kind === 'snapshot') {
      if (!isSnapshot(event.data.snapshot)) throw new ResyncError('invalid-snapshot');
      renderSnapshot(event.data.snapshot);
      return;
    }
    if (event.data.kind === 'patch') {
      if (!isPatch(event.data.patch)) throw new ResyncError('invalid-patch');
      applyPatch(event.data.patch);
    }
  } catch (error) {
    requestResync(error instanceof Error ? error.message : 'renderer-failed');
  }
});

if (NONCE_PATTERN.test(nonce)) {
  post('ready');
  window.setTimeout(() => post('ready'), 0);
  window.setTimeout(() => post('ready'), 100);
  window.setTimeout(() => post('ready'), 500);
}

export {};
