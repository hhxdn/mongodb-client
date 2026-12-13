import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import * as ElementPlusIcons from '@element-plus/icons-vue'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import App from './App.vue'
import './styles/main.css'

// 标记运行平台：macOS 需要给标题栏红绿灯留白
document.body.classList.add(`platform-${window.mongoStudio?.platform || 'web'}`)

const app = createApp(App)

// 图标全量注册，模板里可直接 <el-icon><Search /></el-icon>
for (const [name, component] of Object.entries(ElementPlusIcons)) {
  app.component(name, component as never)
}

app.use(createPinia())
app.use(ElementPlus, { locale: zhCn, size: 'default' })
app.mount('#app')