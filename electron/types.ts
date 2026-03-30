export interface Tab {
  id: string
  title: string
  url: string
  favicon?: string
  loading: boolean
  isLoading: boolean
  canGoBack: boolean
  canGoForward: boolean
  type: 'new-tab' | 'web' | 'ai-search'
  content?: string
}

export interface BrowserViewBounds {
  x: number
  y: number
  width: number
  height: number
}

