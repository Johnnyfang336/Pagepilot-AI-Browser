import React, { useState, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { GlobeIcon } from '../Icons'

export interface Bookmark {
  id: string
  title: string
  url: string
  favicon?: string
}

interface BookmarkBarProps {
  bookmarks: Bookmark[]
  onNavigate?: (url: string) => void
  onOpenInNewTab?: (url: string) => void
  onDelete?: (id: string) => void
}

const BookmarkBar: React.FC<BookmarkBarProps> = ({ 
  bookmarks, 
  onNavigate, 
  onOpenInNewTab,
  onDelete 
}) => {
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; bookmarkId: string } | null>(null)
  const [failedFavicons, setFailedFavicons] = useState<Set<string>>(new Set())
  const [imageErrors, setImageErrors] = useState<Set<string>>(new Set())
  const contextMenuRef = useRef<HTMLDivElement>(null)

  // 如果没有书签，不显示书签行
  if (!bookmarks || bookmarks.length === 0) {
    return null
  }

  const handleClick = (url: string) => {
    if (onNavigate) {
      onNavigate(url)
    }
  }

  const handleContextMenu = (e: React.MouseEvent, bookmarkId: string) => {
    e.preventDefault()
    e.stopPropagation()
    setContextMenu({ x: e.clientX, y: e.clientY, bookmarkId })
  }

  const handleContextMenuAction = (e: React.MouseEvent, action: 'open' | 'delete', bookmarkId: string) => {
    e.preventDefault()
    e.stopPropagation()
    
    const bookmark = bookmarks.find(b => b.id === bookmarkId)
    if (!bookmark) return

    if (action === 'open' && onOpenInNewTab) {
      onOpenInNewTab(bookmark.url)
    } else if (action === 'delete' && onDelete) {
      onDelete(bookmarkId)
    }
    
    setContextMenu(null)
  }

  // 点击外部关闭右键菜单
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu(null)
      }
    }

    // 使用 setTimeout 确保在下一个事件循环中注册，避免立即触发
    if (contextMenu) {
      const timeoutId = setTimeout(() => {
        document.addEventListener('click', handleClickOutside, true)
      }, 0)
      
      return () => {
        clearTimeout(timeoutId)
        document.removeEventListener('click', handleClickOutside, true)
      }
    }
  }, [contextMenu])

  // 获取favicon URL
  const getFaviconUrl = (bookmark: Bookmark): string | null => {
    if (bookmark.favicon) {
      return bookmark.favicon
    }
    // 如果没有favicon，尝试从URL获取
    try {
      const url = new URL(bookmark.url)
      const faviconUrl = `${url.protocol}//${url.host}/favicon.ico`
      // 如果这个favicon之前加载失败过，返回null
      if (failedFavicons.has(faviconUrl)) {
        return null
      }
      return faviconUrl
    } catch {
      return null
    }
  }

  const handleFaviconError = (url: string) => {
    setFailedFavicons(prev => new Set(prev).add(url))
  }

  return (
    <>
      <div className="h-6 bg-[#e5e1ff] px-3 flex items-center gap-3 overflow-x-auto no-scrollbar">
        {bookmarks.map((bookmark) => {
          const faviconUrl = getFaviconUrl(bookmark)
          const showFavicon = faviconUrl !== null && !imageErrors.has(bookmark.id)
          
          return (
            <button
              key={bookmark.id}
              onClick={() => handleClick(bookmark.url)}
              onContextMenu={(e) => handleContextMenu(e, bookmark.id)}
              className="flex items-center gap-1 px-2.5 pt-1 pb-0 rounded hover:bg-[#d2cbff] transition-colors text-gray-900 hover:text-black text-[11px] whitespace-nowrap relative"
            >
              {showFavicon ? (
                <img 
                  src={faviconUrl!} 
                  alt="" 
                  className="w-3 h-3 flex-shrink-0"
                  onError={() => {
                    handleFaviconError(faviconUrl!)
                    setImageErrors(prev => new Set(prev).add(bookmark.id))
                  }}
                />
              ) : (
                <GlobeIcon className="w-3 h-3 text-[#5c5f73] flex-shrink-0" />
              )}
              <span className="truncate max-w-[150px]">{bookmark.title}</span>
            </button>
          )
        })}
      </div>

      {/* 右键菜单 - 使用 Portal 渲染到 body，确保显示在最顶层 */}
      {contextMenu && createPortal(
        <div
          ref={contextMenuRef}
          className="fixed bg-white border border-gray-200 rounded-sm shadow-lg py-0 z-[9999] min-w-[100px]"
          style={{
            left: `${contextMenu.x}px`,
            top: `${contextMenu.y}px`
          }}
        >
          <button
            onClick={(e) => handleContextMenuAction(e, 'open', contextMenu.bookmarkId)}
            className="w-full text-left px-2 py-1 text-[11px] text-gray-700 hover:bg-gray-100 transition-colors"
          >
            Open in New Tab
          </button>
          <button
            onClick={(e) => handleContextMenuAction(e, 'delete', contextMenu.bookmarkId)}
            className="w-full text-left px-2 py-1 text-[11px] text-red-600 hover:bg-gray-100 transition-colors"
          >
            Delete
          </button>
        </div>,
        document.body
      )}
    </>
  )
}

export default BookmarkBar



