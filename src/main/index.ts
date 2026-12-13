/**
 * 主进程入口：窗口、生命周期、自测钩子
 * ------------------------------------------------------------
 * - macOS 使用隐藏式标题栏（红绿灯内嵌），Windows 使用系统标题栏
 * - 自测钩子仅在显式设置环境变量时启用，不影响正常启动路径
 */
import { app, BrowserWindow, nativeTheme, shell } from 'electron'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { registerIpc } from './ipc'
import { closeAllSessions } from './session'
import { getSettings, seedTestProfile } from './store'

/** 主窗口引用；IPC 需要向渲染层推送事件时使用 */
let mainWindow: BrowserWindow | null = null

// 固定应用名，保证开发态与安装包读写同一个 userData 目录
app.setName('Mongo Studio')

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1520,
    height: 940,
    minWidth: 1120,
    minHeight: 700,
    show: false,
    title: 'Mongo Studio',
    backgroundColor: '#0e1116',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: process.platform === 'darwin' ? { x: 16, y: 18 } : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // 自测时把渲染进程日志打到终端，便于定位白屏
  if (process.env['MONGO_STUDIO_TEST_SHOT']) {
    mainWindow.webContents.on('console-message', (_event, _level, message) => {
      console.log(`[renderer] ${message}`)
    })
  }

  // 外链交给系统浏览器，不在应用内打开
  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // UI 自测：按步骤执行脚本、截图后退出
  const shotPath = process.env['MONGO_STUDIO_TEST_SHOT']
  if (shotPath) {
    mainWindow.webContents.on('did-finish-load', () => {
      void (async () => {
        const stepsRaw = process.env['MONGO_STUDIO_TEST_STEPS']
        if (stepsRaw) {
          const steps = JSON.parse(stepsRaw) as Array<{ script: string; wait?: number }>
          for (const step of steps) {
            try {
              await mainWindow!.webContents.executeJavaScript(step.script)
            } catch (err) {
              console.log(`[step-error] ${err instanceof Error ? err.message : String(err)}`)
            }
            await new Promise((resolve) => setTimeout(resolve, step.wait ?? 1200))
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 2500))
        const image = await mainWindow!.webContents.capturePage()
        writeFileSync(shotPath, image.toPNG())
        app.quit()
      })()
    })
  }
}

/** 单实例：重复启动时聚焦已有窗口 */
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.whenReady().then(async () => {
    // 主进程自测：不打开窗口，直接跑一遍真实数据库读写
    if (process.env['MONGO_STUDIO_SMOKE']) {
      const { runSmoke } = await import('./smoke')
      const ok = await runSmoke()
      app.exit(ok ? 0 : 1)
      return
    }

    // 截图自测需要一个现成的连接配置指向本机 mongod
    if (process.env['MONGO_STUDIO_TEST_SHOT']) {
      try {
        seedTestProfile()
      } catch (err) {
        console.log(`[seed] ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    try {
      nativeTheme.themeSource = getSettings().theme
    } catch {
      nativeTheme.themeSource = 'dark'
    }
    registerIpc(() => mainWindow)
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('before-quit', () => {
    // 退出前关闭所有 MongoClient 与 SSH 隧道
    void closeAllSessions()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}