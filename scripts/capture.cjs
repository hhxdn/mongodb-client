/**
 * 界面截图脚本（开发自测用）
 * 运行：node scripts/capture.cjs [页面名...]
 * 依赖本地 mongod 与 scripts/seed-demo.cjs 的演示数据。
 */
const { spawnSync } = require('child_process')
const path = require('path')

const root = path.resolve(__dirname, '..')
const electron = require('electron')
const shots = path.join(root, 'docs', 'screenshots')

/** 打开“本地自测”连接并选中 orders 集合 */
const baseSteps = [
  {
    script:
      '(()=>{const el=[...document.querySelectorAll(".conn-item")].find(e=>e.textContent.includes("本地自测")); if(el) el.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}));})()',
    wait: 4500
  },
  {
    script:
      '(()=>{const rows=[...document.querySelectorAll(".tree-coll-row")]; const r=rows.find(e=>e.textContent.includes("orders")); if(r) r.click();})()',
    wait: 7000
  }
]

/** 点击顶部导航 */
function nav(label, wait = 2600) {
  return {
    script: `(()=>{const el=[...document.querySelectorAll(".view-nav-item")].find(e=>e.textContent.includes("${label}")); if(el) el.click();})()`,
    wait
  }
}

/** 各页面的额外步骤 */
const jobs = {
  documents: { steps: [] },
  aggregation: { steps: [nav('聚合', 2600)] },
  indexes: {
    steps: [
      nav('索引', 2200),
      {
        script:
          '(()=>{const btn=[...document.querySelectorAll(".explain-pane button")].find(e=>e.textContent.trim()==="分析"); if(btn) btn.click();})()',
        wait: 2200
      }
    ]
  },
  schema: { steps: [nav('结构', 3000)] },
  console: {
    steps: [
      nav('控制台', 1200),
      {
        script:
          '(()=>{const ta=document.querySelector(".console-input textarea"); const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set; set.call(ta,\'db.orders.countDocuments({ status: "paid" })\'); ta.dispatchEvent(new Event("input",{bubbles:true})); const btn=[...document.querySelectorAll(".console-actions button")].find(e=>e.textContent.includes("执行")); if(btn) btn.click();})()',
        wait: 2200
      }
    ]
  },
  monitor: { steps: [nav('监控', 5200)] }
}

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(jobs)

for (const name of wanted) {
  const job = jobs[name]
  if (!job) {
    console.error(`unknown page: ${name}`)
    process.exitCode = 1
    continue
  }
  const target = path.join(shots, `${name}.png`)
  console.log(`capture ${name} -> ${target}`)
  const result = spawnSync(electron, ['out/main/index.js'], {
    cwd: root,
    env: {
      ...process.env,
      MONGO_STUDIO_TEST_SHOT: target,
      MONGO_STUDIO_TEST_STEPS: JSON.stringify([...baseSteps, ...job.steps])
    },
    stdio: 'inherit',
    timeout: 120000
  })
  if (result.status !== 0) {
    console.error(`capture ${name} failed with ${result.status}`)
    process.exitCode = 1
  }
}