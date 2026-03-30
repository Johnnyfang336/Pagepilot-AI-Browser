import React, { useEffect, useRef } from 'react'
import './Menu.css'

interface MenuProps {
  isOpen: boolean
  onClose: () => void
  anchorElement: HTMLElement | null
  onLoginClick?: () => void
  onHistoryClick?: () => void
  onAboutClick?: () => void
  /**
   * 当前已登录用户名，用于在 Login 处显示头像+用户名
   */
  currentUser?: string
}

const Menu: React.FC<MenuProps> = ({
  isOpen,
  onClose,
  anchorElement,
  onLoginClick,
  onHistoryClick,
  onAboutClick,
  currentUser
}) => {
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!isOpen) return

    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node) && 
          anchorElement && !anchorElement.contains(event.target as Node)) {
        onClose()
      }
    }

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose()
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleEscape)

    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [isOpen, onClose, anchorElement])

  useEffect(() => {
    if (isOpen && menuRef.current && anchorElement) {
      const rect = anchorElement.getBoundingClientRect()
      const menu = menuRef.current
      
      // Hide menu initially to prevent flash at top-left corner
      menu.style.visibility = 'hidden'
      menu.style.opacity = '0'
      
      // Use requestAnimationFrame for better timing - ensures menu is rendered before positioning
      requestAnimationFrame(() => {
        const menuWidth = menu.offsetWidth
        const menuHeight = menu.offsetHeight
        const viewportWidth = window.innerWidth
        const viewportHeight = window.innerHeight
        const spacing = 4
        
        // Position menu below the button, right-aligned to viewport
        let top = rect.bottom + spacing
        let left = viewportWidth - menuWidth
        
        // Adjust if menu would go off screen vertically
        if (top + menuHeight > viewportHeight) {
          top = rect.top - menuHeight - spacing
        }
        
        menu.style.top = `${top}px`
        menu.style.left = `${left}px`
        
        // Show menu only after positioning is complete
        requestAnimationFrame(() => {
          menu.style.visibility = 'visible'
          menu.style.opacity = '1'
        })
      })
    }
  }, [isOpen, anchorElement])

  if (!isOpen) return null

  return (
    <div className="menu-overlay" onClick={onClose}>
      <div 
        ref={menuRef}
        className="menu-container"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="menu-item"
          onClick={() => {
            // 未登录时点击才打开登录窗口；已登录时只展示用户名和头像
            if (!currentUser) {
              onLoginClick?.()
            }
          }}
        >
          {currentUser ? (
            <>
              <div className="mr-2 w-6 h-6 rounded-full bg-[#4b5563] flex items-center justify-center text-xs font-semibold text-white select-none">
                {currentUser.charAt(0).toUpperCase()}
              </div>
              <span className="menu-item-text truncate max-w-[140px]" title={currentUser}>
                {currentUser}
              </span>
            </>
          ) : (
            <span className="menu-item-text">Login</span>
          )}
        </div>
        
        <div className="menu-separator"></div>
        
        <div className="menu-item" onClick={onHistoryClick}>
          <span className="menu-item-text">History</span>
        </div>
        
        <div className="menu-separator"></div>
        
        <div className="menu-item" onClick={onAboutClick}>
          <span className="menu-item-text">About PagePilot</span>
        </div>
      </div>
    </div>
  )
}

export default Menu

