import type { MongoStudioApi } from './index'

declare global {
  interface Window {
    mongoStudio: MongoStudioApi
  }
}

export {}