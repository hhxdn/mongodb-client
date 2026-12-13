<script setup lang="ts">
import { ElMessage, ElMessageBox } from 'element-plus'
import { useAppStore } from '../stores/app'
import type { AppSettings } from '../types'

const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [boolean] }>()

const store = useAppStore()

/** 设置项直接更新并落盘，滚动条等外观即时生效 */
async function patch(patchValue: Partial<AppSettings>): Promise<void> {
  try {
    await store.updateSettings(patchValue)
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err))
  }
}

/** 清空查询历史 */
async function clearHistory(): Promise<void> {
  try {
    await ElMessageBox.confirm('确定清空控制台与查询历史？', '清空历史', { type: 'warning' })
    await store.clearHistory()
    ElMessage.success('已清空')
  } catch {
    // 取消
  }
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="设置"
    width="520px"
    @update:model-value="(value: boolean) => emit('update:modelValue', value)"
  >
    <el-form label-width="120px" label-position="left">
      <el-form-item label="主题">
        <el-radio-group :model-value="store.settings.theme" @update:model-value="(v: any) => patch({ theme: v })">
          <el-radio-button value="dark">深色</el-radio-button>
          <el-radio-button value="light">浅色</el-radio-button>
          <el-radio-button value="system">跟随系统</el-radio-button>
        </el-radio-group>
      </el-form-item>

      <el-form-item label="每页文档数">
        <el-input-number
          :model-value="store.settings.pageSize"
          :min="10"
          :max="500"
          :step="10"
          @update:model-value="(v: number | undefined) => patch({ pageSize: v ?? 50 })"
        />
        <span class="hint">文档列表分页大小</span>
      </el-form-item>

      <el-form-item label="单次最多返回">
        <el-input-number
          :model-value="store.settings.maxDocs"
          :min="50"
          :max="5000"
          :step="50"
          @update:model-value="(v: number | undefined) => patch({ maxDocs: v ?? 500 })"
        />
        <span class="hint">防止误查百万文档把界面拖死</span>
      </el-form-item>

      <el-form-item label="Schema 采样">
        <el-input-number
          :model-value="store.settings.schemaSampleSize"
          :min="20"
          :max="2000"
          :step="20"
          @update:model-value="(v: number | undefined) => patch({ schemaSampleSize: v ?? 200 })"
        />
        <span class="hint">结构分析随机采样条数</span>
      </el-form-item>

      <el-form-item label="编辑器字号">
        <el-input-number
          :model-value="store.settings.editorFontSize"
          :min="10"
          :max="18"
          @update:model-value="(v: number | undefined) => patch({ editorFontSize: v ?? 12 })"
        />
      </el-form-item>

      <el-form-item label="历史记录">
        <el-button size="small" @click="clearHistory">清空查询历史</el-button>
      </el-form-item>
    </el-form>

    <div class="about">
      <div class="ms-panel-title">关于</div>
      <div class="about-line">Mongo Studio v0.1.0 · Electron {{ window.mongoStudio?.versions.electron }}</div>
      <div class="about-line text-faint">Chrome {{ window.mongoStudio?.versions.chrome }} · Node {{ window.mongoStudio?.versions.node }}</div>
      <div class="about-line text-faint">密码使用系统钥匙串加密存储，数据库连接只在主进程执行</div>
    </div>
  </el-dialog>
</template>

<style scoped>
.hint {
  margin-left: 10px;
  font-size: 11.5px;
  color: var(--ms-text-faint);
}

.about {
  border-top: 1px solid var(--ms-border-soft);
  padding-top: 12px;
  margin-top: 4px;
}

.about-line {
  font-size: 12px;
  margin-top: 6px;
}
</style>