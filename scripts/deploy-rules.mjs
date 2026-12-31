// 部署 Firestore／Storage 規則，發布後讀回線上內容核對。
// 直接呼叫 Firebase Rules API，部署帳號只需要 roles/firebaserules.admin。
// 用法：ACCESS_TOKEN=... node scripts/deploy-rules.mjs [--check]
//   --check 只比對線上規則與本機檔案，不發布
//   在本機用個人 Google 帳號執行時，另外設定 QUOTA_PROJECT=mbti-classroom-smes
import { readFile } from 'node:fs/promises'

const PROJECT_ID = 'mbti-classroom-smes'
const API = 'https://firebaserules.googleapis.com/v1'
const TARGETS = [
  { file: 'firestore.rules', release: 'cloud.firestore' },
  { file: 'storage.rules', release: `firebase.storage/${PROJECT_ID}.firebasestorage.app` },
]

const token = process.env.ACCESS_TOKEN
if (!token) throw new Error('缺少 ACCESS_TOKEN')
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
if (process.env.QUOTA_PROJECT) headers['x-goog-user-project'] = process.env.QUOTA_PROJECT
const checkOnly = process.argv.includes('--check')

async function call(method, path, body) {
  const response = await fetch(`${API}/${path}`, {
    method,
    headers,
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${path} 失敗（${response.status}）：${text}`)
  return JSON.parse(text)
}

const normalize = (text) => text.replace(/\r\n/g, '\n').trim()

async function liveMatches({ release, source }) {
  const { rulesetName } = await call('GET', `projects/${PROJECT_ID}/releases/${release}`)
  const ruleset = await call('GET', rulesetName)
  return normalize(ruleset.source.files[0].content) === normalize(source)
}

const targets = await Promise.all(
  TARGETS.map(async (target) => ({ ...target, source: await readFile(target.file, 'utf8') })),
)

if (!checkOnly) {
  // 先建立全部規則集：任一份語法有誤就會在這裡停下，不會只發布一半
  for (const target of targets) {
    const ruleset = await call('POST', `projects/${PROJECT_ID}/rulesets`, {
      source: { files: [{ name: target.file, content: target.source }] },
    })
    target.rulesetName = ruleset.name
  }
  for (const { file, release, rulesetName } of targets) {
    const name = `projects/${PROJECT_ID}/releases/${release}`
    await call('PATCH', name, { release: { name, rulesetName } })
    console.log(`已發布 ${file} → ${release}`)
  }
}

let mismatched = false
for (const target of targets) {
  const same = await liveMatches(target)
  console.log(`${same ? '✅ 線上與檔案一致' : '❌ 線上與檔案不同'}：${target.file}`)
  if (!same) mismatched = true
}
if (mismatched) process.exitCode = 1
