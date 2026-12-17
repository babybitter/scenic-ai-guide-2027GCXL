/**
 * @fileoverview 桌面端桥接类型声明。
 * @description 扩展 Window 并声明 Electron 预加载层提供的应用信息和外链能力。
 * @remarks T-508：桌面渲染进程不再通过桥接读取任何长期数字人凭证；云端数字人统一走服务端短期签名。
 */

export {}

declare global {
  interface Window {
    shuzhiyouzongDesktop?: {
      getAppInfo: () => Promise<{ name: string; version: string; platform: string; arch: string }>
      openExternal: (url: string) => Promise<boolean>
    }
  }
}
