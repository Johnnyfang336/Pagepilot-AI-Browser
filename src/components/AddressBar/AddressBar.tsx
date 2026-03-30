import React, { useState, useEffect, useRef } from 'react'
import { ChevronLeftIcon, ChevronRightIcon, RotateCwIcon, SearchIcon, StarIcon, SparklesIcon, BotIcon } from '../Icons'
import Menu from '../Menu/Menu'

interface AddressBarProps {
  url: string
  onNavigate: (url: string) => void
  isLoading: boolean
  onRefresh: () => void
  canGoBack?: boolean
  canGoForward?: boolean
  onGoBack?: () => void
  onGoForward?: () => void
  onSettingsClick?: () => void
  onAboutClick?: () => void
  onLoginClick?: () => void
  onBookmarksClick?: () => void
  onSummarizeClick?: () => void
  onAssistantClick?: () => void
  onAddBookmark?: (url: string, title: string, favicon?: string) => void
  isBookmarked?: boolean
  currentUrl?: string
  currentTitle?: string
  currentFavicon?: string
  currentUser?: string | null
}

const AddressBar: React.FC<AddressBarProps> = ({ 
  url, 
  onNavigate, 
  isLoading, 
  onRefresh,
  canGoBack = false,
  canGoForward = false,
  onGoBack,
  onGoForward,
  onSettingsClick,
  onAboutClick,
  onLoginClick,
  onBookmarksClick,
  onSummarizeClick,
  onAssistantClick,
  onAddBookmark,
  isBookmarked = false,
  currentUrl = '',
  currentTitle = '',
  currentFavicon,
  currentUser
}) => {
  const [inputVal, setInputVal] = useState(url)
  const inputRef = useRef<HTMLInputElement>(null)
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const menuButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    setInputVal(url)
  }, [url])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      onNavigate(inputVal)
      inputRef.current?.blur()
    }
  }

  const handleFocus = () => {
    inputRef.current?.select()
  }

  return (
    <>
      <div className="flex items-center space-x-2.5 w-full h-8 px-3 bg-[#e5e1ff]">
        {/* Navigation Controls */}
        <div className="flex items-center space-x-1 text-[#1f1f23] flex-shrink-0">
          <button 
            onClick={onGoBack}
            className="p-1 rounded-md hover:bg-[#d2cbff] disabled:opacity-30" 
            disabled={!canGoBack}
          >
            <ChevronLeftIcon className="w-4 h-4" />
          </button>
          <button 
            onClick={onGoForward}
            className="p-1 rounded-md hover:bg-[#d2cbff] disabled:opacity-30" 
            disabled={!canGoForward}
          >
            <ChevronRightIcon className="w-4 h-4" />
          </button>
          <button 
            onClick={onRefresh} 
            className={`p-1 rounded-md hover:bg-[#d2cbff] ${isLoading ? 'animate-spin' : ''}`}
          >
            <RotateCwIcon className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Omnibox */}
        <div className="flex-1 relative group min-w-0">
          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
            <SearchIcon className="h-3.5 w-3.5 text-[#5c5f73] group-focus-within:text-[#3a3d52] transition-colors" />
          </div>
          <input
            ref={inputRef}
            type="text"
            value={inputVal}
            onChange={(e) => setInputVal(e.target.value)}
            onKeyDown={handleKeyDown}
            onFocus={handleFocus}
            className="w-full bg-[#f3f0ff] hover:bg-[#f7f5ff] focus:bg-white text-gray-900 text-xs rounded-lg py-1.5 pl-8 pr-8 shadow-sm border border-[#c3bfff] focus:outline-none focus:ring-2 focus:ring-[#9c8fff]/60 focus:border-[#9c8fff] transition-all"
            placeholder="Search with AI or enter address"
          />
          <div className="absolute inset-y-0 right-0 pr-3 flex items-center gap-2">
            {currentUrl && currentUrl !== '' && currentUrl !== 'about:blank' && (
              <button 
                onClick={() => {
                  if (onAddBookmark && !isBookmarked) {
                    onAddBookmark(currentUrl, currentTitle || currentUrl, currentFavicon)
                  }
                }}
                className={`transition-colors ${isBookmarked ? 'text-yellow-500' : 'text-[#5c5f73] hover:text-[#1f1f23]'}`}
                title={isBookmarked ? '已收藏' : '收藏'}
                disabled={isBookmarked}
              >
                <StarIcon className={`w-3.5 h-3.5 ${isBookmarked ? 'fill-current' : ''}`} />
              </button>
            )}
          </div>
        </div>

        {/* Right Side Buttons */}
        <div className="flex items-center gap-1 text-[#1f1f23] flex-shrink-0">
          <button
            onClick={onSummarizeClick}
            className="p-1 rounded-md hover:bg-[#d2cbff] transition-colors"
            title="Summarize page"
          >
            <SparklesIcon className="w-4 h-4" />
          </button>
          <button
            onClick={onAssistantClick}
            className="flex items-center gap-1 px-2 py-1 rounded-md hover:bg-[#d2cbff] transition-colors"
            title="Page assistant"
          >
            <BotIcon className="w-4 h-4" />
            <span className="text-xs font-medium">Assistant</span>
          </button>
          <button
            ref={menuButtonRef}
            onClick={() => setIsMenuOpen(!isMenuOpen)}
            className="p-1 rounded-md hover:bg-[#d2cbff] transition-colors"
            title="More"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <circle cx="12" cy="5" r="1" />
              <circle cx="12" cy="12" r="1" />
              <circle cx="12" cy="19" r="1" />
            </svg>
          </button>
        </div>
      </div>
      
      <Menu
        isOpen={isMenuOpen}
        onClose={() => setIsMenuOpen(false)}
        anchorElement={menuButtonRef.current}
        currentUser={currentUser || undefined}
        onLoginClick={() => {
          setIsMenuOpen(false)
          onLoginClick?.()
        }}
        onHistoryClick={() => {
          setIsMenuOpen(false)
          // TODO: Implement history functionality
        }}
        onAboutClick={() => {
          setIsMenuOpen(false)
          onAboutClick?.()
        }}
      />
    </>
  )
}

export default AddressBar
