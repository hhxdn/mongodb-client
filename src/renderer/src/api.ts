/** 渲染层 IPC 封装：统一走 window.mongoStudio.invoke，便于集中处理错误 */
export const api = {
  invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
    return window.mongoStudio.invoke(channel, ...args) as Promise<T>
  },
  on(channel: string, listener: (payload: any) => void): () => void {
    return window.mongoStudio.on(channel, listener)
  }
}

/** 把任意异常转成可展示文案（去掉 Electron 包装前缀） */
export function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^Error:\s*/, '')
    .replace(/^MongoServerError:\s*/, '')
}