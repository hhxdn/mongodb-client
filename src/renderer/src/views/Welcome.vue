<script setup lang="ts">
import { useAppStore } from '../stores/app'

const emit = defineEmits<{ create: []; open: [id: string] }>()
const store = useAppStore()

/** 首页展示的能力清单，和实际功能一一对应 */
const features = [
  { icon: 'Search', title: '查询与分页', desc: 'mongosh 风格过滤/排序/投影，ObjectId 与日期不丢类型' },
  { icon: 'MagicStick', title: '聚合管道', desc: '多阶段编辑、结果表格、$out/$merge 需显式勾选' },
  { icon: 'Connection', title: '索引与执行计划', desc: '复合索引/Wildcard/TTL 选项，Explain 扫描量与选择性' },
  { icon: 'Histogram', title: '结构分析', desc: '随机采样统计字段类型、覆盖率与示例值' },
  { icon: 'Promotion', title: '控制台', desc: 'find/sort/limit 链式调用、增删改、库级命令' },
  { icon: 'Monitor', title: '实时监控', desc: '连接数、QPS、内存与慢操作，2 秒采样曲线' }
]
</script>

<template>
  <div class="welcome">
    <div class="hero">
      <div class="hero-badge">MongoDB GUI</div>
      <h1>Mongo Studio</h1>
      <p class="hero-sub">
        跨平台 MongoDB 桌面客户端，Windows / macOS（Intel 与 Apple Silicon）同一套代码。
        侧边栏浏览库表，查询、聚合、索引、结构分析、控制台与监控放在一个工作区里。
      </p>
      <div class="hero-actions">
        <el-button type="primary" size="large" @click="emit('create')">
          <el-icon><Plus /></el-icon> 新建连接
        </el-button>
        <span class="hero-hint text-faint">双击左侧连接即可打开，支持 SSH 隧道与 TLS</span>
      </div>
    </div>

    <div v-if="store.profiles.length" class="recent">
      <div class="ms-panel-title">最近连接</div>
      <div class="recent-grid">
        <div
          v-for="profile in store.profiles"
          :key="profile.id"
          class="recent-card ms-card"
          @click="emit('open', profile.id)"
        >
          <span class="recent-dot" :style="{ background: profile.color }" />
          <div class="recent-main">
            <div class="recent-name">{{ profile.name }}</div>
            <div class="recent-addr mono text-faint">
              <template v-if="profile.mode === 'uri'">{{ profile.uri?.replace(/\/\/[^@]*@/, '//***@') }}</template>
              <template v-else>{{ profile.hosts[0]?.host }}:{{ profile.hosts[0]?.port }}</template>
            </div>
          </div>
          <el-icon class="recent-arrow"><ArrowRight /></el-icon>
        </div>
      </div>
    </div>

    <div class="feature-grid">
      <div v-for="item in features" :key="item.title" class="feature ms-card">
        <div class="feature-icon">
          <el-icon><component :is="item.icon" /></el-icon>
        </div>
        <div class="feature-title">{{ item.title }}</div>
        <div class="feature-desc text-dim">{{ item.desc }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.welcome {
  flex: 1;
  overflow-y: auto;
  padding: 40px 48px 48px;
  max-width: 1080px;
  width: 100%;
  margin: 0 auto;
}

.hero-badge {
  display: inline-block;
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--ms-accent-soft);
  color: var(--ms-green);
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.hero h1 {
  font-size: 34px;
  margin: 14px 0 10px;
  letter-spacing: -0.02em;
}

.hero-sub {
  color: var(--ms-text-dim);
  line-height: 1.8;
  max-width: 720px;
  margin: 0 0 22px;
}

.hero-actions {
  display: flex;
  align-items: center;
  gap: 14px;
}

.hero-hint {
  font-size: 12px;
}

.recent {
  margin-top: 36px;
}

.recent-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 10px;
  margin-top: 10px;
}

.recent-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  cursor: pointer;
  transition: border-color 0.15s, transform 0.15s;
}

.recent-card:hover {
  border-color: var(--ms-accent);
  transform: translateY(-1px);
}

.recent-dot {
  width: 8px;
  height: 34px;
  border-radius: 3px;
}

.recent-main {
  flex: 1;
  min-width: 0;
}

.recent-name {
  font-size: 13px;
  font-weight: 600;
}

.recent-addr {
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent-arrow {
  color: var(--ms-text-faint);
}

.feature-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
  margin-top: 34px;
}

.feature {
  padding: 16px;
}

.feature-icon {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  background: var(--ms-accent-soft);
  color: var(--ms-green);
  margin-bottom: 10px;
}

.feature-title {
  font-weight: 600;
  margin-bottom: 4px;
}

.feature-desc {
  font-size: 12px;
  line-height: 1.65;
}
</style>