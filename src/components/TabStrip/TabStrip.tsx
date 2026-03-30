import React, { useState } from 'react'
import { Tab } from '../../../electron/types'
import { XIcon, PlusIcon, GlobeIcon, SparklesIcon, HomeIcon } from '../Icons'

interface TabStripProps {
  tabs: Tab[]
  activeTabId: string | null
  onSwitchTab: (id: string) => void
  onCloseTab: (id: string, e: React.MouseEvent) => void
  onNewTab: () => void
}

const TabStrip: React.FC<TabStripProps> = ({ tabs, activeTabId, onSwitchTab, onCloseTab, onNewTab }) => {
  const [failedFavicons, setFailedFavicons] = useState<Set<string>>(new Set())

  // 获取favicon URL
  const getFaviconUrl = (tab: Tab): string | null => {
    if (tab.favicon) {
      return tab.favicon
    }
    // 如果没有favicon，尝试从URL获取
    if (tab.url && tab.type === 'web') {
      try {
        const url = new URL(tab.url)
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
    return null
  }

  const handleFaviconError = (url: string) => {
    setFailedFavicons(prev => new Set(prev).add(url))
  }
  return (
    <div className="flex items-center h-7 px-1.5 space-x-1 overflow-hidden w-full">
      {tabs.map((tab) => {
        const isActive = tab.id === activeTabId
        return (
          <div
            key={tab.id}
            onClick={() => onSwitchTab(tab.id)}
            className={`
              group relative flex items-center flex-1 basis-0 min-w-0 max-w-[210px] h-6 px-2.5 rounded-lg cursor-default transition-all duration-200 select-none
              ${isActive 
                ? 'bg-white text-gray-800 shadow-sm' 
                : 'bg-white/20 text-white/80 hover:bg-white/30 hover:text-white'
              }
            `}
          >
            {/* Favicon / Icon */}
            <span className="mr-2 opacity-70 flex-shrink-0">
              {tab.type === 'new-tab' && <HomeIcon className="w-4 h-4" />}
              {tab.type === 'ai-search' && <SparklesIcon className="w-4 h-4 text-purple-500" />}
              {tab.type === 'web' && (() => {
                const faviconUrl = getFaviconUrl(tab)
                const showFavicon = faviconUrl !== null
                return showFavicon ? (
                  <img 
                    src={faviconUrl!} 
                    alt="" 
                    className="w-4 h-4"
                    onError={() => handleFaviconError(faviconUrl!)}
                  />
                ) : (
                  <GlobeIcon className="w-4 h-4" />
                )
              })()}
            </span>

            {/* Title */}
            <span className="text-xs font-medium truncate flex-1">{tab.title}</span>

            {/* Close Button */}
            <button
              onClick={(e) => onCloseTab(tab.id, e)}
              className={`
                ml-2 p-0.5 rounded-full opacity-0 group-hover:opacity-100 transition-opacity
                ${isActive ? 'hover:bg-gray-200 text-gray-500' : 'hover:bg-white/20 text-white'}
              `}
            >
              <XIcon className="w-3 h-3" />
            </button>
          </div>
        )
      })}

      <button
        onClick={onNewTab}
        className="p-1.5 rounded-lg text-white/70 hover:bg-white/20 hover:text-white transition-colors flex-shrink-0"
      >
        <PlusIcon className="w-5 h-5" />
      </button>
    </div>
  )
}

export default TabStrip




