import { contextBridge, ipcRenderer } from 'electron'

// 暴露受保护的方法给渲染进程
contextBridge.exposeInMainWorld('electronAPI', {
  // BrowserView 操作
  createBrowserView: (tabId: number, bounds: { x: number; y: number; width: number; height: number }) =>
    ipcRenderer.invoke('create-browser-view', { tabId, bounds }),
  
  registerWebview: (tabId: number, webContentsId: number) =>
    ipcRenderer.invoke('register-webview', { tabId, webContentsId }),
  
  unregisterWebview: (tabId: number) =>
    ipcRenderer.invoke('unregister-webview', { tabId }),
  
  loadURL: (tabId: number, url: string) =>
    ipcRenderer.invoke('load-url', { tabId, url }),
  
  goBack: (tabId: number) =>
    ipcRenderer.invoke('go-back', { tabId }),
  
  goForward: (tabId: number) =>
    ipcRenderer.invoke('go-forward', { tabId }),
  
  reload: (tabId: number) =>
    ipcRenderer.invoke('reload', { tabId }),
  
  stop: (tabId: number) =>
    ipcRenderer.invoke('stop', { tabId }),
  
  updateBrowserViewBounds: (tabId: number, bounds: { x: number; y: number; width: number; height: number }) =>
    ipcRenderer.invoke('update-browser-view-bounds', { tabId, bounds }),
  
  closeBrowserView: (tabId: number) =>
    ipcRenderer.invoke('close-browser-view', { tabId }),
  
  getURL: (tabId: number) =>
    ipcRenderer.invoke('get-url', { tabId }),
  
  canGoBack: (tabId: number) =>
    ipcRenderer.invoke('can-go-back', { tabId }),
  
  canGoForward: (tabId: number) =>
    ipcRenderer.invoke('can-go-forward', { tabId }),

  getPageContent: (tabId: number) =>
    ipcRenderer.invoke('get-page-content', { tabId }),

  openURLInNewTab: (payload: { url: string }) =>
    ipcRenderer.invoke('open-url-in-new-tab', payload),

  getCurrentTabId: () =>
    ipcRenderer.invoke('get-current-tab-id'),

  startSilentUpdate: () =>
    ipcRenderer.invoke('start-silent-update'),

  // 事件监听
  onWebViewLoading: (callback: (data: { windowId: number; tabId: number; loading: boolean }) => void) => {
    ipcRenderer.on('webview-loading', (_, data) => callback(data))
  },

  onWebViewTitle: (callback: (data: { windowId: number; tabId: number; title: string }) => void) => {
    ipcRenderer.on('webview-title', (_, data) => callback(data))
  },

  onWebViewFavicon: (callback: (data: { windowId: number; tabId: number; favicons: string[] }) => void) => {
    ipcRenderer.on('webview-favicon', (_, data) => callback(data))
  },

  onWebViewError: (callback: (data: { windowId: number; tabId: number; code: number; description: string; url: string }) => void) => {
    ipcRenderer.on('webview-error', (_, data) => callback(data))
  },

  onOpenNewTab: (callback: (data: { url: string }) => void) => {
    ipcRenderer.on('open-url-in-new-tab', (_, data) => callback(data))
  },

  // 窗口控制
  minimize: () => ipcRenderer.invoke('window-minimize'),
  maximize: () => ipcRenderer.invoke('window-maximize'),
  close: () => ipcRenderer.invoke('window-close'),

  // 移除事件监听
  removeAllListeners: (channel: string) => {
    ipcRenderer.removeAllListeners(channel)
  }
})

// 类型声明
export type ElectronAPI = {
  createBrowserView: (tabId: number, bounds: { x: number; y: number; width: number; height: number }) => Promise<{ success: boolean; tabId: number }>
  registerWebview: (tabId: number, webContentsId: number) => Promise<{ success: boolean }>
  unregisterWebview: (tabId: number) => Promise<{ success: boolean }>
  loadURL: (tabId: number, url: string) => Promise<{ success: boolean }>
  goBack: (tabId: number) => Promise<{ success: boolean }>
  goForward: (tabId: number) => Promise<{ success: boolean }>
  reload: (tabId: number) => Promise<{ success: boolean }>
  stop: (tabId: number) => Promise<{ success: boolean }>
  updateBrowserViewBounds: (tabId: number, bounds: { x: number; y: number; width: number; height: number }) => Promise<{ success: boolean }>
  closeBrowserView: (tabId: number) => Promise<{ success: boolean }>
  getURL: (tabId: number) => Promise<{ success: boolean; url: string }>
  canGoBack: (tabId: number) => Promise<{ success: boolean; canGoBack: boolean }>
  canGoForward: (tabId: number) => Promise<{ success: boolean; canGoForward: boolean }>
  getPageContent: (tabId: number) => Promise<{ success: boolean; content?: string; title?: string; subtitle?: string; body?: string; error?: string }>
  getCurrentTabId: () => Promise<{ success: boolean; tabId: number | null }>
  openURLInNewTab: (payload: { url: string }) => Promise<{ success: boolean }>
  startSilentUpdate: () => Promise<{ success: boolean; reason?: 'no_update' | 'error' }>
  onWebViewLoading: (callback: (data: { windowId: number; tabId: number; loading: boolean }) => void) => void
  onWebViewTitle: (callback: (data: { windowId: number; tabId: number; title: string }) => void) => void
  onWebViewFavicon: (callback: (data: { windowId: number; tabId: number; favicons: string[] }) => void) => void
  onWebViewError: (callback: (data: { windowId: number; tabId: number; code: number; description: string; url: string }) => void) => void
  onOpenNewTab: (callback: (data: { url: string }) => void) => void
  minimize: () => Promise<void>
  maximize: () => Promise<void>
  close: () => Promise<void>
  removeAllListeners: (channel: string) => void
}

declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}
