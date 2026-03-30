import React from 'react'
import { XIcon } from '../Icons'
import packageJson from '../../../package.json'

interface AboutModalProps {
  isOpen: boolean
  onClose: () => void
}

const AboutModal: React.FC<AboutModalProps> = ({ isOpen, onClose }) => {
  if (!isOpen) return null

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center">
      <div className="bg-white rounded-2xl shadow-2xl w-[520px] max-w-[90vw] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between p-6 border-b border-gray-200">
          <h2 className="text-2xl font-semibold text-gray-800">About PagePilot</h2>
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-100 rounded-full transition-colors"
            aria-label="Close about dialog"
          >
            <XIcon className="w-5 h-5 text-gray-500" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <p className="text-sm text-gray-700 leading-relaxed">
            PagePilot delivers a completely new browsing experience, created by the KYNO team,
            led by Johnny Fang.
          </p>
          <div className="text-sm text-gray-700">
            <span className="font-medium text-gray-800">Version:</span>{' '}
            <span className="font-mono">{packageJson.version}</span>
          </div>
        </div>
      </div>
    </div>
  )
}

export default AboutModal
