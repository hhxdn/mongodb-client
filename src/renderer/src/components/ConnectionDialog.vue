<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { api, errorText } from '../api'
import type { AuthMechanism, ConnectionProfile, ReadPreference, SessionSummary } from '../types'
import { useAppStore } from '../stores/app'

const props = defineProps<{ modelValue: boolean; profile: ConnectionProfile | null }>()
const emit = defineEmits<{ 'update:modelValue': [boolean]; saved: [] }>()

const store = useAppStore()
const saving = ref(false)
const testing = ref(false)
const testResult = ref<SessionSummary | null>(null)

/** 表单模型：密码单独字段，避免把密文当明文回填 */
const form = reactive({
  name: '',
  color: '#13aa52',
  mode: 'fields' as 'fields' | 'uri',
  uri: '',
  hosts: [{ host: '127.0.0.1', port: 27017 }],
  username: '',
  password: '',
  authSource: '',
  authMechanism: 'DEFAULT' as AuthMechanism,
  replicaSet: '',
  directConnection: true,
  tls: false,
  tlsCAFile: '',
  tlsAllowInvalidCertificates: false,
  defaultDatabase: '',
  readPreference: 'primary' as ReadPreference,
  sshEnabled: false,
  sshHost: '',
  sshPort: 22,
  sshUsername: '',
  sshPassword: '',
  sshKeyPath: '',
  sshPassphrase: ''
})

const title = computed(() => (props.profile ? `编辑连接 · ${props.profile.name}` : '新建 MongoDB 连接'))

/** 弹窗打开时用当前配置回填；密码永远留空 */
watch(
  () => props.modelValue,
  (visible) => {
    if (!visible) return
    testResult.value = null
    const profile = props.profile
    form.name = profile?.name ?? ''
    form.color = profile?.color ?? '#13aa52'
    form.mode = profile?.mode ?? 'fields'
    form.uri = profile?.uri ?? ''
    form.hosts = profile?.hosts?.length ? profile.hosts.map((item) => ({ ...item })) : [{ host: '127.0.0.1', port: 27017 }]
    form.username = profile?.username ?? ''
    form.password = ''
    form.authSource = profile?.authSource ?? ''
    form.authMechanism = profile?.authMechanism ?? 'DEFAULT'
    form.replicaSet = profile?.replicaSet ?? ''
    form.directConnection = profile?.directConnection ?? true
    form.tls = profile?.tls ?? false
    form.tlsCAFile = profile?.tlsCAFile ?? ''
    form.tlsAllowInvalidCertificates = profile?.tlsAllowInvalidCertificates ?? false
    form.defaultDatabase = profile?.defaultDatabase ?? ''
    form.readPreference = profile?.readPreference ?? 'primary'
    form.sshEnabled = profile?.ssh?.enabled ?? false
    form.sshHost = profile?.ssh?.host ?? ''
    form.sshPort = profile?.ssh?.port ?? 22
    form.sshUsername = profile?.ssh?.username ?? ''
    form.sshPassword = ''
    form.sshKeyPath = profile?.ssh?.privateKeyPath ?? ''
    form.sshPassphrase = profile?.ssh?.passphrase ?? ''
  }
)

/** 组装提交体：密码只在用户输入时携带 */
function payload(): Record<string, unknown> {
  return {
    id: props.profile?.id,
    name: form.name,
    color: form.color,
    mode: form.mode,
    uri: form.mode === 'uri' ? form.uri : undefined,
    hosts: form.hosts,
    username: form.username,
    ...(form.password ? { password: form.password } : {}),
    authSource: form.authSource,
    authMechanism: form.authMechanism,
    replicaSet: form.replicaSet,
    directConnection: form.directConnection,
    tls: form.tls,
    tlsCAFile: form.tlsCAFile,
    tlsAllowInvalidCertificates: form.tlsAllowInvalidCertificates,
    defaultDatabase: form.defaultDatabase,
    readPreference: form.readPreference,
    ssh: {
      enabled: form.sshEnabled,
      host: form.sshHost,
      port: form.sshPort,
      username: form.sshUsername,
      privateKeyPath: form.sshKeyPath || undefined,
      passphrase: form.sshPassphrase || undefined
    },
    ...(form.sshPassword ? { sshPassword: form.sshPassword } : {})
  }
}

/** 基础校验：分项模式至少一个地址；URI 模式必须填串 */
function validate(): boolean {
  if (!form.name.trim()) {
    ElMessage.warning('请填写连接名称')
    return false
  }
  if (form.mode === 'uri' && !form.uri.trim()) {
    ElMessage.warning('请填写连接字符串')
    return false
  }
  if (form.mode === 'fields' && !form.hosts.some((item) => item.host.trim())) {
    ElMessage.warning('请至少填写一个主机地址')
    return false
  }
  if (form.sshEnabled && (!form.sshHost.trim() || !form.sshUsername.trim())) {
    ElMessage.warning('SSH 隧道需要填写跳板机地址与用户名')
    return false
  }
  return true
}

/** 测试连接：复用主进程同一套建连逻辑 */
async function test(): Promise<void> {
  if (!validate()) return
  testing.value = true
  testResult.value = null
  try {
    testResult.value = await api.invoke<SessionSummary>('conn:test', payload())
    ElMessage.success('连接成功')
  } catch (err) {
    ElMessage.error(errorText(err))
  } finally {
    testing.value = false
  }
}

/** 保存并关闭 */
async function save(): Promise<void> {
  if (!validate()) return
  saving.value = true
  try {
    await store.saveProfile(payload() as never)
    ElMessage.success(props.profile ? '连接已更新' : '连接已创建')
    emit('saved')
    emit('update:modelValue', false)
  } catch (err) {
    ElMessage.error(errorText(err))
  } finally {
    saving.value = false
  }
}

/** 选择 TLS CA 或 SSH 私钥文件 */
async function pickFile(kind: 'ca' | 'key'): Promise<void> {
  const path = await api.invoke<string | null>('app:pickFile', kind === 'ca' ? '选择 TLS CA 证书' : '选择 SSH 私钥')
  if (!path) return
  if (kind === 'ca') form.tlsCAFile = path
  else form.sshKeyPath = path
}

/** 增删主机行 */
function addHost(): void {
  form.hosts.push({ host: '', port: 27017 })
}
function removeHost(index: number): void {
  if (form.hosts.length === 1) return
  form.hosts.splice(index, 1)
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="title"
    width="680px"
    top="6vh"
    :close-on-click-modal="false"
    @update:model-value="(value: boolean) => emit('update:modelValue', value)"
  >
    <el-form label-width="104px" label-position="left" class="conn-form">
      <div class="form-grid">
        <el-form-item label="连接名称" required>
          <el-input v-model="form.name" placeholder="例如：本地开发库 / 生产只读" />
        </el-form-item>
        <el-form-item label="色标">
          <el-color-picker v-model="form.color" size="small" />
        </el-form-item>
      </div>

      <el-form-item label="填写方式">
        <el-radio-group v-model="form.mode">
          <el-radio-button value="fields">主机分项</el-radio-button>
          <el-radio-button value="uri">连接字符串</el-radio-button>
        </el-radio-group>
      </el-form-item>

      <template v-if="form.mode === 'uri'">
        <el-form-item label="URI" required>
          <el-input
            v-model="form.uri"
            type="textarea"
            :rows="2"
            placeholder="mongodb://user:pass@host:27017/?authSource=admin 或 mongodb+srv://..."
            class="mono"
          />
        </el-form-item>
        <el-alert
          v-if="form.sshEnabled"
          type="warning"
          :closable="false"
          show-icon
          title="mongodb+srv:// 不支持 SSH 隧道；如需隧道请改用主机分项填写单节点"
        />
      </template>

      <template v-else>
        <el-form-item label="主机列表">
          <div class="host-list">
            <div v-for="(host, index) in form.hosts" :key="index" class="host-row">
              <el-input v-model="host.host" placeholder="127.0.0.1" class="host-input" />
              <el-input-number v-model="host.port" :min="1" :max="65535" :controls="false" class="port-input" />
              <button class="icon-btn" :disabled="form.hosts.length === 1" @click.prevent="removeHost(index)">
                <el-icon><Minus /></el-icon>
              </button>
            </div>
            <el-button size="small" text type="primary" @click.prevent="addHost">
              <el-icon><Plus /></el-icon> 添加节点
            </el-button>
          </div>
        </el-form-item>
      </template>

      <div class="form-grid">
        <el-form-item label="用户名">
          <el-input v-model="form.username" placeholder="可留空（无认证）" autocomplete="off" />
        </el-form-item>
        <el-form-item label="密码">
          <el-input
            v-model="form.password"
            type="password"
            show-password
            autocomplete="new-password"
            :placeholder="profile ? '留空表示不修改' : '无认证可留空'"
          />
        </el-form-item>
      </div>

      <div class="form-grid">
        <el-form-item label="authSource">
          <el-input v-model="form.authSource" placeholder="默认 admin（认证库）" />
        </el-form-item>
        <el-form-item label="认证机制">
          <el-select v-model="form.authMechanism" class="full">
            <el-option label="自动（SCRAM-SHA-256 优先）" value="DEFAULT" />
            <el-option label="SCRAM-SHA-256" value="SCRAM-SHA-256" />
            <el-option label="SCRAM-SHA-1" value="SCRAM-SHA-1" />
            <el-option label="MONGODB-X509" value="MONGODB-X509" />
          </el-select>
        </el-form-item>
      </div>

      <div class="form-grid">
        <el-form-item label="副本集名">
          <el-input v-model="form.replicaSet" placeholder="可留空" />
        </el-form-item>
        <el-form-item label="读偏好">
          <el-select v-model="form.readPreference" class="full">
            <el-option label="primary（主节点）" value="primary" />
            <el-option label="primaryPreferred" value="primaryPreferred" />
            <el-option label="secondary（从节点）" value="secondary" />
            <el-option label="secondaryPreferred" value="secondaryPreferred" />
            <el-option label="nearest" value="nearest" />
          </el-select>
        </el-form-item>
      </div>

      <div class="form-grid">
        <el-form-item label="默认数据库">
          <el-input v-model="form.defaultDatabase" placeholder="连接后自动展开，例如 demo" />
        </el-form-item>
        <el-form-item label="连接模式">
          <el-checkbox v-model="form.directConnection">直连单节点（不做拓扑发现）</el-checkbox>
        </el-form-item>
      </div>

      <el-divider content-position="left">TLS / SSH</el-divider>

      <div class="form-grid">
        <el-form-item label="TLS">
          <el-checkbox v-model="form.tls">启用 TLS</el-checkbox>
        </el-form-item>
        <el-form-item label="证书校验">
          <el-checkbox v-model="form.tlsAllowInvalidCertificates" :disabled="!form.tls">允许无效证书</el-checkbox>
        </el-form-item>
      </div>

      <el-form-item label="CA 证书" v-if="form.tls">
        <div class="file-row">
          <el-input v-model="form.tlsCAFile" placeholder="pem 文件路径（可留空使用系统 CA）" class="mono" />
          <el-button @click="pickFile('ca')">选择</el-button>
        </div>
      </el-form-item>

      <el-form-item label="SSH 隧道">
        <el-checkbox v-model="form.sshEnabled">通过跳板机访问</el-checkbox>
      </el-form-item>

      <template v-if="form.sshEnabled">
        <div class="form-grid">
          <el-form-item label="跳板机">
            <el-input v-model="form.sshHost" placeholder="10.0.0.12" />
          </el-form-item>
          <el-form-item label="端口">
            <el-input-number v-model="form.sshPort" :min="1" :max="65535" :controls="false" class="full" />
          </el-form-item>
        </div>
        <div class="form-grid">
          <el-form-item label="SSH 用户">
            <el-input v-model="form.sshUsername" placeholder="root" />
          </el-form-item>
          <el-form-item label="SSH 密码">
            <el-input
              v-model="form.sshPassword"
              type="password"
              show-password
              :placeholder="profile ? '留空表示不修改' : '使用私钥可留空'"
            />
          </el-form-item>
        </div>
        <el-form-item label="私钥文件">
          <div class="file-row">
            <el-input v-model="form.sshKeyPath" placeholder="~/.ssh/id_rsa" class="mono" />
            <el-button @click="pickFile('key')">选择</el-button>
          </div>
        </el-form-item>
        <el-form-item label="私钥口令">
          <el-input v-model="form.sshPassphrase" type="password" show-password placeholder="私钥无口令可留空" />
        </el-form-item>
      </template>

      <el-alert v-if="testResult" type="success" :closable="false" show-icon class="test-result">
        <template #title>
          连接正常 · MongoDB {{ testResult.version }} · {{ testResult.topology }} · {{ testResult.databases }} 个库
        </template>
      </el-alert>
    </el-form>

    <template #footer>
      <div class="dialog-footer">
        <el-button :loading="testing" @click="test">测试连接</el-button>
        <div class="footer-right">
          <el-button @click="emit('update:modelValue', false)">取消</el-button>
          <el-button type="primary" :loading="saving" @click="save">保存</el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.conn-form :deep(.el-form-item) {
  margin-bottom: 12px;
}

.form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 14px;
}

.form-grid :deep(.el-form-item__content) {
  min-width: 0;
}

.full {
  width: 100%;
}

.host-list {
  display: grid;
  gap: 6px;
  width: 100%;
}

.host-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.host-input {
  flex: 1;
}

.port-input {
  width: 90px;
}

.file-row {
  display: flex;
  gap: 8px;
  width: 100%;
}

.test-result {
  margin-top: 4px;
}

.dialog-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.footer-right {
  display: flex;
  gap: 8px;
}

.icon-btn {
  border: none;
  background: transparent;
  color: var(--ms-text-dim);
  width: 24px;
  height: 24px;
  border-radius: 6px;
  cursor: pointer;
}

.icon-btn:hover {
  background: rgba(255, 255, 255, 0.06);
}

.icon-btn:disabled {
  opacity: 0.3;
  cursor: default;
}
</style>