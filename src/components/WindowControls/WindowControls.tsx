import React from 'react'

interface WindowControlsProps {
  onMinimize?: () => void
  onMaximize?: () => void
  onClose?: () => void
}

const WindowControls: React.FC<WindowControlsProps> = ({ onMinimize, onMaximize, onClose }) => {
  const handleMinimize = () => {
    if (window.electronAPI?.minimize) {
      window.electronAPI.minimize()
    } else if (onMinimize) {
      onMinimize()
    }
  }

  const handleMaximize = () => {
    if (window.electronAPI?.maximize) {
      window.electronAPI.maximize()
    } else if (onMaximize) {
      onMaximize()
    }
  }

  const handleClose = () => {
    if (window.electronAPI?.close) {
      window.electronAPI.close()
    } else if (onClose) {
      onClose()
    }
  }

  return (
    <div className="flex items-center h-full" style={{ WebkitAppRegion: 'no-drag' }}>
      <button
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          handleMinimize()
        }}
        className="w-11 h-7 flex items-center justify-center hover:bg-white/10 transition-colors"
        title="Minimize"
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M2 6h8" />
        </svg>
      </button>
      <button
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          handleMaximize()
        }}
        className="w-11 h-7 flex items-center justify-center hover:bg-white/10 transition-colors"
        title="Maximize"
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="2" y="2" width="8" height="8" />
        </svg>
      </button>
      <button
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          handleClose()
        }}
        className="w-11 h-7 flex items-center justify-center hover:bg-red-500/20 transition-colors"
        title="Close"
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M3 3l6 6M9 3l-6 6" />
        </svg>
      </button>
    </div>
  )
}

export default WindowControls

