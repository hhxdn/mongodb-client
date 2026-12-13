import { contextBridge, ipcRenderer } from 'electron'

/**
 * 预加载脚本：只暴露受控的 invoke / on，渲染层无法直接触达 fs、net。
 * 所有数据库操作都必须经主进程白名单 channel。
 */
const api = {
  invoke: (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args),
  /** 订阅主进程推送；返回取消订阅函数 */
  on: (channel: string, listener: (payload: any) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: any): void => listener(payload)
    ipcRenderer.on(channel, wrapped)
    return () => ipcRenderer.removeListener(channel, wrapped)
  },
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  }
}

contextBridge.exposeInMainWorld('mongoStudio', api)

export type MongoStudioApi = typeof api