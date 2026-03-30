import { app, BrowserWindow, dialog } from 'electron'
import { spawn } from 'child_process'
import { mkdirSync, existsSync, createWriteStream, writeFileSync } from 'fs'
import { rename, unlink } from 'fs/promises'
import { basename, join } from 'path'
import { pipeline } from 'stream/promises'
import { Readable } from 'stream'
import { warn } from '../log_utils'

type VersionCheckResponse = {
  latest_version?: string
  download_url?: string
  release_notes?: string
  upgrade_required?: boolean
}

type UpdateInfo = {
  latestVersion: string
  downloadUrl: string
  releaseNotes: string
  upgradeRequired: boolean
}
const BASE_URL = 'http://45.144.136.139:8090'
const UPDATE_CHECK = '/api/versions/check?current=1.2.3'
const DOWNLOAD_DIR_NAME = 'updates'
const CHECK_TIMEOUT_MS = 5000
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000
const NSIS_SILENT_ARGS = ['/S']

function buildUrl(baseUrl: string, pathOrUrl: string): string {
  if (!pathOrUrl) {
    return baseUrl
  }
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return pathOrUrl
  }
  const base = baseUrl.replace(/\/+$/, '')
  const path = pathOrUrl.replace(/^\/+/, '')
  return `${base}/${path}`
}

function compareVersion(a: string, b: string): number {
  const aParts = a.split('.').map((part) => Number.parseInt(part, 10))
  const bParts = b.split('.').map((part) => Number.parseInt(part, 10))
  const maxLen = Math.max(aParts.length, bParts.length)
  for (let i = 0; i < maxLen; i += 1) {
    const aVal = Number.isFinite(aParts[i]) ? aParts[i] : 0
    const bVal = Number.isFinite(bParts[i]) ? bParts[i] : 0
    if (aVal > bVal) return 1
    if (aVal < bVal) return -1
  }
  return 0
}

async function fetchUpdateInfo(currentVersion: string): Promise<UpdateInfo | null> {
  const url = new URL(buildUrl(BASE_URL, UPDATE_CHECK))
  url.searchParams.set('current', currentVersion)

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS)

  try {
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok) {
      warn('[update] Failed to check update:', response.status, response.statusText)
      return null
    }
    const data = (await response.json()) as VersionCheckResponse
    const latestVersion = (data.latest_version || '').trim()
    const downloadUrl = (data.download_url || '').trim()
    if (!latestVersion || !downloadUrl) {
      return null
    }
    const releaseNotes = (data.release_notes || '').trim()
    const upgradeRequired = Boolean(data.upgrade_required)
    if (compareVersion(latestVersion, currentVersion) <= 0) {
      return null
    }
    const resolvedDownloadUrl = buildUrl(BASE_URL, downloadUrl)
    return { latestVersion, downloadUrl: resolvedDownloadUrl, releaseNotes, upgradeRequired }
  } catch (error) {
    warn('[update] Update check failed:', error)
    return null
  } finally {
    clearTimeout(timeout)
  }
}

function resolveDownloadPath(downloadUrl: string, latestVersion: string): string {
  const url = new URL(downloadUrl)
  let filename = basename(url.pathname)
  if (!filename) {
    filename = `PagePilot-${latestVersion}.exe`
  }
  if (!filename.endsWith('.exe')) {
    filename = `${filename}.exe`
  }
  const updatesDir = join(app.getPath('userData'), DOWNLOAD_DIR_NAME)
  if (!existsSync(updatesDir)) {
    mkdirSync(updatesDir, { recursive: true })
  }
  return join(updatesDir, filename)
}

async function downloadUpdate(downloadUrl: string, latestVersion: string): Promise<string> {
  const filePath = resolveDownloadPath(downloadUrl, latestVersion)
  if (existsSync(filePath)) {
    return filePath
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS)

  try {
    const response = await fetch(downloadUrl, { signal: controller.signal })
    if (!response.ok || !response.body) {
      throw new Error(`Download failed: ${response.status} ${response.statusText}`)
    }
    const tempPath = `${filePath}.download`
    const fileStream = createWriteStream(tempPath)
    await pipeline(Readable.fromWeb(response.body as any), fileStream)
    await rename(tempPath, filePath)
    return filePath
  } catch (error) {
    const tempPath = `${filePath}.download`
    try {
      await unlink(tempPath)
    } catch {}
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

function runSilentInstaller(installerPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const child = spawn(installerPath, NSIS_SILENT_ARGS, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })
      child.on('error', reject)
      child.on('exit', (code) => {
        if (code === 0 || code === null) {
          resolve()
          return
        }
        reject(new Error(`Installer exited with code ${code}`))
      })
    } catch (error) {
      reject(error)
    }
  })
}

function runWindowsInstallerWithProcessShutdown(installerPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const appExePath = process.execPath
      const exeName = basename(appExePath)
      const silentArgs = NSIS_SILENT_ARGS.join(' ')
      const helperDir = app.getPath('userData')
      if (!existsSync(helperDir)) {
        mkdirSync(helperDir, { recursive: true })
      }
      const helperPath = join(helperDir, 'update-helper.vbs')
      const helperLines = [
        'Set shell = CreateObject("WScript.Shell")',
        'q = Chr(34)',
        `shell.Run "taskkill /IM " & q & "${exeName}" & q & " /F", 0, True`,
        'shell.Run "taskkill /IM ai_server.exe /F", 0, True',
        `shell.Run q & "${installerPath}" & q & " ${silentArgs}", 0, True`,
        `shell.Run "cmd /c start " & q & q & " " & q & "${appExePath}" & q, 0, False`
      ]
      writeFileSync(helperPath, helperLines.join('\r\n'), 'utf8')
      const child = spawn('wscript.exe', [helperPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })
      child.unref()
      child.on('error', reject)
      child.on('exit', (code) => {
        if (code === 0 || code === null) {
          resolve()
          return
        }
        reject(new Error(`Installer helper exited with code ${code}`))
      })
    } catch (error) {
      reject(error)
    }
  })
}

async function installUpdateSilently(installerPath: string): Promise<void> {
  if (process.platform === 'win32') {
    await runWindowsInstallerWithProcessShutdown(installerPath)
    app.exit(0)
    return
  }
  await runSilentInstaller(installerPath)
  app.relaunch()
  app.exit(0)
}

function showMessageBox(mainWindow: BrowserWindow | null, options: Electron.MessageBoxOptions) {
  return mainWindow ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options)
}

async function promptInstall(
  mainWindow: BrowserWindow | null,
  updateInfo: UpdateInfo,
  installerPath: string
): Promise<void> {
  const message = `New version available: ${updateInfo.latestVersion}`
  const detail = updateInfo.releaseNotes || 'The update has been downloaded.'

  if (updateInfo.upgradeRequired) {
    await showMessageBox(mainWindow, {
      type: 'info',
      buttons: ['Update now'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'Update',
      message,
      detail
    })
    await installUpdateSilently(installerPath)
    return
  }

  const result = await showMessageBox(mainWindow, {
    type: 'info',
    buttons: ['Install now', 'Later'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
    title: 'Update available',
    message,
    detail
  })

  if (result.response === 0) {
    await installUpdateSilently(installerPath)
  }
}

export async function checkForUpdatesOnStartup(mainWindow: BrowserWindow | null): Promise<void> {
  const currentVersion = app.getVersion()
  const updateInfo = await fetchUpdateInfo(currentVersion)
  if (!updateInfo) {
    return
  }
  try {
    const installerPath = await downloadUpdate(updateInfo.downloadUrl, updateInfo.latestVersion)
    await promptInstall(mainWindow, updateInfo, installerPath)
  } catch (error) {
    warn('[update] Download or install prompt failed:', error)
  }
}

export async function startSilentUpdate(mainWindow: BrowserWindow | null): Promise<{
  success: boolean
  reason?: 'no_update' | 'error'
}> {
  const currentVersion = app.getVersion()
  const updateInfo = await fetchUpdateInfo(currentVersion)
  if (!updateInfo) {
    return { success: false, reason: 'no_update' }
  }
  try {
    const installerPath = await downloadUpdate(updateInfo.downloadUrl, updateInfo.latestVersion)
    await installUpdateSilently(installerPath)
    return { success: true }
  } catch (error) {
    warn('[update] Silent install failed:', error)
    await showMessageBox(mainWindow, {
      type: 'error',
      buttons: ['OK'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'Update failed',
      message: 'Silent update failed.',
      detail: 'Please try again or reinstall manually.'
    })
    return { success: false, reason: 'error' }
  }
}
