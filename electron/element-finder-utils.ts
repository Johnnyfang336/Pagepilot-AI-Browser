// 类型定义
export type AreaType = 
  | 'top-left' 
  | 'top-right' 
  | 'top-center' 
  | 'bottom-left' 
  | 'bottom-right' 
  | 'center' 
  | 'search-bar' 
  | 'dropdown-suggestion'
  | 'left-sidebar'
  | 'right-sidebar'
  | 'bottom-center';

export interface VisualHint {
  x_ratio?: number;
  y_ratio?: number;
  area?: AreaType;
}

export type RoleType = 'button' | 'input' | 'link';

export interface ElementTarget {
  text?: string;
  aria_label?: string;
  'aria-label'?: string;
  role?: RoleType;
  visual_hint?: VisualHint;
}

interface ScoredCandidate {
  element: Element;
  score: number;
  info: {
    tagName: string;
    id: string;
    className: string;
    text: string;
    role: string;
    ariaLabel: string;
    score: number;
  };
}

export interface ElementSearchResult {
  element: Element | null;
  candidates: Array<{
    tagName: string;
    id: string;
    className: string;
    text: string;
    fullText?: string;
    role: string;
    ariaLabel: string;
    score: number;
    rect: {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    attributes?: Record<string, string>;
    searchStage?: string;  // 新增：标注搜索阶段，如 "阶段1-精确坐标"、"阶段2-半径20" 等
  }>;
}

// 共享的工具函数脚本（用于元素查找）
// 这些函数将在浏览器环境中执行

export function getCandidatesFromVisualHint(
  hint: VisualHint | null | undefined,
  isForInput: boolean,
  radius = 10
): Element[] {
  if (!hint || typeof hint.x_ratio !== 'number' || typeof hint.y_ratio !== 'number') {
    return [];
  }
  const x = hint.x_ratio * window.innerWidth;
  const y = hint.y_ratio * window.innerHeight;
  const selector = isForInput
    ? 'input, textarea, [contenteditable="true"]'
    : 'button, a, div, input, textarea, [contenteditable="true"], input[type="button"], input[type="submit"], [role="button"], [role="link"], div[onclick], span[onclick], div[class*="button"], span[class*="button"], div[class*="Button"], span[class*="Button"]';

  const allElements = Array.from(document.querySelectorAll(selector));
  const radiusSq = radius * radius;
  const candidates: Element[] = [];

  for (const el of allElements) {
    try {
      const rect = el.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) continue;
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const dx = centerX - x;
      const dy = centerY - y;
      if (dx * dx + dy * dy <= radiusSq) {
        candidates.push(el);
      }
    } catch (e) {
      // 忽略异常元素
    }
  }

  return candidates;
}

export function isClickable(el: Element | null): boolean {
  if (!el) return false;
  if (el.hasAttribute && el.hasAttribute('disabled')) return false;
  const htmlEl = el as HTMLElement;
  if ((htmlEl as HTMLButtonElement | HTMLInputElement).disabled) return false;
  const tag = el.tagName.toLowerCase();
  if (['button', 'a', 'input'].includes(tag)) {
    if (tag === 'input') {
      const inputEl = el as HTMLInputElement;
      const inputType = (inputEl.type || '').toLowerCase();
      return ['button', 'submit', 'reset', 'image'].includes(inputType);
    }
    return true;
  }
  const role = el.getAttribute('role');
  if (role === 'button' || role === 'link' || role === 'tab') return true;
  if ((htmlEl as any).onclick && typeof (htmlEl as any).onclick === 'function') return true;
  if (el.hasAttribute('data-clickable') || el.hasAttribute('data-action')) return true;
  return false;
}

/**
 * 检查元素是否可输入
 */
export function isEditable(el: Element | null): boolean {
  if (!el) return false;
  const htmlEl = el as HTMLElement;
  
  // 检查是否被禁用
  if (el.hasAttribute && el.hasAttribute('disabled')) return false;
  if ((htmlEl as HTMLInputElement | HTMLTextAreaElement).disabled) return false;
  
  // 检查是否只读
  if (el.hasAttribute && el.hasAttribute('readonly')) return false;
  if ((htmlEl as HTMLInputElement | HTMLTextAreaElement).readOnly) return false;
  
  const tag = el.tagName.toLowerCase();
  
  // 检查 input 元素
  if (tag === 'input') {
    const inputEl = el as HTMLInputElement;
    const inputType = (inputEl.type || '').toLowerCase();
    // 排除不可输入的 input 类型
    if (['button', 'submit', 'reset', 'image', 'file', 'hidden', 'checkbox', 'radio'].includes(inputType)) {
      return false;
    }
    return true;
  }
  
  // 检查 textarea 元素
  if (tag === 'textarea') {
    return true;
  }
  
  // 检查 contenteditable 元素
  if (htmlEl.isContentEditable || el.getAttribute('contenteditable') === 'true') {
    return true;
  }
  
  // 检查 role="textbox" 的元素
  const role = el.getAttribute('role');
  if (role === 'textbox') {
    return true;
  }
  
  return false;
}

/**
 * 检查元素是否可见
 */
export function isVisible(el: Element | null): boolean {
  if (!el) return false;
  const htmlEl = el as HTMLElement;
  
  try {
    // 检查 hidden 属性
    if (el.hasAttribute && el.hasAttribute('hidden')) return false;
    if ((htmlEl as any).hidden === true) return false;
    
    // 检查元素的尺寸
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    
    // 检查计算样式
    const styles = window.getComputedStyle(htmlEl);
    if (styles.display === 'none') return false;
    if (styles.visibility === 'hidden') return false;
    if (styles.opacity === '0' || parseFloat(styles.opacity) === 0) return false;
    
    return true;
  } catch (e) {
    // 如果获取样式失败，至少检查尺寸
    try {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    } catch (e2) {
      return false;
    }
  }
}

// 语义匹配函数：判断两个文本的主要意思是否相同（仅用于 aria-label）
export function semanticMatch(text1: string | null | undefined, text2: string | null | undefined): boolean {
  if (!text1 || !text2) return false;
  const t1 = text1.trim().toLowerCase();
  const t2 = text2.trim().toLowerCase();
  if (t1 === t2) return true;
  
  // 同义词映射表（全英文）
  const synonyms: Record<string, string[]> = {
    'search': ['find', 'lookup', 'query', 'seek', 'browse', 'explore'],
    'find': ['search', 'lookup', 'query', 'seek', 'locate', 'discover'],
    'lookup': ['search', 'find', 'query', 'seek'],
    'query': ['search', 'find', 'lookup', 'ask'],
    'menu': ['navigation', 'nav', 'options', 'settings', 'hamburger', 'burger'],
    'navigation': ['menu', 'nav', 'options', 'settings'],
    'nav': ['menu', 'navigation', 'options'],
    'submit': ['confirm', 'save', 'send', 'apply', 'ok', 'done', 'finish'],
    'confirm': ['submit', 'save', 'ok', 'accept', 'agree'],
    'save': ['submit', 'confirm', 'store', 'keep'],
    'send': ['submit', 'post', 'deliver'],
    'close': ['cancel', 'exit', 'dismiss', 'back', 'quit', 'abort'],
    'cancel': ['close', 'exit', 'dismiss', 'abort', 'undo'],
    'exit': ['close', 'cancel', 'quit', 'leave'],
    'back': ['close', 'return', 'previous'],
    'delete': ['remove', 'clear', 'erase', 'trash'],
    'remove': ['delete', 'clear', 'erase'],
    'clear': ['delete', 'remove', 'reset'],
    'edit': ['modify', 'change', 'update', 'alter'],
    'modify': ['edit', 'change', 'update'],
    'update': ['edit', 'modify', 'change', 'refresh'],
    'add': ['create', 'new', 'insert', 'plus'],
    'create': ['add', 'new', 'make'],
    'new': ['add', 'create'],
    'open': ['show', 'display', 'view', 'expand'],
    'show': ['open', 'display', 'view', 'reveal'],
    'display': ['show', 'open', 'view'],
    'view': ['show', 'display', 'open', 'see'],
    'hide': ['close', 'collapse', 'conceal'],
    'collapse': ['hide', 'close', 'minimize'],
    'expand': ['open', 'show', 'unfold'],
    'select': ['choose', 'pick', 'option'],
    'choose': ['select', 'pick'],
    'pick': ['select', 'choose'],
    'click': ['tap', 'press', 'activate'],
    'tap': ['click', 'press'],
    'press': ['click', 'tap'],
    'download': ['get', 'fetch', 'retrieve'],
    'upload': ['send', 'post', 'share'],
    'share': ['send', 'post', 'upload'],
    'like': ['favorite', 'love', 'thumbs up'],
    'favorite': ['like', 'love', 'star'],
    'star': ['favorite', 'like'],
    'filter': ['sort', 'refine', 'narrow'],
    'sort': ['filter', 'order', 'arrange'],
    'refresh': ['reload', 'update', 'renew'],
    'reload': ['refresh', 'renew'],
    'settings': ['preferences', 'options', 'config', 'configuration'],
    'preferences': ['settings', 'options'],
    'options': ['settings', 'preferences'],
    'profile': ['account', 'user', 'person'],
    'account': ['profile', 'user'],
    'user': ['profile', 'account'],
    'login': ['sign in', 'signin', 'authenticate'],
    'sign in': ['login', 'signin'],
    'signin': ['login', 'sign in'],
    'logout': ['sign out', 'signout', 'exit'],
    'sign out': ['logout', 'signout'],
    'signout': ['logout', 'sign out'],
    'register': ['sign up', 'signup', 'create account'],
    'sign up': ['register', 'signup'],
    'signup': ['register', 'sign up'],
    'help': ['support', 'assistance', 'faq'],
    'support': ['help', 'assistance'],
    'assistance': ['help', 'support'],
    'more': ['additional', 'extra', 'further'],
    'additional': ['more', 'extra'],
    'extra': ['more', 'additional']
  };
  
  // 检查是否包含同义词
  for (const key in synonyms) {
    if ((t1.includes(key) && synonyms[key].some(s => t2.includes(s))) ||
        (t2.includes(key) && synonyms[key].some(s => t1.includes(s)))) {
      return true;
    }
  }
  
  // 提取关键词（去除常见停用词）
  const stopWords = ['the', 'a', 'an', 'and', 'or', 'of', 'in', 'on', 'at', 'to', 'for', 'with', 'by', 'from', 'as', 'is', 'was', 'are', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'should', 'could', 'may', 'might', 'must', 'can'];
  const getKeywords = (text: string): string[] => {
    return text.split(/[\s\u3000\u00a0\u2000-\u206f\u2e00-\u2e7f\uff00-\uffef\-_]+/)
      .filter(word => word.length > 0 && !stopWords.includes(word));
  };
  
  const keywords1 = getKeywords(t1);
  const keywords2 = getKeywords(t2);
  
  if (keywords1.length === 0 || keywords2.length === 0) {
    // 如果关键词为空，回退到简单包含匹配
    return t1.includes(t2) || t2.includes(t1);
  }
  
  // 计算关键词重叠度
  const commonKeywords = keywords1.filter(k => keywords2.includes(k));
  const overlapRatio = commonKeywords.length / Math.max(keywords1.length, keywords2.length);
  
  // 如果重叠度 > 60%，认为主要意思相同
  return overlapRatio > 0.6;
}

// 语义包含匹配函数：检查 elementText 是否包含与 targetText 语义相同的词
// 例如：targetText="search", elementText="findbutton" -> "findbutton" 包含 "find"，而 "find" 和 "search" 语义相同，所以应该匹配
export function semanticContainsMatch(targetText: string | null | undefined, elementText: string | null | undefined): boolean {
  if (!targetText || !elementText) return false;
  const target = targetText.trim().toLowerCase();
  const element = elementText.trim().toLowerCase();
  
  // 1. 直接包含检查：elementText 是否直接包含 targetText
  if (element.includes(target)) {
    return true;
  }
  
  // 2. 单词级别的语义匹配检查
  // 将 elementText 拆分成单词（按空格、连字符、下划线、驼峰命名等拆分）
  // 支持驼峰命名：如 "findButton" 拆分为 ["find", "button"]
  const words = element
    .replace(/([a-z])([A-Z])/g, '$1 $2') // 驼峰命名拆分
    .split(/[\s\-_]+/)
    .filter(word => word.length > 0);
  
  // 对每个单词，检查是否与 targetText 语义匹配
  for (const word of words) {
    if (semanticMatch(word, target)) {
      return true;
    }
  }
  
  // 3. 检查 elementText 是否包含 targetText 的语义同义词
  // 由于 semanticMatch 已经处理了同义词，这里只需要检查 elementText 是否包含 targetText 的完整同义词
  // 这个逻辑已经在步骤2中通过单词级别的语义匹配覆盖了
  
  return false;
}

// 匹配函数：支持 aria_label 和 text 可选匹配
export function matchByTarget(el: Element, target: ElementTarget | null): boolean {
  if (!target) return true;
  
  // 支持 aria-label 和 aria_label 两种格式
  const ariaLabelValue = target.aria_label || target['aria-label'] || '';
  const hasAriaLabel = ariaLabelValue && ariaLabelValue.trim();
  const hasText = target.text && target.text.trim();
  
  // 如果两者都没有，返回 true（不进行文本匹配）
  if (!hasAriaLabel && !hasText) return true;
  
  // 优先匹配 aria_label（支持语义匹配）
  if (hasAriaLabel) {
    const targetAriaLabel = ariaLabelValue.trim().toLowerCase();
    // 尝试从元素本身或父元素获取 aria-label
    let elementAriaLabel = (el.getAttribute('aria-label') || '').trim().toLowerCase();
    // 如果元素本身没有 aria-label，尝试从父元素获取
    if (!elementAriaLabel && el.parentElement) {
      elementAriaLabel = (el.parentElement.getAttribute('aria-label') || '').trim().toLowerCase();
    }
    
    if (elementAriaLabel) {
      // 完全匹配
      if (elementAriaLabel === targetAriaLabel) return true;
      // 包含匹配
      if (elementAriaLabel.includes(targetAriaLabel) || targetAriaLabel.includes(elementAriaLabel)) return true;
      // 语义匹配（仅 aria-label 使用）
      if (semanticMatch(elementAriaLabel, targetAriaLabel)) return true;
    }
  }
  
  // 如果 aria_label 未匹配成功，或者没有 aria_label，尝试匹配 text（完全匹配）
  if (hasText && target.text) {
    const targetText = target.text.trim().toLowerCase();
    const htmlEl = el as HTMLElement;
    const elementText = (htmlEl.innerText || '').trim().toLowerCase();
    // 文本匹配：只使用完全匹配
    if (elementText === targetText) return true;
    
    const title = (el.getAttribute('title') || '').trim().toLowerCase();
    if (title === targetText) return true;
    
    if (el.tagName.toLowerCase() === 'input') {
      const inputEl = el as HTMLInputElement;
      const value = (inputEl.value || '').trim().toLowerCase();
      if (value === targetText) return true;
      const placeholder = (inputEl.placeholder || '').trim().toLowerCase();
      if (placeholder === targetText) return true;
    }
  }
  
  return false;
}

export function checkArea(x: number, y: number, width: number, height: number, area: AreaType | null | undefined): boolean {
  if (!area) return true;
  const xRatio = x / width;
  const yRatio = y / height;
  switch(area) {
    case 'top-left': return xRatio < 0.5 && yRatio < 0.5;
    case 'top-right': return xRatio >= 0.5 && yRatio < 0.5;
    case 'top-center': return xRatio >= 0.3 && xRatio <= 0.7 && yRatio < 0.5;
    case 'bottom-left': return xRatio < 0.5 && yRatio >= 0.5;
    case 'bottom-right': return xRatio >= 0.5 && yRatio >= 0.5;
    case 'center': return xRatio >= 0.3 && xRatio <= 0.7 && yRatio >= 0.3 && yRatio <= 0.7;
    case 'search-bar': return xRatio >= 0.2 && xRatio <= 0.8 && yRatio < 0.3;
    case 'dropdown-suggestion': return xRatio >= 0.2 && xRatio <= 0.8 && yRatio >= 0.05 && yRatio <= 0.5;
    default: return true;
  }
}


function collectElementParams(el: Element): {
  paramStrings: string[];
  directAttrStrings: string[];
  isBodyOrHtml: boolean;
} {
  const htmlEl = el as HTMLElement;
  const tagName = el.tagName;
  const isBodyOrHtml = tagName === 'BODY' || tagName === 'HTML';

  // 统一收集元素的可用于匹配的参数字符串（与日志输出字段保持一致）
  const paramStrings: string[] = [];
  // 对于BODY和HTML元素，单独收集直接属性（不包含innerText/textContent）
  const directAttrStrings: string[] = [];

  const pushStr = (value: any, targetArray: string[] = paramStrings) => {
    if (value === null || value === undefined) return;
    try {
      const s = String(value).trim();
      if (!s) return;
      targetArray.push(s.toLowerCase());
    } catch (e) {
      // 忽略转换错误
    }
  };

  // tagName
  pushStr(tagName);
  if (isBodyOrHtml) pushStr(tagName, directAttrStrings);

  // id
  try {
    pushStr(el.id);
    if (isBodyOrHtml) pushStr(el.id, directAttrStrings);
  } catch (e) {}

  // className 需要兼容 string / SVGAnimatedString / DOMTokenList
  try {
    const className = (htmlEl as any).className;
    let classNameStr = '';
    if (typeof className === 'string') {
      classNameStr = className;
    } else if (className && typeof (className as any).baseVal === 'string') {
      classNameStr = (className as any).baseVal;
    } else if (className && typeof (className as any).toString === 'function') {
      classNameStr = (className as any).toString();
    }
    pushStr(classNameStr);
    if (isBodyOrHtml) pushStr(classNameStr, directAttrStrings);
  } catch (e) {}

  // 对于BODY和HTML元素，innerText和textContent包含整个页面内容，不应该用于任何匹配
  // 因此对于BODY和HTML元素，不收集innerText和textContent
  if (!isBodyOrHtml) {
    try {
      pushStr(htmlEl.innerText);
    } catch (e) {}

    try {
      pushStr(htmlEl.textContent);
    } catch (e) {}
  }

  // role / aria-label（与日志字段一致）
  try {
    const roleAttr = el.getAttribute('role');
    pushStr(roleAttr);
    if (isBodyOrHtml) pushStr(roleAttr, directAttrStrings);
  } catch (e) {}

  try {
    const ariaLabelAttr = el.getAttribute('aria-label');
    pushStr(ariaLabelAttr);
    if (isBodyOrHtml) pushStr(ariaLabelAttr, directAttrStrings);
  } catch (e) {}

  // 所有 HTML attributes（name/value/name=value）
  try {
    if (el.attributes) {
      for (let i = 0; i < el.attributes.length; i++) {
        const attr = el.attributes[i];
        pushStr(attr.name);
        pushStr(attr.value);
        pushStr(`${attr.name}=${attr.value}`);
        if (isBodyOrHtml) {
          pushStr(attr.name, directAttrStrings);
          pushStr(attr.value, directAttrStrings);
          pushStr(`${attr.name}=${attr.value}`, directAttrStrings);
        }
      }
    }
  } catch (e) {
    // 忽略错误
  }

  return { paramStrings, directAttrStrings, isBodyOrHtml };
}

export function scoreElement(el: Element, target: ElementTarget, _isForInput: boolean): number {
  let score = 0;

  const { paramStrings, directAttrStrings, isBodyOrHtml } = collectElementParams(el);

  // 通用匹配函数：在 paramStrings 中做整句（小写后）相等或包含匹配
  // 对于BODY和HTML元素，如果匹配的是直接属性（aria-label、role），则只匹配直接属性值
  // 不匹配innerText/textContent等包含整个页面内容的属性
  const matchInParams = (targetText: string | null | undefined, isDirectAttribute: boolean = false): boolean => {
    if (!targetText) return false;
    const t = targetText.trim().toLowerCase();
    if (!t) return false;
    
    // 对于BODY和HTML元素，如果匹配的是直接属性（aria-label、role），则只匹配直接属性值
    if (isBodyOrHtml && isDirectAttribute) {
      return directAttrStrings.some(p => p === t || p.includes(t));
    }
    
    // 对于其他元素，使用原来的逻辑（包含innerText/textContent）
    // 对于BODY和HTML元素，如果isDirectAttribute为false（text匹配），也应该使用directAttrStrings
    const stringsToMatch = (isBodyOrHtml && !isDirectAttribute) ? directAttrStrings : paramStrings;
    return stringsToMatch.some(p => p === t || p.includes(t));
  };

  // 1. aria-label 匹配（+5 分）
  // 对于BODY和HTML元素，只匹配直接属性，不匹配页面内容
  const ariaLabelValue = target.aria_label || target['aria-label'] || '';
  if (ariaLabelValue && ariaLabelValue.trim()) {
    if (matchInParams(ariaLabelValue, true)) {
      score += 5;
    }
  }

  // 2. text 匹配（+4 分）
  // 对于BODY和HTML元素，不匹配innerText/textContent（因为它们包含整个页面内容）
  // 对于其他元素，可以匹配innerText/textContent
  if (target.text && target.text.trim()) {
    // 对于BODY和HTML元素，text匹配也使用直接属性（不包含innerText/textContent）
    // 对于其他元素，使用所有属性（包含innerText/textContent）
    if (matchInParams(target.text, isBodyOrHtml)) {
      score += 4;
    }
  }

  // 3. role 匹配（+2 分）
  // 对于BODY和HTML元素，只匹配直接属性，不匹配页面内容
  if (target.role) {
    const roleText = String(target.role);
    if (matchInParams(roleText, true)) {
      score += 2;
    }
  }


  return score;
}

export function findElementByTarget(target: ElementTarget | null, isForInput: boolean): ElementSearchResult {
  if (!target) {
    return { element: null, candidates: [] };
  }
  const SCORE_THRESHOLD = 4;

  // 过滤候选元素工具：只排除不可见的元素（去掉不可点击/不可输入的过滤）
  const filterCandidates = (elements: Element[]): Element[] => {
    return elements.filter(el => {
      if (!isVisible(el)) {
        return false;
      }
      
      // 去掉不可点击/不可输入的过滤，允许所有可见元素作为候选
      return true;
    });
  };

  // 根据候选元素计算分数并选出最佳元素
  const evaluateCandidates = (rawCandidates: Element[]): {
    bestElement: Element | null;
    bestScore: number;
    scoredCandidates: ScoredCandidate[];
  } => {
    // 去重
    const uniqueCandidates = Array.from(new Set(rawCandidates));
    const candidates = filterCandidates(uniqueCandidates);

    const scoredCandidates: ScoredCandidate[] = candidates.map(el => {
      const score = scoreElement(el, target, isForInput);
      const isBodyOrHtml = el.tagName === 'BODY' || el.tagName === 'HTML';
      // 安全地获取 className，处理 DOMTokenList 的情况
      let classNameStr = '';
      try {
        const className = (el as HTMLElement).className;
        if (typeof className === 'string') {
          classNameStr = className;
        } else if (className && typeof (className as any).toString === 'function') {
          classNameStr = (className as any).toString();
        } else if (className && typeof (className as any).baseVal === 'string') {
          // SVG 元素的 className 可能是 SVGAnimatedString
          classNameStr = (className as any).baseVal || '';
        }
      } catch (e) {
        classNameStr = '';
      }
      // 获取元素的 aria-label
      let ariaLabel = '';
      try {
        ariaLabel = el.getAttribute('aria-label') || '';
      } catch (e) {
        ariaLabel = '';
      }
      const htmlEl = el as HTMLElement;
      return {
        element: el,
        score: score,
        info: {
          tagName: el.tagName,
          id: el.id || '',
          className: classNameStr.substring(0, 50),
          text: isBodyOrHtml ? '' : (htmlEl.innerText || '').substring(0, 50),
          role: el.getAttribute('role') || '',
          ariaLabel: ariaLabel,
          score: score
        }
      };
    });

    let bestElement: Element | null = null;
    let bestScore = -1;

    for (const sc of scoredCandidates) {
      if (sc.score > bestScore) {
        bestElement = sc.element;
        bestScore = sc.score;
      }
    }

    return { bestElement, bestScore, scoredCandidates };
  };

  // 工具：将 ScoredCandidate 转成返回给上层的候选信息结构
  const buildCandidatesInfo = (scoredCandidates: ScoredCandidate[], stage?: string) => {
    return scoredCandidates.map(sc => {
      const el = sc.element;
      const htmlEl = el as HTMLElement;
      const rect = el.getBoundingClientRect();
      const isBodyOrHtml = el.tagName === 'BODY' || el.tagName === 'HTML';
      
      // 获取所有属性
      const attributes: Record<string, string> = {};
      try {
        if (el.attributes) {
          for (let i = 0; i < el.attributes.length; i++) {
            const attr = el.attributes[i];
            attributes[attr.name] = attr.value;
          }
        }
      } catch (e) {
        // 忽略错误
      }
      
      // 获取完整文本
      const fullText = isBodyOrHtml ? '' : (htmlEl.innerText || htmlEl.textContent || '').trim();
      
      const candidateInfo: any = {
        tagName: sc.info.tagName,
        id: sc.info.id,
        className: sc.info.className,
        text: sc.info.text,
        fullText: fullText,
        role: sc.info.role,
        ariaLabel: sc.info.ariaLabel,
        score: sc.info.score,
        rect: {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        },
        attributes: attributes
      };
      
      // 添加搜索阶段标注
      if (stage) {
        candidateInfo.searchStage = stage;
      }
      
      return candidateInfo;
    }).sort((a, b) => b.score - a.score);
  };

  // 收集所有阶段的候选元素
  const allStageCandidates: any[] = [];

  // 如果有坐标信息，则按多阶段（精确坐标→20→30→50→推断区域→全页面）逐级搜索
  if (target.visual_hint && target.visual_hint.x_ratio !== undefined && target.visual_hint.y_ratio !== undefined) {
    // 阶段 1：精确坐标
    let rawCandidates: Element[] = getCandidatesFromVisualHint(
      target.visual_hint,
      isForInput,
      10
    );
    let { bestElement, bestScore, scoredCandidates } = evaluateCandidates(rawCandidates);
    const stage1Candidates = buildCandidatesInfo(scoredCandidates, '阶段1-精确坐标');
    allStageCandidates.push(...stage1Candidates);
    if (bestScore >= SCORE_THRESHOLD && bestElement) {
      return {
        element: bestElement,
        candidates: allStageCandidates
      };
    }

    // 阶段 2~4：半径 20 / 30 / 50（每个半径视为一个阶段）
    const radii = [50, 150, 300];
    const stageNames = ['阶段2-半径20', '阶段3-半径30', '阶段4-半径50'];
    for (let i = 0; i < radii.length; i++) {
      const radius = radii[i];
      const stageName = stageNames[i];
      rawCandidates = getCandidatesFromVisualHint(
        target.visual_hint,
        isForInput,
        radius
      );

      ({ bestElement, bestScore, scoredCandidates } = evaluateCandidates(rawCandidates));
      const stageCandidates = buildCandidatesInfo(scoredCandidates, stageName);
      allStageCandidates.push(...stageCandidates);
      if (bestScore >= SCORE_THRESHOLD && bestElement) {
        return {
          element: bestElement,
          candidates: allStageCandidates
        };
      }
    }

    // 阶段 5/6 已移除：所有阶段都未找到分数 ≥ 阈值的元素
    return {
      element: null,
      candidates: allStageCandidates
    };
  }

  // 阶段 6 已移除：无坐标信息时不再进行全页面文本搜索

  // 没有足够信息（无 target 文本 / 坐标）时，返回空结果
  return {
    element: null,
    candidates: []
  };
}
