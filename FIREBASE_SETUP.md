# Firebase 後台設定計畫

更新日期：2026-06-25

## 目標

將學生資料庫從前端匿名示範資料與瀏覽器本機暫存，升級為 Firebase Firestore 雲端資料庫。正式版由學校帳號登入後管理學生資料，GitHub Pages 仍負責提供前端網站。

## 目前已完成的 Firebase 架構

- 已安裝 Firebase Web SDK
- 已新增 Firebase 初始化與服務層：`src/lib/firebase.ts`
- 已新增 Google 登入按鈕與登出流程
- 已支援登入後從 Firestore 載入學生資料
- 已新增 Firebase Functions 後端校對函式：`validateRosterRows`
- 前端已支援登入後優先呼叫後端校對；若 Functions 尚未部署或失敗，會自動退回本機校對
- 已支援上傳學務系統 `.xls` 後同步寫入 Firestore
- 已支援超過 500 筆學生資料分批寫入
- 已新增 Firestore Rules：`firestore.rules`
- 已新增 Firebase 設定檔：`firebase.json`
- 已新增 GitHub Actions Firebase secrets 對應
- 已保留無 Firebase 設定時的匿名示範模式

## Firestore 資料模型

### `students/{studentId}`

```ts
{
  id: string
  studentNo: string
  grade: number
  classNo: number
  className: string
  classCode: string
  seatNo: string
  name: string
  gender: string
  sourceFile: string
  updatedAt: Timestamp
}
```

### `studentDatabaseMeta/current`

```ts
{
  sourceFile: string
  studentCount: number
  updatedAt: Timestamp
}
```

### `validations/{validationId}`

由 Firebase Functions 建立，用於保存每次後端校對的摘要紀錄；不保存原始檔，也不保存完整學生名單。

```ts
{
  createdAt: Timestamp
  createdByUid: string
  createdByEmail: string
  source: "file" | "rows" | "ocr"
  fileName: string | null
  fileKind: string | null
  rowCount: number
  parserConfidence: number | null
  parserWarnings: string[]
  summary: {
    total: number
    pass: number
    warning: number
    error: number
    usable: boolean
  }
  issueCount: number
  issueStatusCounts: {
    warning: number
    error: number
  }
  issuePreview: Array<{
    rowNo: number
    sourceLabel: string | null
    status: "warning" | "error"
    issue: string
    confidence: number
  }>
}
```

### `admins/{uid}`

用來判斷誰可以讀寫學生資料。第一位管理員需要手動從 Firebase Console 建立。

```ts
{
  email: "ipad@mail2.smes.tyc.edu.tw",
  role: "admin",
  createdAt: Timestamp
}
```

### `ocrJobs/{jobId}`

由 Firebase Functions 建立，用來追蹤掃描 PDF 的背景辨識工作。原始 PDF 不存進 Firestore，只記錄短期 Storage path 與校對結果摘要。

```ts
{
  createdAt: Timestamp
  updatedAt: Timestamp
  expiresAt: Timestamp
  createdByUid: string
  createdByEmail: string
  fileName: string
  storageBucket: string
  storagePath: string
  status: "queued" | "processing" | "completed" | "failed"
  progress: number
  resultValidationId: string | null
  errorMessage: string | null
}
```

## Firebase Functions

後端程式位於：

```txt
functions/src/index.ts
```

目前已建立 callable functions：

```txt
validateRosterRows
validateRosterFile
createOcrJob
processOcrJob
```

職責：

- 驗證呼叫者必須是石門國小學校帳號
- 從 Firestore `students` collection 讀取正式學生資料庫
- `validateRosterRows`：接收前端已辨識出的列資料（班級、座號、姓名、來源列號）
- `validateRosterFile`：接收 `.xlsx` / `.csv` / `.docx` / 文字型 PDF 檔案內容，在後端解析欄位與資料列
- `createOcrJob`：建立掃描 PDF 的背景 OCR 工作紀錄，並將原始 PDF 暫存到短期 Storage path
- `processOcrJob`：由 Storage finalized event 觸發，讀取 PDF、更新 job 狀態、完成辨識後走同一套後端校對流程
- 在後端完成學生資料比對與中文姓名模糊校正
- 回傳 `summary` 與 `issues`，讓前端只呈現整份名單是否正確與問題清單
- 將校對摘要寫入 Firestore `validations`，方便後續追蹤與除錯

本機編譯：

```bash
cd functions
npm install
npm run build
```

部署時請使用學校帳號：

```bash
firebase --account=ipad@mail2.smes.tyc.edu.tw deploy --only functions
```

若同時部署安全規則：

```bash
firebase --account=ipad@mail2.smes.tyc.edu.tw deploy --only firestore:rules,storage
```

## 安全規則摘要

目前規則採保守設計：

- 未登入：不能讀寫任何學生資料
- 已登入但不是學校帳號：不能讀寫學生資料
- 學校帳號（`@mail2.smes.tyc.edu.tw`，且電子郵件已驗證）：可以讀取學生資料，不能更新
- 管理員且為學校帳號：可以更新學生資料
- 其他未知 collection：全部拒絕
- `validations`：老師可讀自己的校對紀錄，admin 可讀全部；寫入只允許 Functions 後端
- `ocrJobs`：老師可讀自己的 OCR 工作，admin 可讀全部；寫入只允許 Functions 後端
- `storage.rules`：預設拒絕前端讀寫；OCR 暫存 PDF 只由 Functions Admin SDK 建立、讀取與刪除

## Firebase 專案建立步驟

教學專案請使用學校帳號：

```bash
firebase --account=ipad@mail2.smes.tyc.edu.tw projects:list
```

建議建立或選擇一個 Firebase project，例如：

```txt
student-list-checker
```

若需要登入，請用互動視窗：

```powershell
Start-Process cmd.exe -ArgumentList '/k','firebase login:add'
```

## 必要 Firebase Console 設定

1. 建立 Firebase Web App
2. 啟用 Firestore Database
3. 啟用 Authentication
4. 啟用 Google 登入供應商
5. Authentication Authorized domains 加入：

```txt
cagoooo.github.io
localhost
127.0.0.1
```

6. Firestore Console 手動新增第一位管理員：

```txt
collection: admins
document id: 第一位管理員登入後的 Firebase Auth uid
fields:
  email: ipad@mail2.smes.tyc.edu.tw
  role: admin
```

## 本機 `.env`

複製 `.env.example` 為 `.env`，填入 Firebase Web App config：

```bash
cp .env.example .env
```

```txt
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_PROJECT_ID=
VITE_FIREBASE_STORAGE_BUCKET=
VITE_FIREBASE_MESSAGING_SENDER_ID=
VITE_FIREBASE_APP_ID=
VITE_FIREBASE_FUNCTIONS_REGION=asia-east1
```

## GitHub Secrets

GitHub Pages 需要以下 secrets：

```txt
VITE_FIREBASE_API_KEY
VITE_FIREBASE_AUTH_DOMAIN
VITE_FIREBASE_PROJECT_ID
VITE_FIREBASE_STORAGE_BUCKET
VITE_FIREBASE_MESSAGING_SENDER_ID
VITE_FIREBASE_APP_ID
VITE_FIREBASE_FUNCTIONS_REGION
```

設定後 GitHub Actions 會把這些值注入前端 build。

## 部署 Firestore Rules

確認 `.firebaserc` 或 CLI 指定 project 後執行：

```bash
firebase --account=ipad@mail2.smes.tyc.edu.tw deploy --only firestore:rules
```

## API Key 限制建議

正式上線後，請到 GCP Console 限制 Firebase Browser key：

Allowed referrers 建議：

```txt
https://cagoooo.github.io/*
http://localhost:*
http://127.0.0.1:*
```

API targets 至少包含：

```txt
firestore.googleapis.com
identitytoolkit.googleapis.com
securetoken.googleapis.com
firebaseinstallations.googleapis.com
```

## 下一步

1. 建立 Firebase project 或指定現有 project
2. 提供 Web App config
3. 設定 GitHub Secrets
4. 部署 Firestore Rules 與 Functions
5. 第一次登入後取得 Auth UID
6. 在 Firestore 建立 `admins/{uid}`
7. 用「更新學生資料庫」上傳學務系統匯出檔

## 規則自動部署（GitHub Actions）

- 推上 main 且 `firestore.rules` 或 `storage.rules` 有改動時，`.github/workflows/deploy-firebase.yml` 會自動發布規則，並讀回線上內容核對。
- 登入採 Workload Identity Federation，GitHub 不存放金鑰；只有本 repo 的 main 分支能使用部署帳號，該帳號只有 `roles/firebaserules.admin` 權限。
- Cloud Functions 與 Firestore 索引不在自動流程內，仍需手動部署。
