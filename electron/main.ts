import { app, BrowserWindow, BrowserView, ipcMain, Menu, MenuItemConstructorOptions, shell, clipboard, WebContents, webContents } from 'electron'
import { join } from 'path'
import { spawn, ChildProcessWithoutNullStreams } from 'child_process'
import WebSocket from 'ws'
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { ELEMENT_FINDER_UTILS_SCRIPT, BROWSER_ACTION_SCRIPTS } from './browser-scripts-generated'
import { checkForUpdatesOnStartup, startSilentUpdate } from './update-service'
import { FRONT_LOG_ENABLED, log, error as logError } from '../log_utils'

const browserViews = new Map<number, Map<number, BrowserView>>()
const tabWebContents = new Map<number, Map<number, WebContents>>()
const activeTabs = new Map<number, number>()
const windowOpenHandlerRegistered = new WeakSet<WebContents>()
let pythonProcess: ChildProcessWithoutNullStreams | null = null
let automationSocket: WebSocket | null = null

// 日志文件路径
function getLogFilePath(): string {
  try {
    // 使用当前工作目录下的 .cursor 文件夹
    const currentDir = process.cwd()
    const logDir = join(currentDir, '.cursor')
    
    if (!existsSync(logDir)) {
      mkdirSync(logDir, { recursive: true })
    }
    
    const today = new Date().toISOString().split('T')[0]
    const logFile = join(logDir, `element-search-${today}.log`)
    return logFile
  } catch (error) {
    logError('Failed to get log file path:', error)
    // 如果获取路径失败，使用临时目录作为后备
    try {
      const logDir = join(tmpdir(), 'PagePilot', 'logs')
      if (!existsSync(logDir)) {
        mkdirSync(logDir, { recursive: true })
      }
      const today = new Date().toISOString().split('T')[0]
      return join(logDir, `element-search-${today}.log`)
    } catch {
      return join(tmpdir(), `element-search-${Date.now()}.log`)
    }
  }
}

// 记录元素搜索信息到日志文件
function logElementSearch(action: string, result: any, target?: any, url?: string) {
  if (!FRONT_LOG_ENABLED) {
    return
  }
  try {
    const logFile = getLogFilePath()
    const timestamp = new Date().toISOString()
    const logEntry = {
      timestamp,
      action,
      url: url || '',
      target: target || null,
      success: result.success || false,
      error: result.error || null,
      details: result.details || null,
      selectedElement: result.elementInfo || null,
      candidates: result.searchCandidates || [],
      candidatesCount: (result.searchCandidates || []).length
    }
    const logLine = JSON.stringify(logEntry, null, 2) + '\n' + '='.repeat(80) + '\n\n'
    appendFileSync(logFile, logLine, 'utf-8')
    log(`[日志] 元素搜索信息已写入: ${logFile}`)
    log(`[日志] 找到 ${logEntry.candidatesCount} 个候选元素`)
  } catch (error) {
    logError('[日志错误] 写入日志文件失败:', error)
    // 输出详细错误信息以便调试
    if (error instanceof Error) {
      logError('错误详情:', error.message)
      logError('错误堆栈:', error.stack)
    }
    // 尝试输出到控制台作为备份
    try {
      const timestamp = new Date().toISOString()
      const logEntry = {
        timestamp,
        action,
        url: url || '',
        target: target || null,
        success: result.success || false,
        error: result.error || null,
        details: result.details || null,
        selectedElement: result.elementInfo || null,
        candidates: result.searchCandidates || [],
        candidatesCount: (result.searchCandidates || []).length
      }
      log('[日志备份]', JSON.stringify(logEntry, null, 2))
    } catch (backupError) {
      logError('[日志错误] 备份日志也失败:', backupError)
    }
  }
}

async function performBrowserAction(action: any): Promise<any> {
  const windows = BrowserWindow.getAllWindows()
  const window = windows[0]
  if (!window) {
    return { success: false, error: 'Window not found' }
  }
  if (!action || typeof action !== 'object') {
    return { success: false, error: 'Invalid action' }
  }
  const tabId = typeof action.tabId === 'number' ? action.tabId : NaN
  if (!Number.isFinite(tabId)) {
    return { success: false, error: 'Invalid tabId' }
  }
  const webContentsMap = tabWebContents.get(window.id)
  const target = webContentsMap ? webContentsMap.get(tabId) : undefined
  if (!target) {
    return { success: false, error: 'WebContents not found' }
  }
  const webContents = target
  const type = String(action.type || '').toLowerCase()
  try {
    if (type === 'navigate') {
      const rawUrl = String(action.url || '')
      if (!rawUrl) {
        return { success: false, error: 'Missing url' }
      }
      webContents.loadURL(rawUrl)
      await waitForWebContentsReady(webContents, 2000).catch(() => {})
      return { success: true, url: webContents.getURL() }
    }
    if (type === 'reload') {
      webContents.reload()
      await waitForWebContentsReady(webContents, 2000).catch(() => {})
      return { success: true, url: webContents.getURL() }
    }
    if (type === 'go_back') {
      if (!webContents.canGoBack()) {
        return { success: false, error: 'Cannot go back' }
      }
      webContents.goBack()
      await waitForWebContentsReady(webContents, 2000).catch(() => {})
      return { success: true, url: webContents.getURL() }
    }
    if (type === 'go_forward') {
      if (!webContents.canGoForward()) {
        return { success: false, error: 'Cannot go forward' }
      }
      webContents.goForward()
      await waitForWebContentsReady(webContents, 2000).catch(() => {})
      return { success: true, url: webContents.getURL() }
    }
    if (type === 'click') {
      const target = action.target
      if (!target) {
        return { success: false, error: 'Missing target object' }
      }
      
      const targetJsonString = JSON.stringify(target)
      const script = `
        (function() {
          ${ELEMENT_FINDER_UTILS_SCRIPT}
          ${BROWSER_ACTION_SCRIPTS}
          
          const target = ${targetJsonString};
          return clickElement(target);
        })();
      `.trim()
      
      let result: any
      try {
        result = await webContents.executeJavaScript(script, true)
      } catch (e) {
        return { success: false, error: 'executeJavaScript_exception', details: String(e) }
      }
      
      if (result && typeof result === 'object') {
        // 记录元素搜索信息到日志文件
        logElementSearch('click', result, target, webContents.getURL())
        return result
      }
      return { success: false, error: 'invalid_result' }
    }
    if (type === 'fill') {
      const target = action.target
      if (!target) {
        return { success: false, error: 'Missing target object' }
      }
      const value = action.value === undefined || action.value === null ? '' : String(action.value)
      
      const targetJsonString = JSON.stringify(target)
      const valueJsonString = JSON.stringify(value)
      const script = `
        (async function() {
          ${ELEMENT_FINDER_UTILS_SCRIPT}
          ${BROWSER_ACTION_SCRIPTS}
          
          const target = ${targetJsonString};
          const value = ${valueJsonString};
          return await fillElement(target, value);
        })();
      `.trim()
      
      const result = await webContents.executeJavaScript(script, true)
      if (result && typeof result === 'object') {
        // 记录元素搜索信息到日志文件
        logElementSearch('fill', result, { ...target, value }, webContents.getURL())
        return result
      }
      return { success: false, error: 'invalid_result' }
    }
    if (type === 'clear') {
      const target = action.target
      if (!target) {
        return { success: false, error: 'Missing target object' }
      }
      
      const targetJsonString = JSON.stringify(target)
      const script = `
        (function() {
          ${ELEMENT_FINDER_UTILS_SCRIPT}
          ${BROWSER_ACTION_SCRIPTS}
          
          const target = ${targetJsonString};
          return clearElement(target);
        })();
      `.trim()
      
      const result = await webContents.executeJavaScript(script, true)
      if (result && typeof result === 'object') {
        // 记录元素搜索信息到日志文件
        logElementSearch('clear', result, target, webContents.getURL())
        return result
      }
      return { success: false, error: 'invalid_result' }
    }
    if (type === 'hover') {
      const target = action.target
      if (!target) {
        return { success: false, error: 'Missing target object' }
      }
      
      const targetJsonString = JSON.stringify(target)
      const script = `
        (function() {
          ${ELEMENT_FINDER_UTILS_SCRIPT}
          ${BROWSER_ACTION_SCRIPTS}
          
          const target = ${targetJsonString};
          return hoverElement(target);
        })();
      `.trim()
      
      const result = await webContents.executeJavaScript(script, true)
      if (result && typeof result === 'object') {
        // 记录元素搜索信息到日志文件
        logElementSearch('hover', result, target, webContents.getURL())
        return result
      }
      return { success: false, error: 'invalid_result' }
    }
    if (type === 'scroll') {
      const direction = String(action.direction || 'down').toLowerCase() as 'up' | 'down'
      const rawDistance = Number(action.distance)
      const baseDistance = Number.isFinite(rawDistance) && rawDistance !== 0 ? Math.abs(rawDistance) : 400
      
      const directionJsonString = JSON.stringify(direction)
      const script = `
        (function() {
          ${ELEMENT_FINDER_UTILS_SCRIPT}
          ${BROWSER_ACTION_SCRIPTS}
          
          const direction = ${directionJsonString};
          const distance = ${baseDistance};
          return scrollPage(direction, distance);
        })();
      `.trim()
      
      const result = await webContents.executeJavaScript(script, true)
      if (result && typeof result === 'object') {
        return result
      }
      return { success: false, error: 'invalid_result' }
    }
    if (type === 'screenshot') {
      try {
        // 优先等待当前页面加载完成（基于 did-finish-load / did-stop-loading）
        // 避免在主框架仍在加载时就截图，导致“半加载”页面
        await waitForWebContentsReady(webContents, 8000).catch(() => {})
        await waitForDomStable(webContents, 8000)

        const image = await webContents.capturePage()
        const imageBuffer = image.toPNG()
        const base64 = imageBuffer.toString('base64')
        return { success: true, screenshot: `data:image/png;base64,${base64}` }
      } catch (error: any) {
        return { success: false, error: String(error) }
      }
    }
    return { success: false, error: 'Unsupported action type' }
  } catch (error: any) {
    return { success: false, error: String(error) }
  }
}

function initAutomationSocket() {
  if (automationSocket) return
  try {
    const port = process.env.PAGEPILOT_WS_PORT || '8765'
    const url = `ws://127.0.0.1:${port}/`
    const socket = new WebSocket(url)
    automationSocket = socket
    socket.on('message', async (data) => {
      let msg: any
      try {
        msg = JSON.parse(data.toString())
      } catch {
        return
      }
      if (!msg || msg.type !== 'action' || !msg.requestId) {
        return
      }
      const action = msg.action
      if (!action) {
        return
      }
      let result: any
      try {
        result = await performBrowserAction(action)
      } catch (error: any) {
        result = { success: false, error: String(error) }
      }

      // 为了避免通过 WebSocket 发送大量的元素详细信息，
      // 这里只保留给上游 AI 使用的必要字段，元素信息仅保存在本地日志文件中
      let safeResult: any
      if (result && typeof result === 'object') {
        const {
          elementInfo,
          searchCandidates,
          candidates,
          // 兼容未来可能新增的相似字段
          element,
          ...rest
        } = result as any
        safeResult = rest
      } else {
        safeResult = result
      }

      const payload = {
        type: 'result',
        requestId: msg.requestId,
        result: safeResult
      }
      try {
        socket.send(JSON.stringify(payload))
      } catch {}
    })
    socket.on('close', () => {
      automationSocket = null
      setTimeout(() => {
        initAutomationSocket()
      }, 2000)
    })
    socket.on('error', () => {
      try {
        socket.close()
      } catch {}
    })
  } catch {
    automationSocket = null
    setTimeout(() => {
      initAutomationSocket()
    }, 2000)
  }
}

function normalizeUrl(rawUrl: string) {
  return rawUrl.trim().replace(/^`+/, '').replace(/`+$/, '')
}

function waitForWebContentsReady(webContents: WebContents, timeoutMs: number) {
  if (!webContents.isLoadingMainFrame()) {
    return Promise.resolve()
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }, timeoutMs)

    const cleanup = () => {
      clearTimeout(timer)
      webContents.removeListener('did-finish-load', onFinish)
      webContents.removeListener('did-stop-loading', onStop)
      webContents.removeListener('did-fail-load', onFail)
    }

    const onFinish = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }

    const onStop = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }

    const onFail = (_event: unknown, errorCode: number, errorDescription: string, validatedURL: string) => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(`Navigation failed (${errorCode}) ${errorDescription}: ${validatedURL}`))
    }

    webContents.on('did-finish-load', onFinish)
    webContents.on('did-stop-loading', onStop)
    webContents.on('did-fail-load', onFail)
  })
}

async function waitForDomStable(webContents: WebContents, timeoutMs: number) {
  try {
    await webContents.executeJavaScript(
      `
      (function() {
        const timeoutMs = ${timeoutMs};
        return new Promise((resolve) => {
          const start = Date.now();
          const checkReady = () => {
            const ready = document.readyState === 'complete';
            if (ready) return resolve(true);
            if (Date.now() - start >= timeoutMs) return resolve(false);
            setTimeout(checkReady, 50);
          };
          checkReady();
        }).then(() => new Promise((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => setTimeout(resolve, 150));
          });
        }));
      })();
      `,
      true
    )
  } catch {
    // 忽略页面脚本执行异常
  }
}

function stopPythonServer(reason: string) {
  if (!pythonProcess || pythonProcess.killed) {
    pythonProcess = null
    return
  }
  const pid = pythonProcess.pid
  try {
    pythonProcess.kill()
  } catch {}
  if (process.platform === 'win32' && pid) {
    try {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        detached: true
      }).unref()
    } catch {}
    try {
      const helperDir = app.getPath('userData')
      if (!existsSync(helperDir)) {
        mkdirSync(helperDir, { recursive: true })
      }
      const helperPath = join(helperDir, 'shutdown-ai-server.vbs')
      const helperLines = [
        'Set shell = CreateObject("WScript.Shell")',
        'q = Chr(34)',
        'shell.Run "taskkill /IM ai_server.exe /F", 0, True'
      ]
      writeFileSync(helperPath, helperLines.join('\r\n'), 'utf8')
      const child = spawn('wscript.exe', [helperPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })
      child.unref()
    } catch {}
  }
  log('Python server stop requested', { reason, pid })
  pythonProcess = null
}

function startPythonServer() {
  if (pythonProcess) {
    return
  }
  const isDev = process.env.NODE_ENV === 'development'
  if (isDev) {
    const pythonExecutable = process.env.PAGEPILOT_PYTHON || 'python'
    const scriptPath = join(__dirname, '../../ai_py/ai_server.py')
    try {
      pythonProcess = spawn(pythonExecutable, [scriptPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: false,
        env: {
          ...process.env,
          PYTHONUNBUFFERED: '1',
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8'
        }
      })

      pythonProcess.stdout.setEncoding('utf8')
      pythonProcess.stderr.setEncoding('utf8')

      pythonProcess.stdout.on('data', (data: string) => {
        const lines = data.split(/\r?\n/).filter(Boolean)
        for (const line of lines) log(`[py] ${line}`)
      })

      pythonProcess.stderr.on('data', (data: string) => {
        const lines = data.split(/\r?\n/).filter(Boolean)
        for (const line of lines) logError(`[py] ${line}`)
      })

      pythonProcess.on('exit', (code, signal) => {
        log('Python server exited', { code, signal })
        pythonProcess = null
      })
    } catch (error) {
      pythonProcess = null
      logError('Failed to start Python server in dev mode', error)
    }
    return
  }
  const exePath = join(process.resourcesPath, 'ai_server.exe')
  try {
    pythonProcess = spawn(exePath, [], {
      stdio: 'ignore',
      detached: true
    })
    pythonProcess.on('exit', (code, signal) => {
      log('Python server exited', { code, signal })
      pythonProcess = null
    })
  } catch (error) {
    pythonProcess = null
    logError('Failed to start bundled Python server', error)
  }
}

if (process.env.NODE_ENV === 'development') {
  process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true'
}

function createWindow() {
  const iconPath = process.env.NODE_ENV === 'development'
    ? join(__dirname, '../assets/icon.png')
    : join(process.resourcesPath, 'assets/icon.png')

  const preloadPath = join(__dirname, '../preload/preload.js')

  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    title: 'PagePilot',
    icon: iconPath,
    frame: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      webviewTag: true
    }
  })

  // 开发环境加载实际的 Vite 开发服务器地址
  if (process.env.NODE_ENV === 'development') {
    const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173'
    mainWindow.loadURL(devUrl)
    mainWindow.webContents.openDevTools()
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('closed', () => {
    stopPythonServer('main_window_closed')
  })

  return mainWindow
}

function createBrowserView(window: BrowserWindow, tabId: number, bounds: { x: number; y: number; width: number; height: number }) {
  let views = browserViews.get(window.id)
  if (!views) {
    views = new Map()
    browserViews.set(window.id, views)
  }

  let view = views.get(tabId)

  if (!view) {
    view = new BrowserView({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true
      }
    })

    views.set(tabId, view)

    if (process.env.NODE_ENV === 'development') {
      try {
        view.webContents.openDevTools({ mode: 'detach' })
      } catch {}
    }

    view.webContents.on('did-start-loading', () => {
      window.webContents.send('webview-loading', { windowId: window.id, tabId, loading: true })
    })

    view.webContents.on('did-finish-load', () => {
      window.webContents.send('webview-loading', { windowId: window.id, tabId, loading: false })
    })

    view.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
      if (errorCode === -3) {
        log('did-fail-load aborted', { url: validatedURL })
        return
      }
      log('did-fail-load', { errorCode, errorDescription, validatedURL })
      window.webContents.send('webview-error', {
        windowId: window.id,
        tabId,
        code: errorCode,
        description: errorDescription,
        url: validatedURL
      })
      try {
        const html = encodeURIComponent(`<!doctype html><html><head><meta charset=\"utf-8\"><title>加载失败</title><style>body{font-family:system-ui;padding:24px}code{background:#f5f5f5;padding:2px 6px;border-radius:4px}</style></head><body><h2>页面加载失败</h2><p>错误代码：<code>${errorCode}</code></p><p>错误描述：<code>${errorDescription}</code></p><p>地址：<code>${validatedURL}</code></p><p>请检查网络连接或代理设置。</p></body></html>`)
        view.webContents.loadURL(`data:text/html;charset=utf-8,${html}`)
      } catch {}
    })

    view.webContents.on('did-navigate', (event, url) => {
      log('did-navigate', { url })
    })

    view.webContents.on('did-navigate-in-page', (event, url) => {
      log('did-navigate-in-page', { url })
    })

    view.webContents.on('page-title-updated', (event, title) => {
      window.webContents.send('webview-title', { windowId: window.id, tabId, title })
    })

    view.webContents.on('page-favicon-updated', (event, favicons) => {
      window.webContents.send('webview-favicon', { windowId: window.id, tabId, favicons })
    })

    view.webContents.setWindowOpenHandler(({ url }) => {
      window.webContents.send('open-url-in-new-tab', { url })
      return { action: 'deny' }
    })

    view.webContents.on('context-menu', (event, params) => {
    const template: MenuItemConstructorOptions[] = []

    if (params.linkURL) {
      template.push(
        {
          label: '在新标签页中打开链接',
          click: () => {
            window.webContents.send('open-url-in-new-tab', { url: params.linkURL })
          }
        },
        {
          label: '在默认浏览器中打开链接',
          click: () => {
            shell.openExternal(params.linkURL)
          }
        },
        {
          label: '复制链接地址',
          click: () => {
            clipboard.writeText(params.linkURL)
          }
        },
        { type: 'separator' }
      )
    }

    if (params.isEditable) {
      template.push(
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { type: 'separator' },
        { label: '全选', role: 'selectAll' }
      )
    } else {
      if (params.selectionText && params.selectionText.trim().length > 0) {
        template.push({ label: '复制', role: 'copy' }, { type: 'separator' })
      }

      template.push(
        {
          label: '后退',
          enabled: view.webContents.canGoBack(),
          click: () => {
            if (view.webContents.canGoBack()) {
              view.webContents.goBack()
            }
          }
        },
        {
          label: '前进',
          enabled: view.webContents.canGoForward(),
          click: () => {
            if (view.webContents.canGoForward()) {
              view.webContents.goForward()
            }
          }
        },
        {
          label: '重新加载',
          click: () => {
            view.webContents.reload()
          }
        },
        { type: 'separator' },
        { label: '全选', role: 'selectAll' }
      )
    }

    template.push(
      { type: 'separator' },
      {
        label: '检查元素',
        click: () => {
          view.webContents.inspectElement(params.x, params.y)
        }
      }
    )

    const menu = Menu.buildFromTemplate(template)
    menu.popup({ window })
  })
  }

  try {
    if (view.webContents.getURL() === '' || view.webContents.getURL() === 'about:blank') {
      view.webContents.loadURL('about:blank')
    }
  } catch {}

  activeTabs.set(window.id, tabId)
  window.setBrowserView(view)
  view.setBounds(bounds)

  return view
}

app.whenReady().then(() => {
  startPythonServer()
  initAutomationSocket()
  const mainWindow = createWindow()
  void checkForUpdatesOnStartup(mainWindow)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  stopPythonServer('window_all_closed')
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  stopPythonServer('before_quit')
})

// IPC 处理程序
ipcMain.handle('create-browser-view', (event, { tabId, bounds }) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) return { success: false, tabId }
  log('create-browser-view', { windowId: window.id, tabId, bounds })
  const view = createBrowserView(window, tabId, bounds)
  return { success: true, tabId }
})

ipcMain.handle('register-webview', (event, { tabId, webContentsId }) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) {
    return { success: false }
  }
  if (typeof tabId !== 'number' || !Number.isFinite(tabId)) {
    return { success: false }
  }
  if (typeof webContentsId !== 'number' || !Number.isFinite(webContentsId)) {
    return { success: false }
  }
  const target = webContents.fromId(webContentsId)
  if (!target) {
    return { success: false }
  }
  let map = tabWebContents.get(window.id)
  if (!map) {
    map = new Map()
    tabWebContents.set(window.id, map)
  }
  map.set(tabId, target)
  activeTabs.set(window.id, tabId)
  if (!windowOpenHandlerRegistered.has(target) && typeof target.setWindowOpenHandler === 'function') {
    windowOpenHandlerRegistered.add(target)
    target.setWindowOpenHandler(({ url }) => {
      try {
        window.webContents.send('open-url-in-new-tab', { url })
      } catch {}
      return { action: 'deny' }
    })
  }
  return { success: true }
})

ipcMain.handle('unregister-webview', (event, { tabId }) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) {
    return { success: false }
  }
  const map = tabWebContents.get(window.id)
  if (!map) {
    return { success: false }
  }
  map.delete(tabId)
  if (map.size === 0) {
    tabWebContents.delete(window.id)
  }
  return { success: true }
})

ipcMain.handle('load-url', (event, { tabId, url }) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) {
    logError('load-url: Window not found')
    return { success: false }
  }
  const webContentsMap = tabWebContents.get(window.id)
  const target = webContentsMap ? webContentsMap.get(tabId) : undefined
  if (target) {
    try {
      log('Loading URL:', url, 'for tab:', tabId)
      target.loadURL(url)
      return { success: true }
    } catch (error) {
      logError('Failed to load URL:', error)
      return { success: false, error: String(error) }
    }
  }
  logError('load-url: WebContents not found for window', window.id, 'tab:', tabId)
  return { success: false }
})

ipcMain.handle('go-back', (event, { tabId }) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) return { success: false }
  const webContentsMap = tabWebContents.get(window.id)
  const target = webContentsMap ? webContentsMap.get(tabId) : undefined
  if (target && target.canGoBack()) {
    target.goBack()
    return { success: true }
  }
  return { success: false }
})

ipcMain.handle('go-forward', (event, { tabId }) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) return { success: false }
  const webContentsMap = tabWebContents.get(window.id)
  const target = webContentsMap ? webContentsMap.get(tabId) : undefined
  if (target && target.canGoForward()) {
    target.goForward()
    return { success: true }
  }
  return { success: false }
})

ipcMain.handle('reload', (event, { tabId }) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) return { success: false }
  const webContentsMap = tabWebContents.get(window.id)
  const target = webContentsMap ? webContentsMap.get(tabId) : undefined
  if (target) {
    target.reload()
    return { success: true }
  }
  return { success: false }
})

ipcMain.handle('stop', (event, { tabId }) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) return { success: false }
  const webContentsMap = tabWebContents.get(window.id)
  const target = webContentsMap ? webContentsMap.get(tabId) : undefined
  if (target) {
    target.stop()
    return { success: true }
  }
  return { success: false }
})

ipcMain.handle('update-browser-view-bounds', (event, { tabId, bounds }) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) return { success: false }
  const views = browserViews.get(window.id)
  const view = views ? views.get(tabId) : undefined
  if (view) {
    log('update-browser-view-bounds', { windowId: window.id, bounds })
    view.setBounds(bounds)
    return { success: true }
  }
  return { success: false }
})

ipcMain.handle('close-browser-view', (event, { tabId }) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) return { success: false }
  const views = browserViews.get(window.id)
  if (!views) return { success: false }
  const view = views.get(tabId)
  if (!view) return { success: false }

  const activeTabId = activeTabs.get(window.id)
  if (activeTabId === tabId) {
    window.setBrowserView(null)
    activeTabs.delete(window.id)
  }

  views.delete(tabId)
  if (views.size === 0) {
    browserViews.delete(window.id)
  }

  return { success: true }
})

ipcMain.handle('get-url', (event, { tabId }) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) return { success: false, url: '' }
  const webContentsMap = tabWebContents.get(window.id)
  const target = webContentsMap ? webContentsMap.get(tabId) : undefined
  if (target) {
    return { success: true, url: target.getURL() }
  }
  return { success: false, url: '' }
})

ipcMain.handle('can-go-back', (event, { tabId }) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) return { success: false, canGoBack: false }
  const webContentsMap = tabWebContents.get(window.id)
  const target = webContentsMap ? webContentsMap.get(tabId) : undefined
  if (target) {
    return { success: true, canGoBack: target.canGoBack() }
  }
  return { success: false, canGoBack: false }
})

ipcMain.handle('can-go-forward', (event, { tabId }) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) return { success: false, canGoForward: false }
  const webContentsMap = tabWebContents.get(window.id)
  const target = webContentsMap ? webContentsMap.get(tabId) : undefined
  if (target) {
    return { success: true, canGoForward: target.canGoForward() }
  }
  return { success: false, canGoForward: false }
})

// 窗口控制处理程序
ipcMain.handle('window-minimize', (event) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (window) {
    window.minimize()
  }
})

ipcMain.handle('window-maximize', (event) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (window) {
    if (window.isMaximized()) {
      window.unmaximize()
    } else {
      window.maximize()
    }
  }
})

ipcMain.handle('window-close', (event) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (window) {
    window.close()
  }
})

// 获取网页内容
ipcMain.handle('get-page-content', async (event, { tabId }) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) {
    return { success: false, error: 'Window not found' }
  }
  
  const webContentsMap = tabWebContents.get(window.id)
  const target = webContentsMap ? webContentsMap.get(tabId) : undefined
  if (!target) {
    return { success: false, error: 'WebContents not found' }
  }

  try {
    const rawUrl = target.getURL()
    const url = normalizeUrl(rawUrl)
    if (!url || url === 'about:blank' || url.startsWith('data:')) {
      return { success: false, error: 'No valid page loaded' }
    }

      await waitForWebContentsReady(target, 15000).catch(() => {})

      const script = `
        (function() {
          ${ELEMENT_FINDER_UTILS_SCRIPT}
          ${BROWSER_ACTION_SCRIPTS}
          
          return extractPageContent();
        })();
      `.trim()
      const inPageResult = await target.executeJavaScript(script, true).catch(() => null)

      if (inPageResult && typeof inPageResult === 'object') {
        const title = typeof inPageResult.title === 'string' ? inPageResult.title.trim() : ''
        const subtitle = typeof inPageResult.subtitle === 'string' ? inPageResult.subtitle.trim() : ''
        const body = typeof inPageResult.body === 'string' ? inPageResult.body.trim() : ''

        if (title || subtitle || body) {
          const result: string[] = []
          if (title) result.push(`Title: ${title}`)
          if (subtitle) result.push(`Subtitle: ${subtitle}`)
          if (body) result.push(`Content:\n${body}`)

          return {
            success: true,
            content: result.join('\n\n'),
            title,
            subtitle,
            body
          }
        }
      }

      const browser = await chromium.launch({ headless: true })
      try {
        const context = await browser.newContext({
          userAgent:
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        })
        await context.route('**/*', (route) => {
          const type = route.request().resourceType()
          if (type === 'image' || type === 'media' || type === 'font') {
            return route.abort()
          }
          return route.continue()
        })
        const page = await context.newPage()

        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 })
        await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {})
        await Promise.race([
          page.waitForSelector('article, main, [role="article"]', { timeout: 8000 }).catch(() => {}),
          page
            .waitForFunction(() => (document.body?.innerText || '').trim().length > 400, { timeout: 8000 })
            .catch(() => {})
        ])
        await page.waitForTimeout(500)

        let title = ''
        try {
          const titleElement = page.locator('h1').first()
          if (await titleElement.count() > 0) {
            title = (await titleElement.textContent()) || ''
            title = title.trim()
          }
        } catch {}

        let subtitle = ''
        try {
          const subtitleElement = page.locator('h2').first()
          if (await subtitleElement.count() > 0) {
            subtitle = (await subtitleElement.textContent()) || ''
            subtitle = subtitle.trim()
          }
        } catch {}

        const articleSelectors = [
          'article',
          'main',
          '[role="article"]',
          '.article-content',
          '.post-content',
          '.entry-content',
          '#content article',
          '#main article'
        ]

        let content = ''
        let articleElement = null

        for (const selector of articleSelectors) {
          try {
            const element = page.locator(selector).first()
            if (await element.count() > 0) {
              articleElement = element
              break
            }
          } catch {}
        }

        if (articleElement) {
          const paragraphs = await articleElement.locator('p, div[class*="content"], div[class*="text"]').allTextContents()
          content = paragraphs
            .map(p => p.trim())
            .filter(p => p.length > 20 && !p.match(/^(广告|Advertisement|Ad|Subscribe|订阅)/i))
            .join('\n\n')
        } else {
          const allParagraphs = await page.locator('p').allTextContents()
          content = allParagraphs
            .map(p => p.trim())
            .filter(p => p.length > 20 && !p.match(/^(广告|Advertisement|Ad|Subscribe|订阅)/i))
            .slice(0, 20)
            .join('\n\n')
        }

        const result: string[] = []
        if (title) result.push(`Title: ${title}`)
        if (subtitle) result.push(`Subtitle: ${subtitle}`)
        if (content) result.push(`Content:\n${content}`)

        return {
          success: true,
          content: result.join('\n\n'),
          title,
          subtitle,
          body: content
        }
      } finally {
        await browser.close().catch(() => {})
      }
  } catch (error) {
    logError('Error getting page content:', error)
    return { success: false, error: String(error) }
  }
})

// run-browser-action IPC 已由 WebSocket 通道替代

// 获取当前活动标签页 ID
ipcMain.handle('get-current-tab-id', (event) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) {
    return { success: false, tabId: null }
  }
  
  const tabId = activeTabs.get(window.id)
  return { success: true, tabId: tabId || null }
})

ipcMain.handle('open-url-in-new-tab', (event, { url }) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window || !url || typeof url !== 'string') {
    return { success: false }
  }
  window.webContents.send('open-url-in-new-tab', { url })
  return { success: true }
})

ipcMain.handle('start-silent-update', async (event) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  return startSilentUpdate(window || null)
})
