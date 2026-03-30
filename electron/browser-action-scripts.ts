// 浏览器操作脚本
// 这些函数将在浏览器环境中执行
// 注意：这个文件会和 element-finder-utils 一起加载到浏览器环境中
// 所以这里不导入，而是声明外部函数

// 导入类型定义（仅用于类型检查，编译时会被移除）
import type { ElementTarget, ElementSearchResult } from './element-finder-utils'

// 声明来自 element-finder-utils 的函数（运行时会存在）
declare function findElementByTarget(target: ElementTarget | null, isForInput: boolean): ElementSearchResult

export type ScrollDirection = 'up' | 'down'

export interface ElementInfo {
  tagName: string
  id: string
  className: string
  text: string
  role: string
  ariaLabel: string
  rect?: {
    x: number
    y: number
    width: number
    height: number
  }
  attributes?: Record<string, string>
  fullText?: string
}

export interface ActionResult {
  success: boolean
  error?: string
  details?: string
  url?: string
  screenshot?: string
  title?: string
  subtitle?: string
  body?: string
  elementInfo?: ElementInfo
  searchCandidates?: ElementSearchResult['candidates']
}

// 提取元素信息的辅助函数
function extractElementInfo(element: Element): ElementInfo {
  const htmlElement = element as HTMLElement
  const rect = element.getBoundingClientRect()
  
  // 安全地获取 className
  let classNameStr = ''
  try {
    const className = htmlElement.className
    if (typeof className === 'string') {
      classNameStr = className
    } else if (className && typeof (className as any).toString === 'function') {
      classNameStr = (className as any).toString()
    } else if (className && typeof (className as any).baseVal === 'string') {
      classNameStr = (className as any).baseVal || ''
    }
  } catch (e) {
    classNameStr = ''
  }
  
  // 获取 aria-label
  let ariaLabel = ''
  try {
    ariaLabel = element.getAttribute('aria-label') || ''
  } catch (e) {
    ariaLabel = ''
  }
  
  // 获取所有属性
  const attributes: Record<string, string> = {}
  try {
    if (element.attributes) {
      for (let i = 0; i < element.attributes.length; i++) {
        const attr = element.attributes[i]
        attributes[attr.name] = attr.value
      }
    }
  } catch (e) {
    // 忽略错误
  }
  
  const isBodyOrHtml = element.tagName === 'BODY' || element.tagName === 'HTML'
  
  // 获取文本内容（BODY/HTML 不取）
  const fullText = isBodyOrHtml
    ? ''
    : (htmlElement.innerText || htmlElement.textContent || '').trim()
  const text = fullText.substring(0, 200)
  
  const info: ElementInfo = {
    tagName: element.tagName,
    id: element.id || '',
    className: classNameStr,
    text: text,
    fullText: fullText,
    role: element.getAttribute('role') || '',
    ariaLabel: ariaLabel,
    rect: {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    },
    attributes: attributes
  }
  return info
}

/**
 * 点击操作
 */
export function clickElement(target: ElementTarget): ActionResult {
  try {
    let searchResult: ElementSearchResult
    try {
      searchResult = findElementByTarget(target, false)
    } catch (e) {
      return { success: false, error: 'findElementByTarget_exception', details: String(e), searchCandidates: [] }
    }
    
    const element = searchResult.element
    const candidates = searchResult.candidates
    
    if (!element) {
      return { success: false, error: 'element_not_found_by_target', searchCandidates: candidates }
    }
    
    // 提取元素信息
    const elementInfo = extractElementInfo(element)
    
    try {
      const htmlElement = element as HTMLElement
      // Scroll element into view if needed (only if element is not fully visible)
      const rectBeforeScroll = element.getBoundingClientRect()
      const isFullyVisible = rectBeforeScroll.top >= 0 && 
                             rectBeforeScroll.left >= 0 && 
                             rectBeforeScroll.bottom <= window.innerHeight && 
                             rectBeforeScroll.right <= window.innerWidth
      
      if (htmlElement.scrollIntoView && !isFullyVisible) {
        // 使用 'nearest' 而不是 'center'，避免不必要的滚动
        htmlElement.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' })
        
        // Wait for scroll to complete
        let scrollWaitCount = 0
        const maxScrollWait = 10
        let scrollXBefore = window.scrollX
        let scrollYBefore = window.scrollY
        while (scrollWaitCount < maxScrollWait) {
          const currentScrollX = window.scrollX
          const currentScrollY = window.scrollY
          if (currentScrollX === scrollXBefore && currentScrollY === scrollYBefore) {
            scrollWaitCount++
            if (scrollWaitCount >= 2) break
          } else {
            scrollXBefore = currentScrollX
            scrollYBefore = currentScrollY
            scrollWaitCount = 0
          }
          const startWait = Date.now()
          while (Date.now() - startWait < 16) { /* wait ~16ms for one frame */ }
        }
      }
      
      // Get element center coordinates for click (after scroll has stabilized)
      const rect = element.getBoundingClientRect()
      const clickX = rect.left + rect.width / 2
      const clickY = rect.top + rect.height / 2
      
      const opts = { bubbles: true, cancelable: true, clientX: clickX, clientY: clickY }
      
      // 完整的鼠标事件序列，模拟真实用户操作
      element.dispatchEvent(new MouseEvent('mousemove', opts))
      element.dispatchEvent(new MouseEvent('mouseenter', opts))
      element.dispatchEvent(new MouseEvent('mouseover', opts))
      element.dispatchEvent(new MouseEvent('mousedown', opts))
      element.dispatchEvent(new MouseEvent('mouseup', opts))
      element.dispatchEvent(new MouseEvent('click', opts))
      
      // 如果是输入框或可编辑元素，还需要触发焦点事件
      if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || 
          htmlElement.isContentEditable || htmlElement.contentEditable === 'true') {
        htmlElement.focus()
        element.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
        element.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      }
      
      return { success: true, elementInfo, searchCandidates: candidates }
    } catch (e) {
      return { success: false, error: 'click_failed', details: String(e), elementInfo, searchCandidates: candidates }
    }
  } catch (e) {
    return { success: false, error: 'script_execution_failed', details: String(e), searchCandidates: [] }
  }
}

/**
 * 填充操作
 */
export async function fillElement(target: ElementTarget, value: string): Promise<ActionResult> {
  const searchResult = findElementByTarget(target, true)
  const targetElement = searchResult.element
  const candidates = searchResult.candidates
  
  if (!targetElement) {
    return { success: false, error: 'element_not_found_by_target', searchCandidates: candidates }
  }
  
  // 提取元素信息
  const elementInfo = extractElementInfo(targetElement)
  
  try {
    const htmlElement = targetElement as HTMLElement
    // Scroll element into view if needed
    if (htmlElement.scrollIntoView) {
      htmlElement.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' })
    }
    
    // Try to fill element with value property (input, textarea)
    if ('value' in targetElement) {
      const inputElement = targetElement as HTMLInputElement | HTMLTextAreaElement
      
      // 获取元素中心坐标用于点击
      const rect = targetElement.getBoundingClientRect()
      const clickX = rect.left + rect.width / 2
      const clickY = rect.top + rect.height / 2
      const clickOpts = { bubbles: true, cancelable: true, clientX: clickX, clientY: clickY }
      
      // 先点击输入框，触发完整的鼠标和焦点事件
      targetElement.dispatchEvent(new MouseEvent('mousedown', clickOpts))
      targetElement.dispatchEvent(new MouseEvent('mouseup', clickOpts))
      targetElement.dispatchEvent(new MouseEvent('click', clickOpts))
      
      // 触发焦点事件
      htmlElement.focus()
      targetElement.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
      targetElement.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      
      // 清空现有值
      inputElement.value = ''
      targetElement.dispatchEvent(new Event('input', { bubbles: true }))
      
      // 逐字符输入，模拟真实输入（使用 async/await 添加延迟）
      for (let i = 0; i < value.length; i++) {
        const char = value[i]
        const keyCode = char.charCodeAt(0)
        
        // 确保元素仍然有焦点
        if (document.activeElement !== targetElement) {
          htmlElement.focus()
        }
        
        // 获取当前值（可能在延迟期间被重置）
        const currentValue = inputElement.value
        const expectedValue = value.substring(0, i)
        
        // 如果值被重置，先恢复之前的值
        if (currentValue !== expectedValue && i > 0) {
          inputElement.value = expectedValue
          targetElement.dispatchEvent(new Event('input', { bubbles: true }))
        }
        
        // 触发 beforeinput 事件（现代浏览器）
        targetElement.dispatchEvent(new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertText',
          data: char
        }))
        
        // 触发键盘事件序列
        targetElement.dispatchEvent(new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          key: char,
          code: char.length === 1 && /[a-zA-Z]/.test(char) ? 'Key' + char.toUpperCase() : '',
          keyCode: keyCode,
          which: keyCode,
          charCode: keyCode
        }))
        
        targetElement.dispatchEvent(new KeyboardEvent('keypress', {
          bubbles: true,
          cancelable: true,
          key: char,
          code: char.length === 1 && /[a-zA-Z]/.test(char) ? 'Key' + char.toUpperCase() : '',
          keyCode: keyCode,
          which: keyCode,
          charCode: keyCode
        }))
        
        // 使用 setRangeText 方法插入字符（更接近真实输入）
        const selectionStart = inputElement.selectionStart || inputElement.value.length
        const selectionEnd = inputElement.selectionEnd || inputElement.value.length
        const valueBefore = inputElement.value
        
        // 尝试使用 setRangeText（如果支持）
        if (inputElement.setRangeText) {
          try {
            inputElement.setRangeText(char, selectionStart, selectionEnd, 'end')
          } catch (e) {
            // 如果不支持，回退到直接赋值
            inputElement.value = valueBefore + char
          }
        } else {
          inputElement.value = valueBefore + char
        }
        
        // 触发input事件
        targetElement.dispatchEvent(new InputEvent('input', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertText',
          data: char
        }))
        
        targetElement.dispatchEvent(new KeyboardEvent('keyup', {
          bubbles: true,
          cancelable: true,
          key: char,
          code: char.length === 1 && /[a-zA-Z]/.test(char) ? 'Key' + char.toUpperCase() : '',
          keyCode: keyCode,
          which: keyCode,
          charCode: keyCode
        }))
        
        // 添加延迟，模拟真实用户输入速度（50-150ms 随机延迟）
        if (i < value.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 50 + Math.random() * 100))
        }
      }
      
      // 最后触发change事件
      targetElement.dispatchEvent(new Event('change', { bubbles: true }))
      return { success: true, elementInfo, searchCandidates: candidates }
    }
    
    // Try to fill contenteditable element
    if (htmlElement.isContentEditable || htmlElement.contentEditable === 'true' || (htmlElement.contentEditable as any) === true) {
      if (htmlElement.focus) {
        htmlElement.focus()
      }
      htmlElement.textContent = value
      htmlElement.innerText = value
      const inputEvent = new Event('input', { bubbles: true })
      targetElement.dispatchEvent(inputEvent)
      const changeEvent = new Event('change', { bubbles: true })
      targetElement.dispatchEvent(changeEvent)
      return { success: true, elementInfo, searchCandidates: candidates }
    }
    
    return { success: false, error: 'element_not_editable', elementInfo, searchCandidates: candidates }
  } catch (e) {
    return { success: false, error: 'fill_failed', elementInfo, searchCandidates: candidates }
  }
}

/**
 * 清空操作
 */
export function clearElement(target: ElementTarget): ActionResult {
  const searchResult = findElementByTarget(target, true)
  const targetElement = searchResult.element
  const candidates = searchResult.candidates
  
  if (!targetElement) {
    return { success: false, error: 'element_not_found_by_target', searchCandidates: candidates }
  }
  
  // 提取元素信息
  const elementInfo = extractElementInfo(targetElement)
  
  try {
    const htmlElement = targetElement as HTMLElement
    // Scroll element into view if needed
    if (htmlElement.scrollIntoView) {
      htmlElement.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' })
    }
    
    if ('value' in targetElement) {
      const inputElement = targetElement as HTMLInputElement | HTMLTextAreaElement
      if (htmlElement.focus) {
        htmlElement.focus()
      }
      inputElement.value = ''
      const inputEvent = new Event('input', { bubbles: true })
      targetElement.dispatchEvent(inputEvent)
      const changeEvent = new Event('change', { bubbles: true })
      targetElement.dispatchEvent(changeEvent)
      return { success: true, elementInfo, searchCandidates: candidates }
    }
    
    // Try contenteditable
    if (htmlElement.isContentEditable || htmlElement.contentEditable === 'true' || (htmlElement.contentEditable as any) === true) {
      if (htmlElement.focus) {
        htmlElement.focus()
      }
      htmlElement.textContent = ''
      htmlElement.innerText = ''
      const inputEvent = new Event('input', { bubbles: true })
      targetElement.dispatchEvent(inputEvent)
      const changeEvent = new Event('change', { bubbles: true })
      targetElement.dispatchEvent(changeEvent)
      return { success: true, elementInfo, searchCandidates: candidates }
    }
    
    return { success: false, error: 'element_not_editable', elementInfo, searchCandidates: candidates }
  } catch (e) {
    return { success: false, error: 'clear_failed', details: String(e), elementInfo, searchCandidates: candidates }
  }
}

/**
 * 悬停操作
 */
export function hoverElement(target: ElementTarget): ActionResult {
  const searchResult = findElementByTarget(target, false)
  const element = searchResult.element
  const candidates = searchResult.candidates
  
  if (!element) {
    return { success: false, error: 'element_not_found_by_target', searchCandidates: candidates }
  }
  
  // 提取元素信息
  const elementInfo = extractElementInfo(element)
  
  try {
    const htmlElement = element as HTMLElement
    // Scroll element into view if needed
    if (htmlElement.scrollIntoView) {
      htmlElement.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' })
    }
    const rect = element.getBoundingClientRect()
    const hoverX = rect.left + rect.width / 2
    const hoverY = rect.top + rect.height / 2
    const opts = { bubbles: true, cancelable: true, clientX: hoverX, clientY: hoverY }
    element.dispatchEvent(new MouseEvent('mouseover', opts))
    element.dispatchEvent(new MouseEvent('mousemove', opts))
    return { success: true, elementInfo, searchCandidates: candidates }
  } catch (e) {
    return { success: false, error: 'hover_failed', details: String(e), elementInfo, searchCandidates: candidates }
  }
}

/**
 * 滚动操作
 */
export function scrollPage(direction: ScrollDirection, distance: number): ActionResult {
  const delta = direction === 'up' ? -distance : distance
  
  try {
    window.scrollBy({ top: delta, left: 0, behavior: 'smooth' })
  } catch (e) {
    window.scrollBy(0, delta)
  }
  return { success: true }
}

/**
 * 页面内容提取
 * 用于从网页中提取标题、副标题和正文内容
 */
export function extractPageContent(): { title: string; subtitle: string; body: string } {
  const textFrom = (node: Element | null): string => {
    if (!node) return ''
    const htmlNode = node as HTMLElement
    const text = htmlNode.innerText || htmlNode.textContent || ''
    return String(text)
  }
  
  const articleSelectors = [
    'article',
    'main',
    '[role="article"]',
    '.article-content',
    '.post-content',
    '.entry-content',
    '#content article',
    '#main article'
  ]
  
  const titleNode = document.querySelector('h1') || document.querySelector('title')
  const title = (textFrom(titleNode) || document.title || '').trim()
  const subtitleNode = document.querySelector('h2')
  const subtitle = textFrom(subtitleNode).trim()
  
  let container: Element | null = null
  for (const selector of articleSelectors) {
    const el = document.querySelector(selector)
    if (el) {
      container = el
      break
    }
  }
  
  let nodes: Element[] = []
  if (container) {
    nodes = Array.from(container.querySelectorAll('p, div[class*="content"], div[class*="text"]'))
  } else {
    nodes = Array.from(document.querySelectorAll('p')).slice(0, 50)
  }
  
  const paragraphs = nodes
    .map(n => textFrom(n).trim())
    .filter(p => p.length > 20 && !/^(广告|Advertisement|Ad|Subscribe|订阅)/i.test(p))
  
  const body = paragraphs.join('\n\n')
  
  return { title, subtitle, body }
}
