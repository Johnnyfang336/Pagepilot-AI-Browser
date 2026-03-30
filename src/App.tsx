import { useState, useEffect, useRef } from 'react'
import TabStrip from './components/TabStrip/TabStrip'
import AddressBar from './components/AddressBar/AddressBar'
import BrowserView from './components/BrowserView/BrowserView'
import Sidebar from './components/Sidebar/Sidebar'
import WindowControls from './components/WindowControls/WindowControls'
import Settings from './components/Settings/Settings'
import AboutModal from './components/AboutModal/AboutModal'
import AuthModal from './components/AuthModal/AuthModal'
import BookmarkBar, { Bookmark } from './components/BookmarkBar/BookmarkBar'
import { Tab } from '../../electron/types'
import './App.css'
import { login } from './api/auth'
import { fetchQuota, saveQuotaToStorage } from './api/quota'
import { log, warn, error as logError } from '../log_utils'

function sanitizeInputUrl(input: string): string {
  let value = input.trim()
  if (value.length >= 2) {
    const first = value[0]
    const last = value[value.length - 1]
    if (
      (first === '`' && last === '`') ||
      (first === '"' && last === '"') ||
      (first === "'" && last === "'")
    ) {
      value = value.slice(1, -1).trim()
    }
  }
  return value
}

function App() {
  const [tabs, setTabs] = useState<Tab[]>([])
  const [activeTabId, setActiveTabId] = useState<string | null>(null)
  const [isSidebarOpen, setIsSidebarOpen] = useState(false)
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const [isAboutOpen, setIsAboutOpen] = useState(false)
  const [isAuthOpen, setIsAuthOpen] = useState(false)
  const [sidebarInitialMessage, setSidebarInitialMessage] = useState<string | null>(null)
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([])
  const bookmarksRef = useRef<Bookmark[]>([])
  const [currentUser, setCurrentUser] = useState<string | null>(null)

  // 从localStorage加载书签
  useEffect(() => {
    const savedBookmarks = localStorage.getItem('bookmarks')
    if (savedBookmarks) {
      try {
        const parsed = JSON.parse(savedBookmarks)
        setBookmarks(parsed)
        bookmarksRef.current = parsed
      } catch (e) {
        logError('Failed to load bookmarks:', e)
      }
    }
  }, [])

  // 从 localStorage 恢复登录状态并尝试自动登录获取最新 access_token
  useEffect(() => {
    let cancelled = false

    const tryAutoLogin = async () => {
      try {
        const savedUsername = localStorage.getItem('pagepilot_auth_username')
        const savedPassword = localStorage.getItem('pagepilot_auth_password')

        if (!savedUsername || !savedPassword) {
          if (!cancelled) {
            setCurrentUser(null)
            localStorage.removeItem('access_token')
          }
          return
        }

        const result = await login({ username: savedUsername, password: savedPassword })

        if (cancelled) return

        if (result.access_token) {
          localStorage.setItem('access_token', result.access_token)
          setCurrentUser(savedUsername)
          try {
            const quotaResult = await fetchQuota()
            if (!cancelled && typeof quotaResult?.quota === 'number') {
              saveQuotaToStorage(quotaResult.quota)
            }
          } catch {
            // ignore quota errors during auto login
          }
        } else {
          localStorage.removeItem('access_token')
          setCurrentUser(null)
        }
      } catch {
        if (!cancelled) {
          localStorage.removeItem('access_token')
          setCurrentUser(null)
        }
      }
    }

    void tryAutoLogin()

    return () => {
      cancelled = true
    }
  }, [])

  // 保存书签到localStorage
  const saveBookmarks = (newBookmarks: Bookmark[]) => {
    setBookmarks(newBookmarks)
    bookmarksRef.current = newBookmarks
    localStorage.setItem('bookmarks', JSON.stringify(newBookmarks))
  }

  // 添加书签
  const handleAddBookmark = (url: string, title: string, favicon?: string) => {
    // 检查是否已存在
    const existingBookmark = bookmarks.find(b => b.url === url)
    if (existingBookmark) {
      return // 已存在，不重复添加
    }

    const newBookmark: Bookmark = {
      id: Date.now().toString(),
      title: title || url,
      url: url,
      favicon: favicon
    }
    saveBookmarks([...bookmarks, newBookmark])
  }

  // 删除书签
  const handleDeleteBookmark = (id: string) => {
    saveBookmarks(bookmarks.filter(b => b.id !== id))
  }

  // 在新标签页中打开书签
  const handleOpenBookmarkInNewTab = (url: string) => {
    if (window.electronAPI) {
      window.electronAPI.openURLInNewTab({ url })
    }
  }

  // 检查URL是否已收藏
  const isBookmarked = (url: string): boolean => {
    return bookmarks.some(b => b.url === url)
  }

  // 初始化第一个标签页
  useEffect(() => {
    const newTab: Tab = {
      id: Date.now().toString(),
      title: 'New Tab',
      url: '',
      loading: false,
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
      type: 'new-tab'
    }
    setTabs([newTab])
    setActiveTabId(newTab.id)
  }, [])

  useEffect(() => {
    if (!window.electronAPI) return

    const handler = (data: { url: string }) => {
      const cleaned = sanitizeInputUrl(data.url || '')
      const normalizedUrl = cleaned.startsWith('http') ? cleaned : `https://${cleaned}`
      const title = normalizedUrl.replace('https://', '').replace('http://', '').split('/')[0]
      const id = Date.now().toString()

      const newTab: Tab = {
        id,
        title,
        url: normalizedUrl,
        loading: true,
        isLoading: true,
        canGoBack: false,
        canGoForward: false,
        type: 'web'
      }

      setTabs(prev => [...prev, newTab])
      setActiveTabId(id)

      if (window.electronAPI) {
        setTimeout(() => {
          window.electronAPI.loadURL(parseInt(id), normalizedUrl).catch(err => {
            logError('Failed to load URL from new tab:', err)
          })
        }, 200)
      }
    }

    window.electronAPI.onOpenNewTab(handler)

    return () => {
      window.electronAPI.removeAllListeners('open-url-in-new-tab')
    }
  }, [])


  const activeTab = tabs.find(tab => tab.id === activeTabId) || tabs[0]

  const handleCreateTab = () => {
    const newTab: Tab = {
      id: Date.now().toString(),
      title: 'New Tab',
      url: '',
      loading: false,
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
      type: 'new-tab'
    }
    setTabs([...tabs, newTab])
    setActiveTabId(newTab.id)
  }

  const handleCloseTab = (tabId: string, e: React.MouseEvent) => {
    e.stopPropagation()
    if (tabs.length === 1) return // Don't close last tab
    
    const newTabs = tabs.filter(tab => tab.id !== tabId)
    setTabs(newTabs)
    
    if (activeTabId === tabId) {
      setActiveTabId(newTabs[newTabs.length - 1].id)
    }

    if (window.electronAPI) {
      window.electronAPI.closeBrowserView(parseInt(tabId)).catch(err => {
        logError('Failed to close BrowserView for tab:', tabId, err)
      })
    }
  }

  const handleSwitchTab = (tabId: string) => {
    setActiveTabId(tabId)
  }

  const handleUpdateTab = (tabId: string, updates: Partial<Tab>) => {
    setTabs(prevTabs =>
      prevTabs.map(tab => {
        if (tab.id !== tabId) return tab
        const next: Tab = { ...tab, ...updates }
        if (updates.url && updates.url !== tab.url) {
          next.favicon = undefined
        }
        return next
      })
    )
  }

  const handleNavigate = (url: string) => {
    if (!activeTabId) return

    let navigateUrl = sanitizeInputUrl(url)
    let type: Tab['type'] = 'web'
    let title = url

    // Basic heuristic: if it doesn't look like a URL, treat as search
    const isUrl = /^(http|https):\/\/[^ "]+$/.test(navigateUrl) || (navigateUrl.includes('.') && !navigateUrl.includes(' '))

    if (!isUrl) {
      navigateUrl = `https://www.bing.com/search?q=${encodeURIComponent(navigateUrl)}`
      title = `${url} - Search`
    } else {
      if (!navigateUrl.startsWith('http')) {
        navigateUrl = `https://${navigateUrl}`
      }
      title = navigateUrl.replace('https://', '').replace('http://', '').split('/')[0]
    }

    handleUpdateTab(activeTabId, { 
      url: navigateUrl, 
      title, 
      type, 
      loading: true,
      isLoading: true
    })

    if (window.electronAPI) {
      const tabIdNum = parseInt(activeTabId)
      const doNavigate = (retry: boolean) => {
        log('navigate request', { tabId: activeTabId, url: navigateUrl, retry })
        window.electronAPI.loadURL(tabIdNum, navigateUrl).then((res) => {
          if (!res?.success) {
            if (!retry) {
              warn('navigate first attempt failed, retrying...', res)
              setTimeout(() => doNavigate(true), 200)
              return
            }
            logError('navigate failed', res)
            handleUpdateTab(activeTabId, { 
              loading: false,
              isLoading: false,
              title: 'Failed to load page'
            })
          }
        }).catch(err => {
          logError('Failed to load URL:', err)
          handleUpdateTab(activeTabId, { 
            loading: false,
            isLoading: false,
            title: 'Failed to load page'
          })
        })
      }
      setTimeout(() => doNavigate(false), 200)
    }
  }

  const handleGoBack = () => {
    if (activeTabId && window.electronAPI) {
      window.electronAPI.goBack(parseInt(activeTabId))
    }
  }

  const handleGoForward = () => {
    if (activeTabId && window.electronAPI) {
      window.electronAPI.goForward(parseInt(activeTabId))
    }
  }

  const handleReload = () => {
    if (activeTabId && window.electronAPI) {
      handleUpdateTab(activeTabId, { loading: true, isLoading: true })
      window.electronAPI.reload(parseInt(activeTabId))
      // 网页加载完成后，BrowserView 组件会通过 onWebViewLoading 事件自动更新 isLoading 状态
    }
  }

  const handleSummarize = async () => {
    if (!activeTabId || !window.electronAPI) return

    const tabId = parseInt(activeTabId)
    
    try {
      // 获取网页内容
      const contentResult = await window.electronAPI.getPageContent(tabId)
      
      if (!contentResult.success || !contentResult.content) {
        setSidebarInitialMessage('Failed to extract page content. Please make sure the page is fully loaded.')
        setIsSidebarOpen(true)
        return
      }

      setSidebarInitialMessage('')
      setIsSidebarOpen(true)

      // 调用 AI 服务进行总结（流式）
      const response = await fetch('http://127.0.0.1:8000/summarize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          content: contentResult.content,
          title: contentResult.title || '',
          subtitle: contentResult.subtitle || ''
        })
      })

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }

      const reader = response.body?.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let summaryText = ''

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
          if (!line.startsWith('data: ')) continue
          const raw = line.slice(6)
          try {
            const data = JSON.parse(raw) as { type?: string; content?: string; message?: string }
            if (data.type === 'replying' && data.content) {
              summaryText += data.content
              setSidebarInitialMessage(summaryText)
            } else if (data.type === 'error') {
              setSidebarInitialMessage(summaryText || 'Failed to generate summary.')
            }
          } catch {}
        }
      }
    } catch (error) {
      logError('Error summarizing page:', error)
      setSidebarInitialMessage('Failed to summarize the page. Please check if the AI service is running and the page is fully loaded.')
      setIsSidebarOpen(true)
    }
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#c1b7ff] text-black font-sans selection:bg-purple-400/40">
      
      {/* Main Browser Window */}
      <div className="flex-1 flex flex-col h-full relative z-10">
        
        {/* Top Bar: Tabs + Window Controls (Purple like Edge) */}
        <div
          className="w-full bg-[#b4afff] flex flex-col shadow-lg z-50 -webkit-app-region-drag"
          style={{ width: '100vw', maxWidth: '100vw', overflow: 'hidden' }}
        >
          <div
            className="relative w-full overflow-hidden -webkit-app-region-no-drag"
            style={{ width: '100%', maxWidth: '100%', overflow: 'hidden' }}
          >
            <div className="w-full min-w-0 px-2 pr-[132px] overflow-hidden">
              <TabStrip 
                tabs={tabs} 
                activeTabId={activeTabId} 
                onSwitchTab={handleSwitchTab} 
                onCloseTab={handleCloseTab} 
                onNewTab={handleCreateTab}
              />
            </div>
            <div className="absolute right-0 top-0 flex items-center h-full flex-shrink-0">
              <WindowControls />
            </div>
          </div>
        </div>

        {/* Navigation & Bookmark Area (Light purple with outline) */}
        <div className="w-full bg-[#e5e1ff] border-b border-[#c7c0ff] flex flex-col -webkit-app-region-no-drag">
          <div className="px-2 pt-2 pb-1">
            <AddressBar 
              url={activeTab?.url || ''} 
              onNavigate={handleNavigate} 
              isLoading={activeTab?.isLoading || false}
              onRefresh={handleReload}
              canGoBack={activeTab?.canGoBack || false}
              canGoForward={activeTab?.canGoForward || false}
              onGoBack={handleGoBack}
              onGoForward={handleGoForward}
              onSettingsClick={() => setIsSettingsOpen(true)}
              onAboutClick={() => setIsAboutOpen(true)}
              onLoginClick={() => setIsAuthOpen(true)}
              onSummarizeClick={handleSummarize}
              onAssistantClick={() => setIsSidebarOpen(true)}
              onAddBookmark={handleAddBookmark}
              isBookmarked={isBookmarked(activeTab?.url || '')}
              currentUrl={activeTab?.url || ''}
              currentTitle={activeTab?.title || ''}
              currentFavicon={activeTab?.favicon}
              currentUser={currentUser}
            />
          </div>

          {bookmarks.length > 0 && (
            <div className="px-2 pb-2">
              <BookmarkBar 
                bookmarks={bookmarks}
                onNavigate={handleNavigate}
                onOpenInNewTab={handleOpenBookmarkInNewTab}
                onDelete={handleDeleteBookmark}
              />
            </div>
          )}
        </div>

        {/* Web Content Area + Assistant Panel */}
        <div className="flex-1 relative bg-white overflow-hidden shadow-inner flex">
          {/* Main web view area */}
          <div className="flex-1 relative">
            {tabs.map(tab => (
              <BrowserView
                key={tab.id}
                tabId={parseInt(tab.id)}
                onUpdateTab={handleUpdateTab}
                isSidebarOpen={isSidebarOpen}
                isActive={tab.id === activeTabId}
              />
            ))}
          </div>

          {/* Side Panel (Collapsible, 1/4 width, under top bars) */}
          <div className={`${isSidebarOpen ? 'w-1/4 min-w-[320px] max-w-[420px] border-l border-gray-200 shadow-[0_0_0_1px_rgba(0,0,0,0.02)]' : 'w-0'} transition-all duration-300 ease-in-out relative z-20 overflow-hidden flex-shrink-0`}>
            <Sidebar 
              isOpen={isSidebarOpen} 
              onClose={() => {
                setIsSidebarOpen(false)
                setSidebarInitialMessage(null)
              }}
              initialMessage={sidebarInitialMessage}
              currentUser={currentUser}
              onRequireAuth={() => {
                setIsAuthOpen(true)
              }}
            />
          </div>
        </div>
      </div>

      {/* Settings Modal */}
      <Settings isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
      <AboutModal isOpen={isAboutOpen} onClose={() => setIsAboutOpen(false)} />
      <AuthModal
        isOpen={isAuthOpen}
        onClose={() => setIsAuthOpen(false)}
        onLoginSuccess={(username) => {
          setCurrentUser(username)
        }}
      />

    </div>
  )
}

export default App
