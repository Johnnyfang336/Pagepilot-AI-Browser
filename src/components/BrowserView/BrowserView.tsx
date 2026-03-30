import type React from 'react'
import { useEffect, useRef } from 'react'
import { Tab } from '../../../electron/types'
import './BrowserView.css'

declare global {
  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<React.WebViewHTMLAttributes<HTMLWebViewElement>, HTMLWebViewElement>
    }
  }
}

interface BrowserViewProps {
  tabId: number
  onUpdateTab: (tabId: string, updates: Partial<Tab>) => void
  isSidebarOpen: boolean
  isActive: boolean
}

export default function BrowserView({ tabId, onUpdateTab, isSidebarOpen, isActive }: BrowserViewProps) {
  const webviewRef = useRef<any>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const tabIdStr = tabId.toString()

  useEffect(() => {
    const webview = webviewRef.current
    if (!window.electronAPI || !webview) return
    try {
      if (typeof webview.setAttribute === 'function' && typeof webview.hasAttribute === 'function') {
        const hadAllowPopups = webview.hasAttribute('allowpopups')
        if (!hadAllowPopups) {
          webview.setAttribute('allowpopups', '')
        }
      }
    } catch {}

    if (!webview.src) {
      try {
        webview.src = 'about:blank'
      } catch {}
    }

    const registerWebContents = () => {
      try {
        const id = typeof webview.getWebContentsId === 'function' ? webview.getWebContentsId() : undefined
        if (typeof id === 'number' && Number.isFinite(id)) {
          window.electronAPI.registerWebview(tabId, id).catch(() => {})
          return true
        }
      } catch {}
      return false
    }

    let registerInterval: number | undefined

    const injectFitWidthStyle = () => {
      try {
        if (typeof webview.executeJavaScript !== 'function') return
        const code = `
          (function() {
            try {
              var id = '__pagepilot_fit_width_style__';
              if (document.getElementById(id)) return;
              var style = document.createElement('style');
              style.id = id;
              style.textContent = [
                'html, body {',
                '  max-width: 100vw !important;',
                '  overflow-x: hidden !important;',
                '}',
                'body {',
                '  margin-left: auto !important;',
                '  margin-right: auto !important;',
                '}'
              ].join('\\n');
              document.documentElement.appendChild(style);
            } catch (e) {}
          })();
        `
        webview.executeJavaScript(code, false).catch(() => {})
      } catch {}
    }

    const startRegisterPolling = () => {
      if (registerInterval !== undefined) return
      registerInterval = window.setInterval(() => {
        const ok = registerWebContents()
        if (ok && registerInterval !== undefined) {
          window.clearInterval(registerInterval)
          registerInterval = undefined
        }
      }, 200)
    }

    const handleDomReady = () => {
      registerWebContents()
      injectFitWidthStyle()
    }

    const handleDidStartLoading = () => {
      onUpdateTab(tabIdStr, { loading: true, isLoading: true })
    }

    const handleDidStopLoading = () => {
      onUpdateTab(tabIdStr, { loading: false, isLoading: false })
    }

    const handlePageTitleUpdated = (event: any) => {
      const title = event && typeof event.title === 'string' ? event.title : ''
      if (title) {
        onUpdateTab(tabIdStr, { title })
      }
    }

    const handleFaviconUpdated = (event: any) => {
      const favicons = event && Array.isArray(event.favicons) ? event.favicons as string[] : []
      if (favicons.length > 0) {
        onUpdateTab(tabIdStr, { favicon: favicons[0] })
      }
    }

    const updateUrlAndHistory = () => {
      try {
        const url = typeof webview.getURL === 'function' ? webview.getURL() : ''
        const canGoBack = typeof webview.canGoBack === 'function' ? webview.canGoBack() : false
        const canGoForward = typeof webview.canGoForward === 'function' ? webview.canGoForward() : false
        const updates: Partial<Tab> = {
          url,
          canGoBack,
          canGoForward
        }
        if (url && url !== 'about:blank') {
          updates.loading = false
          updates.isLoading = false
        }
        onUpdateTab(tabIdStr, updates)
      } catch {}
    }

    const handleNewWindow = (event: any) => {
      const url = event && typeof event.url === 'string' ? event.url : ''
      const disposition = event && typeof event.disposition === 'string' ? event.disposition : ''
      if (event && typeof event.preventDefault === 'function') {
        try {
          event.preventDefault()
        } catch {}
      }
      if (url && window.electronAPI) {
        window.electronAPI.openURLInNewTab({ url }).catch(() => {})
      }
    }

    const handleDidCreateWindow = (event: any) => {
      const url = event && typeof event.url === 'string' ? event.url : ''
      if (url && window.electronAPI) {
        window.electronAPI.openURLInNewTab({ url }).catch(() => {})
      }
      try {
        const guest = event && event.newGuest
        if (guest && typeof guest.destroy === 'function') {
          guest.destroy()
        }
      } catch {}
    }

    registerWebContents()
    startRegisterPolling()
    webview.addEventListener('dom-ready', handleDomReady)
    webview.addEventListener('did-start-loading', handleDidStartLoading)
    webview.addEventListener('did-stop-loading', handleDidStopLoading)
    webview.addEventListener('page-title-updated', handlePageTitleUpdated)
    webview.addEventListener('page-favicon-updated', handleFaviconUpdated)
    if (typeof webview.setWindowOpenHandler === 'function') {
      try {
        webview.setWindowOpenHandler(({ url }: { url: string }) => {
          if (url && window.electronAPI) {
            window.electronAPI.openURLInNewTab({ url }).catch(() => {})
          }
          return { action: 'deny' }
        })
      } catch {}
    }

    webview.addEventListener('did-navigate', updateUrlAndHistory)
    webview.addEventListener('did-navigate-in-page', updateUrlAndHistory)
    webview.addEventListener('new-window', handleNewWindow)
    webview.addEventListener('did-create-window', handleDidCreateWindow)

    const interval = setInterval(() => {
      updateUrlAndHistory()
    }, 500)

    return () => {
      clearInterval(interval)
      if (registerInterval !== undefined) {
        window.clearInterval(registerInterval)
        registerInterval = undefined
      }
      webview.removeEventListener('dom-ready', handleDomReady)
      webview.removeEventListener('did-start-loading', handleDidStartLoading)
      webview.removeEventListener('did-stop-loading', handleDidStopLoading)
      webview.removeEventListener('page-title-updated', handlePageTitleUpdated)
      webview.removeEventListener('page-favicon-updated', handleFaviconUpdated)
      webview.removeEventListener('did-navigate', updateUrlAndHistory)
      webview.removeEventListener('did-navigate-in-page', updateUrlAndHistory)
      webview.removeEventListener('new-window', handleNewWindow)
      webview.removeEventListener('did-create-window', handleDidCreateWindow)
      window.electronAPI.unregisterWebview(tabId).catch(() => {})
    }
  }, [tabId, tabIdStr, onUpdateTab])

  useEffect(() => {
    const webview = webviewRef.current
    if (!webview || typeof webview.setZoomFactor !== 'function') return
    const factor = isSidebarOpen ? 0.85 : 1
    try {
      webview.setZoomFactor(factor)
    } catch {}
  }, [isSidebarOpen, tabId])

  return (
    <div className={`browser-view-container${isActive ? '' : ' is-hidden'}`} ref={containerRef}>
      <webview ref={webviewRef} />
    </div>
  )
}
