import React, { useState, useRef, useEffect } from 'react'
import { BotIcon, XIcon } from '../Icons'
import QuotaModal from '../QuotaModal/QuotaModal'
import { fetchQuota, loadQuotaFromStorage, saveQuotaToStorage } from '../../api/quota'
import { createConversation } from '../../api/conversations'
import { warn, error as logError } from '../../../log_utils'

interface SidebarProps {
  isOpen: boolean
  onClose: () => void
  initialMessage?: string | null
  /**
   * 当前登录用户名，用于判断是否允许直接调用 AI
   */
  currentUser?: string | null
  /**
   * 当未登录用户尝试使用 AI 时触发，用于弹出登录/注册 UI
   */
  onRequireAuth?: () => void
}

interface ChatMessage {
  id: string
  role: 'user' | 'model'
  text?: string
  // 可选的截图图片（data URL），用于在对话框中展示
  image?: string
  status?: 'planning' | 'executing' | 'recognizing' | 'replying' | 'done'
}

const Sidebar: React.FC<SidebarProps> = ({ isOpen, onClose, initialMessage, currentUser, onRequireAuth }) => {
  const [input, setInput] = useState('')
  const [messages, setMessages] = useState<ChatMessage[]>([
    { id: '1', role: 'model', text: "Hi! I'm your browser assistant. How can I help you today?" }
  ])
  const [isTyping, setIsTyping] = useState(false)
  const [isQuotaOpen, setIsQuotaOpen] = useState(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  // 保存当前对话轮次中“最终回答”气泡的 ID，便于流式追加内容
  const currentReplyMessageIdRef = useRef<string | null>(null)
  // 保存当前轮次中的 Thinking 消息 ID，便于后续覆盖
  const thinkingMessageIdRef = useRef<string | null>(null)
  const summaryMessageIdRef = useRef<string | null>(null)
  const abortControllerRef = useRef<AbortController | null>(null)

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" })
  }

  useEffect(() => {
    scrollToBottom()
  }, [messages])

  // 处理初始消息（总结结果）
  useEffect(() => {
    if (initialMessage === null || initialMessage === undefined || !isOpen) return

    if (!summaryMessageIdRef.current) {
      const id = Date.now().toString()
      summaryMessageIdRef.current = id
      const summaryMsg: ChatMessage = { id, role: 'model', text: initialMessage }
      setMessages(prev => [...prev, summaryMsg])
      return
    }

    const targetId = summaryMessageIdRef.current
    setMessages(prev => prev.map(msg => (msg.id === targetId ? { ...msg, text: initialMessage } : msg)))
  }, [initialMessage, isOpen])

  useEffect(() => {
    if (!isOpen) {
      summaryMessageIdRef.current = null
    }
  }, [isOpen])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!input.trim() || isTyping) return

    // 未登录时，拦截发送并请求弹出登录/注册 UI
    if (!currentUser) {
      onRequireAuth?.()
      return
    }

    const refreshQuota = async () => {
      try {
        const quotaResult = await fetchQuota()
        if (typeof quotaResult?.quota === 'number') {
          saveQuotaToStorage(quotaResult.quota)
          return quotaResult.quota
        }
      } catch {
        // ignore quota errors during chat
      }
      return null
    }

    const localQuota = loadQuotaFromStorage()
    if (localQuota === 0) {
      setIsQuotaOpen(true)
      return
    }
    if (localQuota == null) {
      const fetchedQuota = await refreshQuota()
      if (fetchedQuota === 0) {
        setIsQuotaOpen(true)
        return
      }
    }

    const userInput = input.trim()
    const userMsg: ChatMessage = { id: Date.now().toString(), role: 'user', text: userInput }
    const normalizedInput = userInput
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/\bwhat's\b/g, 'what is')
    const fixedReplyTriggers = [
      'may i have your name',
      'who are you',
      'what is your role',
      'what do you do',
      'who created you',
      'what is your name'
    ]
    const shouldUseFixedReply = fixedReplyTriggers.some(trigger => normalizedInput.includes(trigger))

    if (shouldUseFixedReply) {
      const fixedReplyMessage: ChatMessage = {
        id: (Date.now() + 1).toString(),
        role: 'model',
        text: 'I am PagePilot, bringing you a completely different AI-powered online experience, created by the KYNO team,\nled by Johnny Fang.'
      }
      void createConversation({ prompt: userInput }).catch(error => {
        warn('Failed to upload conversation prompt:', error)
      })
      setMessages(prev => [...prev, userMsg, fixedReplyMessage])
      setInput('')
      return
    }

    const thinkingId = `thinking-${Date.now()}`
    const thinkingMsg: ChatMessage = {
      id: thinkingId,
      role: 'model',
      text: 'Thinking...'
    }
    thinkingMessageIdRef.current = thinkingId
    setMessages(prev => [...prev, userMsg, thinkingMsg])
    setInput('')
    setIsTyping(true)

    let tabId: number | null = null
    let tabUrl: string | null = null
    try {
      if (window.electronAPI && window.electronAPI.getCurrentTabId) {
        const result = await window.electronAPI.getCurrentTabId()
        if (result.success && result.tabId !== null) {
          tabId = result.tabId
        }
      }
      if (tabId !== null && window.electronAPI && window.electronAPI.getURL) {
        const urlResult = await window.electronAPI.getURL(tabId)
        if (urlResult.success && urlResult.url) {
          tabUrl = urlResult.url
        }
      }
    } catch (error) {
      logError('Error getting current tab ID:', error)
    }

    const modelMsgId = (Date.now() + 1).toString()
    // 新的一轮对话开始时，重置当前“最终回答”消息 ID
    currentReplyMessageIdRef.current = null
    let thinkingConsumed = false

    try {
      const controller = new AbortController()
      abortControllerRef.current = controller
      const response = await fetch('http://127.0.0.1:8000/decide', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          message: userInput,
          tabId: tabId,
          tabUrl: tabUrl,
          mode: tabId ? 'foreground' : 'background'
        }),
        signal: controller.signal
      })

      void createConversation({ prompt: userInput }).catch(error => {
        warn('Failed to upload conversation prompt:', error)
      })

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }

      void refreshQuota()

      const reader = response.body?.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      if (!reader) {
        throw new Error('No response body')
      }

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              const data = JSON.parse(line.slice(6))
              const eventType = data.type

              // 第一次收到事件时，优先用它来“覆盖”最开始的 Thinking 消息
              if (thinkingMessageIdRef.current && !thinkingConsumed) {
                const tid = thinkingMessageIdRef.current
                thinkingConsumed = true
                thinkingMessageIdRef.current = null

                if (eventType === 'executing' && data.message) {
                  // 用执行文案覆盖 Thinking
                  setMessages(prev =>
                    prev.map(msg =>
                      msg.id === tid
                        ? { ...msg, text: data.message as string, status: 'executing' }
                        : msg
                    )
                  )
                  continue
                }

                if (eventType === 'recognizing') {
                  // 用 Analyzing page... 覆盖 Thinking
                  const statusText = (data.message as string) || 'Analyzing page...'
                  setMessages(prev =>
                    prev.map(msg =>
                      msg.id === tid
                        ? { ...msg, text: statusText, status: 'recognizing' }
                        : msg
                    )
                  )
                  continue
                }

                if (eventType === 'replying' && data.content) {
                  // 直接把 Thinking 变成最终回答气泡的第一段内容
                  currentReplyMessageIdRef.current = tid
                  setMessages(prev =>
                    prev.map(msg =>
                      msg.id === tid
                        ? { ...msg, text: String(data.content), status: 'replying' }
                        : msg
                    )
                  )
                  continue
                }

                // 其它事件类型：直接移除 Thinking，不再显示
                setMessages(prev => prev.filter(msg => msg.id !== tid))
              }

              if (eventType === 'planning') {
                // 不再在前端展示通用 “Planning actions...” 消息，直接忽略
              } else if (eventType === 'executing') {
                // 仅当后端提供明确的执行文案时，才在对话框显示（例如“Navigating to ...”）
                if (data.message) {
                  const statusMsg: ChatMessage = {
                    id: `${modelMsgId}-executing-${Date.now()}`,
                    role: 'model',
                    text: data.message,
                    status: 'executing'
                  }
                  setMessages(prev => [...prev, statusMsg])
                }
              } else if (eventType === 'recognizing') {
                // 保留「Analyzing page...」等识别阶段提示为单独消息
                const statusText = data.message || 'Analyzing page...'
                const statusMsg: ChatMessage = {
                  id: `${modelMsgId}-recognizing-${Date.now()}`,
                  role: 'model',
                  text: statusText,
                  status: 'recognizing'
                }
                setMessages(prev => [...prev, statusMsg])
              } else if (eventType === 'replying') {
                // 不展示 "Generating reply..." 这类状态消息，仅处理真正的内容片段
                if (data.content) {
                  // 收到最终回答内容：
                  // - 如果还没有“最终回答”气泡，则在此时创建（保证在所有状态消息之后）
                  // - 如果已经存在，则在原有文本后追加内容
                  setMessages(prev => {
                    let replyId = currentReplyMessageIdRef.current

                    // 尚未创建最终回答消息，先在列表末尾创建一条新消息
                    if (!replyId) {
                      replyId = modelMsgId
                      currentReplyMessageIdRef.current = replyId
                      return [
                        ...prev,
                        {
                          id: replyId,
                          role: 'model',
                          text: data.content,
                          status: 'replying'
                        }
                      ]
                    }

                    // 已经有最终回答消息，向其文本追加内容
                    return prev.map(msg =>
                      msg.id === replyId
                        ? { ...msg, text: (msg.text || '') + data.content, status: 'replying' }
                        : msg
                    )
                  })
                }
              } else if (eventType === 'error') {
                setMessages(prev => prev.map(msg => 
                  msg.id === (currentReplyMessageIdRef.current || modelMsgId)
                    ? { ...msg, status: 'done' }
                    : msg
                ))
                setIsTyping(false)
              } else if (eventType === 'done') {
                setMessages(prev => prev.map(msg => 
                  msg.id === (currentReplyMessageIdRef.current || modelMsgId)
                    ? { ...msg, status: 'done' }
                    : msg
                ))
                setIsTyping(false)
              } else if (eventType === 'screenshot') {
                // 后端发送的页面截图，等比例缩小到对话框宽度的一半
                if (data.image) {
                  const screenshotMsg: ChatMessage = {
                    id: `screenshot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                    role: 'model',
                    image: data.image as string,
                    status: 'done'
                  }
                  setMessages(prev => [...prev, screenshotMsg])
                }
              }
            } catch (e) {
              logError('Error parsing SSE data:', e)
            }
          }
        }
      }
    } catch (error) {
      if ((error as any)?.name !== 'AbortError') {
        setMessages(prev => prev.map(msg => 
          msg.id === modelMsgId 
            ? { ...msg, text: 'Failed to connect to AI service. Please make sure the Python backend service is running.', status: 'done' }
            : msg
        ))
      }
    } finally {
      abortControllerRef.current = null
      setIsTyping(false)
    }

  }

  const handleStop = async () => {
    if (!isTyping) return
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
    setIsTyping(false)
    setMessages(prev => {
      const next = [...prev]
      for (let i = next.length - 1; i >= 0; i--) {
        const msg = next[i]
        if (msg.role === 'model' && msg.status && msg.status !== 'done') {
          next[i] = { ...msg, status: 'done' }
          break
        }
      }
      return next
    })
    try {
      await fetch('http://127.0.0.1:8000/stop', {
        method: 'POST'
      })
    } catch {}
  }

  if (!isOpen) return null

  const hasMessages = messages.length > 1 || (messages.length === 1 && messages[0].role === 'user')

  return (
    <div className="h-full w-full bg-white flex flex-col border-l border-gray-200">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
        <div className="flex items-center gap-2 text-gray-700">
          <BotIcon className="w-4 h-4" />
          <span className="text-sm font-medium">Web Assistant</span>
        </div>
        <div className="flex items-center gap-2 text-gray-500">
          <button className="p-1 hover:bg-gray-200/70 rounded-full">
            <span className="text-lg leading-none">···</span>
          </button>
          <button
            onClick={onClose}
            className="p-1 hover:bg-gray-200/70 rounded-full"
          >
            <XIcon className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Content Area - Show greeting if no messages, otherwise show chat */}
      <div className="flex-1 px-8 pt-10 pb-6 overflow-y-auto">
        {!hasMessages ? (
          <p className="text-2xl font-semibold text-gray-800">
            Hello, what would you like to do today?
          </p>
        ) : (
          <div className="space-y-4">
            {messages.map((msg) => (
              <div key={msg.id} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`
                  ${msg.role === 'user' 
                    ? 'max-w-[85%] rounded-2xl px-4 py-2.5 text-sm shadow-sm bg-indigo-600 text-white rounded-br-none' 
                    : 'w-full text-sm text-gray-700'}
                `}>
                  {/* 截图消息：图片宽度为对话框宽度的一半，高度自适应，等比例缩放 */}
                  {msg.image && msg.role === 'model' && (
                    <div className="flex justify-start">
                      <img
                        src={msg.image}
                        alt="Page screenshot"
                        className="max-w-[50%] h-auto rounded-xl border border-gray-200 shadow-sm"
                      />
                    </div>
                  )}
                  {/* 文本消息 */}
                  {msg.text && (
                    <div>
                      {msg.text}
                    </div>
                  )}
                  {/* 状态占位文案，仅在无文本时显示 */}
                  {!msg.text && !msg.image && msg.status && (
                    <span className="text-gray-500">
                      {/* 只保留 Analyzing page... 的占位文案 */}
                      {msg.status === 'recognizing' && 'Analyzing page...'}
                    </span>
                  )}
                </div>
              </div>
            ))}
            {isTyping && (
              <div className="flex justify-start">
                <div className="bg-white border border-gray-100 rounded-2xl px-4 py-3 rounded-bl-none flex space-x-1">
                  <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '0ms'}}></div>
                  <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '150ms'}}></div>
                  <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '300ms'}}></div>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>
        )}
      </div>

      {/* Bottom input area */}
      <div className="px-5 pb-6">
        <form onSubmit={handleSubmit} className="w-full bg-white rounded-2xl border border-gray-200 shadow-sm flex flex-col">
          {/* Input field */}
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Type a message or choose a suggestion"
            className="w-full bg-transparent px-4 pt-3 pb-2 text-sm text-gray-800 outline-none placeholder:text-gray-400 border-none"
          />
          
          {/* Bottom buttons row inside the input container */}
          <div className="flex items-center justify-between px-2 pb-2">
            <div className="flex items-center gap-2">
              <button 
                type="button"
                className="w-8 h-8 rounded-full border border-gray-300 bg-white flex items-center justify-center text-gray-700 text-lg hover:bg-gray-50 transition-colors"
              >
                +
              </button>
              <button 
                type="button"
                className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white text-xs text-gray-700 hover:bg-gray-50 transition-colors flex items-center gap-1"
              >
                <span>Smart</span>
                <span className="text-[10px]">▾</span>
              </button>
            </div>
            <button 
              type="submit"
              disabled={!input.trim() && !isTyping}
              className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                isTyping 
                  ? 'bg-[#b4afff] hover:bg-[#a39eff] disabled:opacity-100 disabled:cursor-pointer' 
                  : input.trim()
                    ? 'bg-[#b4afff] hover:bg-[#a39eff] text-[#5C4033]'
                    : 'bg-gray-800 hover:bg-gray-900 disabled:opacity-40 disabled:cursor-not-allowed text-white'
              }`}
              title={isTyping ? "Stop" : "Send"}
              onClick={(e) => {
                if (isTyping) {
                  e.preventDefault()
                  handleStop()
                }
              }}
            >
              {isTyping ? (
                <div className="w-3 h-3 bg-[#5C4033] rounded-sm"></div>
              ) : (
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                  <path d="M12 19V5M5 12l7-7 7 7"/>
                </svg>
              )}
            </button>
          </div>
        </form>
      </div>
      <QuotaModal isOpen={isQuotaOpen} onClose={() => setIsQuotaOpen(false)} />
    </div>
  )
}

export default Sidebar
