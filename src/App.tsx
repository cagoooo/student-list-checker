import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Download,
  FileSpreadsheet,
  Lock,
  LogIn,
  LogOut,
  RefreshCw,
  Upload,
  XCircle,
} from 'lucide-react'
import studentsData from './data/students.json'
import {
  validateRosterRowsOnBackend,
  validateRosterFileOnBackend,
  createOcrJobOnBackend,
  subscribeOcrJobStatus,
  type BackendValidationIssue,
  type BackendRosterRow,
  type BackendValidationReport,
  type BackendOcrJobStatus,
} from './lib/backendValidation'
import {
  checkIsAdmin,
  isFirebaseEnabled,
  loadFirebaseStudents,
  saveFirebaseStudents,
  signInWithGoogle,
  signOutFirebase,
  subscribeCurrentUser,
} from './lib/firebase'
import { detectColumns, parseExcelTables } from './lib/importer/excel'
import { importRosterFile } from './lib/importer/importRoster'
import { recallColumnMap } from './lib/importer/columnMemory'
import { findBestNameMatch } from './lib/importer/nameMatch'
import {
  hydrateRow,
  normalizeClass,
  normalizeName,
  parseStudentsFromTable,
} from './lib/importer/studentSource'
import type { CandidateTable } from './lib/importer/types'
import { applyServiceWorkerUpdate, registerServiceWorker } from './lib/registerSW'
import { clearLocalStudents, loadLocalStudents, saveLocalStudents } from './lib/studentStore'
import type { DatabaseMode, ImportedRow, Student, ValidationResult, ValidationStatus } from './types'
import './App.css'

const DEFAULT_STUDENTS = studentsData.students as Student[]
const ISSUE_REVIEW_STORAGE_PREFIX = 'smes-issue-review'
const ACCEPTED_FORMATS = '.xlsx,.xls,.csv,.pdf,.doc,.docx'

type IssueSortMode = 'class' | 'source' | 'confidence' | 'row'
type IssueStatusFilter = 'all' | 'error' | 'warning'
type ConfidenceFilter = 'all' | 'low'
type ReviewFilter = 'all' | 'pending' | 'checked' | 'fixed' | 'skipped'
type ReviewStatus = Exclude<ReviewFilter, 'all'>
type CloudAccess = 'checking' | 'signed-out' | 'ready' | 'unavailable'

// 只描述登入狀態的訊息，帳號改變後就不再適用
const ACCOUNT_MESSAGES = {
  signInFailed: 'Firebase 登入失敗，請確認 Firebase Auth 設定與授權網域。',
  signedOut: '已登出，正式學生資料與校對結果已從這個頁面移除。',
  databaseMissing: '已登入 Firebase，但雲端學生資料庫尚未建立，可先上傳學務系統匯出檔。',
  readFailed: '無法讀取正式學生資料，請確認使用學校 Google 帳號登入，或稍後再試。',
}

function App() {
  const firebaseReady = isFirebaseEnabled()
  const [students, setStudents] = useState<Student[]>(() => loadLocalStudents() ?? DEFAULT_STUDENTS)
  const [databaseMode, setDatabaseMode] = useState<DatabaseMode>(() => (loadLocalStudents() ? 'local' : 'demo'))
  const [cloudAccess, setCloudAccess] = useState<CloudAccess>('checking')
  const [userEmail, setUserEmail] = useState('')
  const [isAdmin, setIsAdmin] = useState(false)
  const [fileName, setFileName] = useState('')
  const [rows, setRows] = useState<ImportedRow[]>([])

  const [backendReport, setBackendReport] = useState<BackendValidationReport | null>(null)
  const [backendStatus, setBackendStatus] = useState<'local' | 'checking' | 'ready' | 'fallback'>('local')
  const [activeOcrJob, setActiveOcrJob] = useState<BackendOcrJobStatus | null>(null)
  const [message, setMessage] = useState('')
  const [updateReady, setUpdateReady] = useState(false)
  const [ocrElapsedSeconds, setOcrElapsedSeconds] = useState(0)
  const [showAdminPanel, setShowAdminPanel] = useState(false)
  const [issueSortMode, setIssueSortMode] = useState<IssueSortMode>('class')
  const [issueStatusFilter, setIssueStatusFilter] = useState<IssueStatusFilter>('all')
  const [issueClassFilter, setIssueClassFilter] = useState('all')
  const [issueSourceFilter, setIssueSourceFilter] = useState('all')
  const [confidenceFilter, setConfidenceFilter] = useState<ConfidenceFilter>('all')
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>('all')
  const [groupByClass, setGroupByClass] = useState(true)
  const [issueReview, setIssueReview] = useState<Record<string, ReviewStatus>>({})
  const adminPanelRef = useRef<HTMLDivElement>(null)
  // 檔案上傳時後端已校對並留下紀錄的名單，用來略過緊接著的那一次自動校對
  const fileValidatedRef = useRef<{ rows: ImportedRow[]; email: string } | null>(null)

  const hasData = rows.length > 0 || backendReport !== null || activeOcrJob !== null

  useEffect(() => {
    registerServiceWorker(() => setUpdateReady(true))
  }, [])

  useEffect(() => {
    if (!activeOcrJob?.jobId || activeOcrJob.status === 'completed' || activeOcrJob.status === 'failed') {
      return undefined
    }

    return subscribeOcrJobStatus(activeOcrJob.jobId, (job) => {
      if (!job) {
        setActiveOcrJob((current) =>
          current?.jobId === activeOcrJob.jobId
            ? { ...current, status: 'failed', progress: 100, errorMessage: '找不到 OCR 工作紀錄。' }
            : current,
        )
        setBackendStatus('fallback')
        return
      }

      setActiveOcrJob(job)
      if (job.status === 'completed') {
        if (job.resultSummary) {
          setBackendReport({
            validationId: job.resultValidationId,
            summary: job.resultSummary,
            issues: job.resultIssues ?? [],
          })
        }
        setBackendStatus('ready')
        setMessage(`掃描 PDF 背景辨識已完成；校對紀錄編號：${job.resultValidationId ?? job.jobId}。`)
        return
      }

      if (job.status === 'failed') {
        setBackendStatus('fallback')
        setMessage(job.errorMessage ? `OCR 背景辨識失敗：${job.errorMessage}` : 'OCR 背景辨識失敗。')
        return
      }

      setBackendStatus('checking')
      if (job.message) setMessage(job.message)
    })
  }, [activeOcrJob?.jobId, activeOcrJob?.status])

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (adminPanelRef.current && !adminPanelRef.current.contains(event.target as Node)) {
        setShowAdminPanel(false)
      }
    }
    if (showAdminPanel) {
      document.addEventListener('mousedown', handleClickOutside)
    }
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [showAdminPanel])

  const results = useMemo(() => rows.map((row) => validateRow(row, students)), [rows, students])
  const issueResults = useMemo(() => results.filter((result) => result.status !== 'pass'), [results])
  const localStats = useMemo(() => summarize(results), [results])
  const isOcrJobPending = activeOcrJob?.status === 'queued' || activeOcrJob?.status === 'processing'
  const isOcrJobIncomplete = isOcrJobPending || activeOcrJob?.status === 'failed'
  const pendingOcrStats = { total: 0, pass: 0, warning: 0, error: 0, usable: false }
  const stats = activeOcrJob?.resultSummary ?? (isOcrJobIncomplete ? pendingOcrStats : backendReport?.summary ?? localStats)
  const totalCount = backendReport?.summary.total ?? results.length
  const displayTotalCount = activeOcrJob?.resultSummary?.total ?? (isOcrJobIncomplete ? 0 : totalCount)
  const validationId = backendReport?.validationId ?? activeOcrJob?.resultValidationId
  const reviewStorageKey = useMemo(
    () => `${ISSUE_REVIEW_STORAGE_PREFIX}:${validationId || fileName || 'current'}:${displayTotalCount}`,
    [displayTotalCount, fileName, validationId],
  )
  const rawDisplayIssues = useMemo(
    () =>
      sortValidationIssues(
        isOcrJobIncomplete ? [] : backendReport ? backendReport.issues.map(backendIssueToDisplayIssue) : issueResults,
        issueSortMode,
      ),
    [backendReport, isOcrJobIncomplete, issueResults, issueSortMode],
  )
  const issueClasses = useMemo(() => uniqueSorted(rawDisplayIssues.map((issue) => issue.classValue).filter(Boolean)), [rawDisplayIssues])
  const issueSources = useMemo(
    () => uniqueSorted(rawDisplayIssues.map((issue) => issue.sourceLabel || '').filter(Boolean)),
    [rawDisplayIssues],
  )
  const displayIssues = useMemo(
    () => filterIssues(rawDisplayIssues, {
      status: issueStatusFilter,
      classValue: issueClassFilter,
      source: issueSourceFilter,
      confidence: confidenceFilter,
      review: reviewFilter,
      reviewMap: issueReview,
    }),
    [confidenceFilter, issueClassFilter, issueReview, issueSourceFilter, issueStatusFilter, rawDisplayIssues, reviewFilter],
  )
  const groupedIssues = useMemo(() => groupIssuesByClass(displayIssues, groupByClass), [displayIssues, groupByClass])
  const reportTone = activeOcrJob?.status === 'failed'
    ? 'danger'
    : isOcrJobPending
      ? 'warning'
      : stats.error > 0
        ? 'danger'
        : stats.warning > 0
          ? 'warning'
          : 'success'
  const canUpdateDatabase = isAdmin

  useEffect(() => {
    setIssueReview(loadIssueReview(reviewStorageKey))
  }, [reviewStorageKey])

  useEffect(() => {
    saveIssueReview(reviewStorageKey, issueReview)
  }, [issueReview, reviewStorageKey])

  useEffect(() => {
    if (!isOcrJobPending) {
      setOcrElapsedSeconds(0)
      return undefined
    }
    setOcrElapsedSeconds(0)
    const interval = setInterval(() => setOcrElapsedSeconds((prev) => prev + 1), 1000)
    return () => clearInterval(interval)
  }, [isOcrJobPending])

  useEffect(() => {
    if (!firebaseReady) return
    const params = new URLSearchParams(window.location.search)
    if (params.get('login') === '1') {
      history.replaceState(null, '', window.location.pathname)
      signInWithGoogle().catch((err: unknown) => {
        const msg = (err as { message?: string }).message ?? String(err)
        setMessage(`Google 登入失敗：${msg}`)
      })
    }
  }, [firebaseReady])

  useEffect(() => {
    if (!firebaseReady) return undefined

    // 正式學生資料只在登入期間放在記憶體，不存進瀏覽器；登出後改回本機或示範資料
    let activeUid: string | null = null
    const unsubscribe = subscribeCurrentUser(async (user) => {
      // 登出或換帳號時先移除前一個帳號的雲端資料
      const localStudents = loadLocalStudents()
      activeUid = user?.uid ?? null
      setUserEmail(user?.email ?? '')
      setIsAdmin(false)
      setStudents(localStudents ?? DEFAULT_STUDENTS)
      setDatabaseMode(localStudents ? 'local' : 'demo')
      setCloudAccess(user ? 'checking' : 'signed-out')
      if (!user) return
      setMessage((current) => (Object.values(ACCOUNT_MESSAGES).includes(current) ? '' : current))

      try {
        const admin = await checkIsAdmin()
        if (activeUid !== user.uid) return
        setIsAdmin(admin)
        const firebaseStudents = await loadFirebaseStudents()
        if (activeUid !== user.uid) return
        if (firebaseStudents.length > 0) {
          setStudents(firebaseStudents)
          setDatabaseMode('firebase')
          setCloudAccess('ready')
        } else {
          setCloudAccess('unavailable')
          setMessage(ACCOUNT_MESSAGES.databaseMissing)
        }
      } catch {
        if (activeUid !== user.uid) return
        setCloudAccess('unavailable')
        setMessage(ACCOUNT_MESSAGES.readFailed)
      }
    })
    return () => {
      activeUid = null
      unsubscribe()
    }
  }, [firebaseReady])

  useEffect(() => {
    // 只用一次就清掉：之後換帳號或重新登入仍要重新校對
    const fileValidated = fileValidatedRef.current
    fileValidatedRef.current = null

    if (!firebaseReady || !userEmail || rows.length === 0) {
      setBackendReport(null)
      setBackendStatus('local')
      return undefined
    }

    if (fileValidated?.rows === rows && fileValidated.email === userEmail) return undefined

    let ignore = false
    setBackendStatus('checking')
    validateRosterRowsOnBackend(
      rows.map((row) => ({
        id: row.id,
        rowNo: row.rowNo,
        sourceLabel: row.sourceLabel,
        classValue: row.classValue,
        seatNo: row.seatNo,
        name: row.name,
      })),
    )
      .then((report) => {
        if (ignore) return
        setBackendReport(report)
        setBackendStatus(report ? 'ready' : 'local')
      })
      .catch(() => {
        if (ignore) return
        setBackendReport(null)
        setBackendStatus('fallback')
      })

    return () => {
      ignore = true
    }
  }, [firebaseReady, rows, userEmail])

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return

    try {
      setActiveOcrJob(null)
      if (firebaseReady && userEmail && canBackendValidateFile(file)) {
        try {
          setMessage(`正在交由後端辨識與校對 ${file.name}…`)
          const backend = await validateRosterFileOnBackend(file)
          if (backend) {
            const validatedRows = backend.rows.map(backendRowToImportedRow)
            fileValidatedRef.current = { rows: validatedRows, email: userEmail }
            setRows(validatedRows)
            setBackendReport(backend)
            setBackendStatus('ready')
            setFileName(file.name)
            setMessage(
              `後端已完成辨識與校對，共 ${backend.summary.total} 筆；下方只列出需要確認的項目。`,
            )
            return
          }
        } catch {
          if (/\.pdf$/i.test(file.name)) {
            const job = await createOcrJobOnBackend(file)
            if (job) {
              setBackendReport(null)
              setBackendStatus('checking')
              setFileName(file.name)
              setActiveOcrJob({
                jobId: job.jobId,
                fileName: file.name,
                status: job.status,
                progress: 0,
                message: job.message,
              })
              setMessage(`掃描型 PDF 已建立背景辨識工作：${job.jobId}。${job.message}`)
              return
            }
          }
          setBackendReport(null)
          setBackendStatus('fallback')
          setMessage('後端檔案校對暫不可用，已改用本機辨識流程。')
        }
      }

      setMessage(`正在讀取與辨識 ${file.name}…`)
      const imported = await importRosterFile(file, {
        onOcrProgress: ({ page, total }) =>
          setMessage(`掃描型 PDF，正在以文字辨識（OCR）讀取第 ${page} / ${total} 頁…`),
      })
      const warningMessage = imported.fieldDetection.warnings.join('；')

      if (!imported.selectedTable || imported.importedRows.length === 0) {
        setMessage(warningMessage || '找不到可辨識的名單資料，請確認檔案內含班級、座號與姓名。')
        return
      }

      if (imported.isOfficialStudentSource) {
        setStudents(imported.sourceStudents)
        saveLocalStudents(imported.sourceStudents)
        setDatabaseMode('local')
      }

      const savedMap = recallColumnMap(imported.selectedTable.headers)
      const effectiveMap = savedMap ?? imported.fieldDetection.columnMap
      setRows(
        savedMap
          ? imported.importedRows.map((row) => hydrateRow(row.raw, row.rowNo, effectiveMap))
          : imported.importedRows,
      )
      setFileName(file.name)
      setMessage(
        imported.isOfficialStudentSource
          ? `已偵測 ${file.name} 為學生資料原始檔，共 ${imported.sourceStudents.length} 位學生，已先載入為本機校對基準。`
          : `已讀取 ${file.name}，共 ${imported.importedRows.length} 筆資料，自動完成欄位辨識（信心 ${imported.fieldDetection.confidence}%）。${warningMessage ? ` ${warningMessage}` : ''}`,
      )
    } catch {
      setMessage('檔案讀取失敗，請確認格式為 .xlsx、.xls、.csv、.pdf 或 .docx。')
    } finally {
      event.target.value = ''
    }
  }

  async function handleDatabaseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return

    try {
      const buffer = await file.arrayBuffer()
      const nextStudents = await parseStudentDatabase(buffer)
      setStudents(nextStudents)
      if (firebaseReady && userEmail) {
        await saveFirebaseStudents(nextStudents, file.name)
        clearLocalStudents()
        setDatabaseMode('firebase')
        setCloudAccess('ready')
        setMessage(`已更新 Firebase 學生資料庫：${file.name}，共 ${nextStudents.length} 位學生。`)
      } else {
        saveLocalStudents(nextStudents)
        setDatabaseMode('local')
        setMessage(`已更新本機學生資料庫：${file.name}，共 ${nextStudents.length} 位學生。`)
      }
    } catch {
      setMessage('學生資料庫更新失敗，請確認是學務系統匯出的學生資料概況 .xls。')
    } finally {
      event.target.value = ''
    }
  }

  const isInIframe = window !== window.top

  async function handleSignIn() {
    if (isInIframe) {
      window.open(window.location.href + '?login=1', '_blank', 'noopener')
      return
    }
    try {
      await signInWithGoogle()
    } catch {
      setMessage(ACCOUNT_MESSAGES.signInFailed)
    }
  }

  async function handleSignOut() {
    await signOutFirebase()
    setUserEmail('')
    handleReset()
    setMessage(ACCOUNT_MESSAGES.signedOut)
  }

  function updateIssueReview(issueId: string, status: ReviewStatus) {
    setIssueReview((current) => ({ ...current, [issueId]: status }))
  }

  function resetIssueFilters() {
    setIssueStatusFilter('all')
    setIssueClassFilter('all')
    setIssueSourceFilter('all')
    setConfidenceFilter('all')
    setReviewFilter('all')
    setIssueSortMode('class')
  }

  async function copyCurrentIssues() {
    const text = buildIssueTextReport(displayIssues, fileName)
    try {
      await navigator.clipboard.writeText(text)
      setMessage(`已複製目前畫面中的 ${displayIssues.length} 筆問題清單。`)
    } catch {
      setMessage('瀏覽器無法直接複製，請改用匯出 CSV。')
    }
  }

  function exportCurrentIssues() {
    const csv = buildIssueCsv(displayIssues, issueReview)
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${fileName || '名單校對'}-問題清單.csv`
    link.click()
    URL.revokeObjectURL(url)
    setMessage(`已匯出目前排序與篩選後的 ${displayIssues.length} 筆問題清單。`)
  }

  function handleReset() {
    setRows([])
    setFileName('')
    setBackendReport(null)
    setBackendStatus('local')
    setActiveOcrJob(null)
    setIssueReview({})
    setMessage('')
  }

  const demoNotice = firebaseReady && databaseMode === 'demo' && (cloudAccess === 'signed-out' || cloudAccess === 'unavailable') ? (
    <div className="demo-notice" role="alert">
      <p>
        <strong>目前比對的是匿名示範資料，結果不能用來判斷真實學生。</strong>
        石門國小老師請先用學校 Google 帳號登入。
      </p>
      <button type="button" className="admin-panel__btn admin-panel__btn--primary" onClick={() => { void handleSignIn() }}>
        <LogIn size={15} />
        {isInIframe ? '開啟新分頁登入' : userEmail ? '改用其他帳號登入' : '學校帳號登入'}
      </button>
    </div>
  ) : null

  return (
    <main className="app-shell">
      {updateReady ? (
        <div className="update-banner" role="status">
          <span>
            <RefreshCw size={16} />
            平台已更新新版本
          </span>
          <button type="button" onClick={applyServiceWorkerUpdate}>
            立刻更新
          </button>
        </div>
      ) : null}

      <header className="topbar">
        <div className="topbar-brand">
          <p className="eyebrow">桃園市龍潭區石門國民小學</p>
          <h1>學生名單校對平台</h1>
          <p className={`database-chip database-${databaseMode}`}>
            {databaseModeLabel(databaseMode)}
            {userEmail ? `：${userEmail}` : ''}
          </p>
        </div>
        <div className="topbar-actions">
          {canUpdateDatabase ? (
            <label className="ghost-button">
              <Upload size={16} />
              更新學生資料庫
              <input type="file" accept=".xls,.xlsx" onChange={handleDatabaseFile} />
            </label>
          ) : null}
        </div>
      </header>

      {demoNotice}

      {hasData ? (
        <>
          <section className="summary-band">
            <div className="summary-copy">
              {fileName ? <span className="file-pill">{fileName}</span> : null}
              <h2>名單校對結果</h2>
              {message ? <p>{message}</p> : null}
              <p className="source-note">
                資料庫：{databaseModeLabel(databaseMode)}，共 {students.length} 位學生　校對模式：{backendModeLabel(backendStatus)}
                {validationId ? `　紀錄編號：${validationId}` : ''}
              </p>
              {activeOcrJob ? (
                <OcrJobProgress
                  job={activeOcrJob}
                  elapsedSeconds={ocrElapsedSeconds}
                  onReupload={() => {
                    setActiveOcrJob(null)
                    setBackendReport(null)
                    setBackendStatus('local')
                    setFileName('')
                    setRows([])
                  }}
                />
              ) : null}
              <div className="summary-actions">
                <label className="primary-button">
                  <Upload size={16} />
                  比對下一份名單
                  <input type="file" accept={ACCEPTED_FORMATS} onChange={handleFile} />
                </label>
                <button type="button" className="ghost-button" onClick={handleReset}>
                  清除結果
                </button>
              </div>
            </div>
            <div className="metric-grid" aria-label="校對統計">
              <Metric label="通過" value={stats.pass} tone="success" />
              <Metric label="待確認" value={stats.warning} tone="warning" />
              <Metric label="錯誤" value={stats.error} tone="danger" />
              <Metric label="總筆數" value={displayTotalCount} tone="neutral" />
            </div>
          </section>

          <section className="workspace">
            <section className="table-panel">
              <div className={`report-card report-${reportTone}`} role="status">
                <div className="report-icon">
                  {reportTone === 'success' ? <CheckCircle2 size={28} /> : <AlertTriangle size={28} />}
                </div>
                <div>
                  <h2>{activeOcrJob ? ocrReportTitle(activeOcrJob) : reportTitle(stats)}</h2>
                  <p>{activeOcrJob ? ocrReportDescription(activeOcrJob) : reportDescription(stats, displayIssues.length)}</p>
                </div>
              </div>

              <div className="table-toolbar">
                <div>
                  <h2>需要老師確認的項目</h2>
                  <p>
                    目前顯示 {displayIssues.length} / {rawDisplayIssues.length} 筆；可依班級、來源與處理狀態快速定位。
                  </p>
                </div>
                <div className="issue-actions">
                  <button type="button" className="ghost-button" onClick={() => { void copyCurrentIssues() }} disabled={displayIssues.length === 0}>
                    <ClipboardList size={15} />
                    複製清單
                  </button>
                  <button type="button" className="ghost-button" onClick={exportCurrentIssues} disabled={displayIssues.length === 0}>
                    <Download size={15} />
                    匯出 CSV
                  </button>
                </div>
              </div>

              {rawDisplayIssues.length > 0 ? (
                <div className="issue-controls" aria-label="問題清單篩選與排序">
                  <label>
                    排序
                    <select value={issueSortMode} onChange={(event) => setIssueSortMode(event.target.value as IssueSortMode)}>
                      <option value="class">班級順序</option>
                      <option value="source">來源順序</option>
                      <option value="confidence">信心高低</option>
                      <option value="row">原始列號</option>
                    </select>
                  </label>
                  <label>
                    狀態
                    <select value={issueStatusFilter} onChange={(event) => setIssueStatusFilter(event.target.value as IssueStatusFilter)}>
                      <option value="all">全部</option>
                      <option value="error">錯誤</option>
                      <option value="warning">待確認</option>
                    </select>
                  </label>
                  <label>
                    班級
                    <select value={issueClassFilter} onChange={(event) => setIssueClassFilter(event.target.value)}>
                      <option value="all">全部班級</option>
                      {issueClasses.map((classValue) => (
                        <option key={classValue} value={classValue}>{classValue}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    來源
                    <select value={issueSourceFilter} onChange={(event) => setIssueSourceFilter(event.target.value)}>
                      <option value="all">全部來源</option>
                      {issueSources.map((source) => (
                        <option key={source} value={source}>{source}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    信心
                    <select value={confidenceFilter} onChange={(event) => setConfidenceFilter(event.target.value as ConfidenceFilter)}>
                      <option value="all">全部</option>
                      <option value="low">低於 80%</option>
                    </select>
                  </label>
                  <label>
                    處理
                    <select value={reviewFilter} onChange={(event) => setReviewFilter(event.target.value as ReviewFilter)}>
                      <option value="all">全部</option>
                      <option value="pending">未處理</option>
                      <option value="checked">已確認</option>
                      <option value="fixed">已修正</option>
                      <option value="skipped">略過</option>
                    </select>
                  </label>
                  <label className="toggle-control">
                    <input type="checkbox" checked={groupByClass} onChange={(event) => setGroupByClass(event.target.checked)} />
                    依班級分組
                  </label>
                  <button type="button" className="ghost-button compact-button" onClick={resetIssueFilters}>
                    重設
                  </button>
                </div>
              ) : null}

              {displayIssues.length === 0 ? (
                <div className="empty-report">
                  {activeOcrJob?.status === 'processing' || activeOcrJob?.status === 'queued' ? (
                    <>
                      <RefreshCw size={42} />
                      <strong>正在背景辨識掃描 PDF</strong>
                      <span>完成後會更新校對摘要；老師可以先停留在這個畫面等待進度條跑完。</span>
                    </>
                  ) : activeOcrJob?.status === 'failed' ? (
                    <>
                      <AlertTriangle size={42} />
                      <strong>掃描 PDF 尚未完成校對</strong>
                      <span>{activeOcrJob.errorMessage ?? '背景辨識失敗，請改用較清晰的 PDF，或先轉成 Excel / CSV 再上傳。'}</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 size={42} />
                      <strong>目前沒有發現姓名或班級座號問題</strong>
                      <span>這份名單共 {displayTotalCount} 筆，系統比對結果皆為通過。</span>
                    </>
                  )}
                </div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>狀態</th>
                        <th>處理</th>
                        <th>列號</th>
                        <th>來源</th>
                        <th>原始班級</th>
                        <th>原始座號</th>
                        <th>原始姓名</th>
                        <th>提示</th>
                        <th>系統比對到的資料</th>
                        <th>信心</th>
                      </tr>
                    </thead>
                    <tbody>
                      {groupedIssues.map((group) => (
                        <Fragment key={group.key}>
                          {groupByClass ? (
                            <tr className="group-row">
                              <td colSpan={10}>
                                <strong>{group.label}</strong>
                                <span>{group.issues.length} 筆</span>
                              </td>
                            </tr>
                          ) : null}
                          {group.issues.map((result) => (
                            <tr key={result.id} className={`row-${result.status} review-${issueReview[result.id] ?? 'pending'}`}>
                              <td data-label="狀態">
                                <StatusBadge status={result.status} />
                              </td>
                              <td data-label="處理">
                                <select
                                  className="review-select"
                                  value={issueReview[result.id] ?? 'pending'}
                                  onChange={(event) => updateIssueReview(result.id, event.target.value as ReviewStatus)}
                                >
                                  <option value="pending">未處理</option>
                                  <option value="checked">已確認</option>
                                  <option value="fixed">已修正</option>
                                  <option value="skipped">略過</option>
                                </select>
                              </td>
                              <td data-label="列號">{result.rowNo}</td>
                              <td data-label="來源">{result.sourceLabel || '—'}</td>
                              <td data-label="班級">{result.classValue || '未填'}</td>
                              <td data-label="座號">{result.seatNo || '未填'}</td>
                              <td data-label="姓名">{result.name || '未填'}</td>
                              <td data-label="提示">{result.issue}</td>
                              <td data-label="比對結果">
                                {result.suggestion ? (
                                  <span className="suggestion">
                                    {result.suggestion.className} {result.suggestion.seatNo}號{' '}
                                    {result.suggestion.name}
                                  </span>
                                ) : (
                                  <span className="muted">無</span>
                                )}
                              </td>
                              <td data-label="信心">{result.confidence}%</td>
                            </tr>
                          ))}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </section>
        </>
      ) : (
        <section className="upload-prompt">
          <div className="upload-prompt__card">
            <FileSpreadsheet size={56} className="upload-prompt__icon" />
            <h2>請上傳老師的名單檔案</h2>
            <p>系統會自動辨識內容，與學生資料庫比對班級、座號、姓名，找出可能 KEY 錯的資料。</p>
            <div className="upload-prompt__formats">
              <span>支援格式</span>
              <code>.xlsx</code><code>.xls</code><code>.csv</code>
              <code>.pdf</code><code>.docx</code><code>.doc</code>
            </div>
            {message ? <p className="upload-prompt__message">{message}</p> : null}
            <label className="primary-button upload-prompt__btn">
              <Upload size={20} />
              選擇檔案上傳
              <input type="file" accept={ACCEPTED_FORMATS} onChange={handleFile} />
            </label>
          </div>
        </section>
      )}

      <footer className="site-credit">
        Made with <span aria-label="愛心" className="site-credit__heart">♥</span> by{' '}
        <a
          href="https://cagoooo.github.io/Akai/"
          target="_blank"
          rel="noopener noreferrer"
          className="site-credit__author"
        >
          阿凱老師
        </a>
      </footer>

      <div className="admin-entry" ref={adminPanelRef}>
        {showAdminPanel && (
          <div className="admin-panel" role="dialog" aria-label="登入">
            {!firebaseReady ? (
              <p className="admin-panel__note">Firebase 尚未設定，請先完成 Firebase 環境設定。</p>
            ) : userEmail ? (
              <>
                <p className="admin-panel__account">
                  {isAdmin ? '👑 管理員' : '教師'}<br />
                  <span>{userEmail}</span>
                </p>
                <button type="button" className="admin-panel__btn" onClick={() => { void handleSignOut(); setShowAdminPanel(false) }}>
                  <LogOut size={15} />
                  登出
                </button>
              </>
            ) : (
              <>
                <p className="admin-panel__note">
                  {isInIframe
                    ? '請在獨立視窗登入（點下方按鈕會開啟新分頁）。'
                    : '以學校 Google 帳號登入後，即可比對正式學生資料；管理員另可更新資料庫。'}
                </p>
                <button type="button" className="admin-panel__btn admin-panel__btn--primary" onClick={() => { void handleSignIn(); setShowAdminPanel(false) }}>
                  <LogIn size={15} />
                  {isInIframe ? '開啟新分頁登入' : 'Google 登入'}
                </button>
              </>
            )}
          </div>
        )}
        <button
          type="button"
          className={`admin-trigger${userEmail ? ' admin-trigger--active' : ''}`}
          onClick={() => setShowAdminPanel((prev) => !prev)}
          aria-label="登入入口"
          title={userEmail ? `已登入：${userEmail}` : '登入'}
        >
          <Lock size={14} />
        </button>
      </div>
    </main>
  )
}

function Metric({
  label,
  value,
  tone,
}: {
  label: string
  value: number
  tone: 'success' | 'warning' | 'danger' | 'neutral'
}) {
  return (
    <div className={`metric metric-${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

function OcrJobProgress({
  job,
  elapsedSeconds,
  onReupload,
}: {
  job: BackendOcrJobStatus
  elapsedSeconds: number
  onReupload: () => void
}) {
  const tone = job.status === 'failed' ? 'danger' : job.status === 'completed' ? 'success' : 'active'
  const progress = job.status === 'queued' ? Math.max(job.progress, 4) : job.progress
  const isPending = job.status === 'queued' || job.status === 'processing'
  const isLongWait = isPending && elapsedSeconds >= 180
  return (
    <div className={`ocr-progress ocr-progress-${tone}`} role="status">
      <div className="ocr-progress__header">
        <span>{ocrStatusLabel(job.status)}{isPending && elapsedSeconds > 0 ? `（已等待 ${elapsedSeconds} 秒）` : ''}</span>
        <strong>{job.status === 'failed' ? '未完成' : `${progress}%`}</strong>
      </div>
      <div
        className="ocr-progress__bar"
        role="progressbar"
        aria-label="OCR 背景辨識進度"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={job.status === 'failed' ? 100 : progress}
      >
        <span style={{ width: `${job.status === 'failed' ? 100 : progress}%` }} />
      </div>
      <div className="ocr-progress__meta">
        <span>工作編號：{job.jobId}</span>
        {job.resultValidationId ? <span>校對紀錄：{job.resultValidationId}</span> : null}
      </div>
      <p>{job.errorMessage ?? job.message}</p>
      {isLongWait ? (
        <p className="ocr-progress__timeout-hint">
          背景辨識時間較長，掃描 PDF 頁數多或解析度高時正常。可繼續等待，或改用 Excel / CSV 重新上傳。
        </p>
      ) : null}
      {(job.status === 'failed' || isLongWait) ? (
        <button type="button" className="ghost-button ocr-progress__reupload" onClick={onReupload}>
          <Upload size={16} />
          重新上傳其他檔案
        </button>
      ) : null}
    </div>
  )
}

function StatusBadge({ status }: { status: ValidationStatus }) {
  const icon =
    status === 'pass' ? (
      <CheckCircle2 size={16} />
    ) : status === 'warning' ? (
      <AlertTriangle size={16} />
    ) : (
      <XCircle size={16} />
    )

  return (
    <span className={`status-badge status-${status}`}>
      {icon}
      {statusLabel(status)}
    </span>
  )
}

async function parseStudentDatabase(buffer: ArrayBuffer): Promise<Student[]> {
  const table = await parsePrimaryExcelTable(buffer, 'student-database.xlsx')
  if (!table) throw new Error('No students parsed')

  const students = parseStudentsFromTable(table, detectColumns(table.headers))
  if (students.length === 0) {
    throw new Error('No students parsed')
  }

  return students
}

async function parsePrimaryExcelTable(buffer: ArrayBuffer, sourceName: string): Promise<CandidateTable | null> {
  const tables = await parseExcelTables(buffer, sourceName)
  return tables.sort((a, b) => b.rowCount - a.rowCount)[0] ?? null
}

export function validateRow(row: ImportedRow, students: Student[]): ValidationResult {
  if (!row.name) {
    return {
      ...row,
      status: 'error',
      issue: '缺少姓名，無法比對。',
      confidence: 0,
    }
  }

  const normalizedRowName = normalizeName(row.name)
  const classCode = row.classValue ? normalizeClass(row.classValue) : ''
  const hasClass = !!classCode && classCode !== '未填'
  const hasSeat = !!row.seatNo && row.seatNo !== '未填'

  // 先在資料庫中尋找姓名完全相同的學生
  const nameMatches = students.filter(
    (student) => normalizeName(student.name) === normalizedRowName,
  )

  if (nameMatches.length > 0) {
    // 先看是否有連班級、座號也完全吻合的
    const exact = nameMatches.find(
      (student) =>
        (!hasClass || normalizeClass(student.className) === classCode) &&
        (!hasSeat || student.seatNo === row.seatNo),
    )

    if (exact) {
      const classMatches = !hasClass || normalizeClass(exact.className) === classCode
      const seatMatches = !hasSeat || exact.seatNo === row.seatNo
      const allProvided = hasClass && hasSeat && classMatches && seatMatches

      return {
        ...row,
        status: 'pass',
        issue: allProvided ? '資料完全符合。' : '姓名符合。已自動對應班級座號。',
        suggestion: exact,
        confidence: allProvided ? 100 : 95,
      }
    }

    // 若姓名完全吻合但班級座號不符，挑選最可能的學生
    let bestStudent = nameMatches[0]
    if (nameMatches.length > 1) {
      const classMatch = nameMatches.find(
        (student) => normalizeClass(student.className) === classCode,
      )
      if (classMatch) {
        bestStudent = classMatch
      }
    }

    return {
      ...row,
      status: 'pass',
      issue: `姓名符合。班級/座號未填或不符已忽略（系統資料：${bestStudent.className} ${bestStudent.seatNo}號）。`,
      suggestion: bestStudent,
      confidence: 90,
    }
  }

  // 姓名未完全吻合時，仍以姓名近似度為主；座號可能只是表格序號，避免導向錯誤學生。
  const classStudents = hasClass ? students.filter((student) => normalizeClass(student.className) === classCode) : []
  const fuzzy = findBestNameMatch(row.name, classStudents.length > 0 ? classStudents : students)

  if (fuzzy && fuzzy.level !== 'low') {
    return {
      ...row,
      status: 'warning',
      issue: `找不到完全相符姓名，疑似為「${fuzzy.student.name}」（${nameMatchLabel(fuzzy.level)}：${fuzzy.reasons.join('、') || '姓名近似'}；座號僅作輔助，未作為主要判斷）。`,
      suggestion: fuzzy.student,
      confidence: fuzzy.confidence,
    }
  }

  return {
    ...row,
    status: 'error',
    issue: '查無符合姓名，請確認姓名；座號可能只是排序編號，未作為主要判斷。',
    confidence: 0,
  }
}

function summarize(results: ValidationResult[]) {
  return results.reduce(
    (sum, result) => {
      sum[result.status] += 1
      return sum
    },
    { pass: 0, warning: 0, error: 0 },
  )
}

const ISSUE_STATUS_ORDER: Record<ValidationStatus, number> = {
  error: 0,
  warning: 1,
  pass: 2,
}

const SOURCE_ORDER: Record<string, number> = {
  初階: 0,
  中階: 1,
  高階: 2,
}

const zhCollator = new Intl.Collator('zh-Hant-TW', { numeric: true, sensitivity: 'base' })

export function sortValidationIssues<T extends Pick<ValidationResult, 'status' | 'rowNo' | 'sourceLabel' | 'classValue' | 'name' | 'confidence'>>(
  issues: T[],
  mode: IssueSortMode = 'class',
): T[] {
  return issues.slice().sort((left, right) => {
    const statusDiff = ISSUE_STATUS_ORDER[left.status] - ISSUE_STATUS_ORDER[right.status]
    if (statusDiff !== 0) return statusDiff

    if (mode === 'confidence') {
      const confidenceDiff = left.confidence - right.confidence
      if (confidenceDiff !== 0) return confidenceDiff
    }

    if (mode === 'row') {
      const rowDiff = left.rowNo - right.rowNo
      if (rowDiff !== 0) return rowDiff
    }

    if (mode === 'source') {
      const sourceDiff = sourceRank(left.sourceLabel) - sourceRank(right.sourceLabel)
      if (sourceDiff !== 0) return sourceDiff
    }

    const classDiff = classSortKey(left.classValue) - classSortKey(right.classValue)
    if (classDiff !== 0) return classDiff

    const sourceDiff = sourceRank(left.sourceLabel) - sourceRank(right.sourceLabel)
    if (sourceDiff !== 0) return sourceDiff

    const rowDiff = left.rowNo - right.rowNo
    if (rowDiff !== 0) return rowDiff

    const confidenceDiff = right.confidence - left.confidence
    if (confidenceDiff !== 0) return confidenceDiff

    return zhCollator.compare(left.name, right.name)
  })
}

function sourceRank(sourceLabel?: string) {
  const compact = (sourceLabel ?? '').replace(/\s/g, '')
  for (const [label, rank] of Object.entries(SOURCE_ORDER)) {
    if (compact.includes(label)) return rank
  }
  return 99
}

function classSortKey(classValue: string) {
  const classCode = normalizeClass(classValue)
  return /^\d{3}$/.test(classCode) ? Number(classCode) : 999
}

function uniqueSorted(values: string[]) {
  return [...new Set(values)].sort((left, right) => classSortKey(left) - classSortKey(right) || zhCollator.compare(left, right))
}

function filterIssues(
  issues: ValidationResult[],
  filters: {
    status: IssueStatusFilter
    classValue: string
    source: string
    confidence: ConfidenceFilter
    review: ReviewFilter
    reviewMap: Record<string, ReviewStatus>
  },
) {
  return issues.filter((issue) => {
    if (filters.status !== 'all' && issue.status !== filters.status) return false
    if (filters.classValue !== 'all' && issue.classValue !== filters.classValue) return false
    if (filters.source !== 'all' && (issue.sourceLabel || '') !== filters.source) return false
    if (filters.confidence === 'low' && issue.confidence >= 80) return false
    const review = filters.reviewMap[issue.id] ?? 'pending'
    if (filters.review !== 'all' && review !== filters.review) return false
    return true
  })
}

function groupIssuesByClass(issues: ValidationResult[], enabled: boolean) {
  if (!enabled) return [{ key: 'all', label: '全部問題', issues }]
  const groups = new Map<string, ValidationResult[]>()
  issues.forEach((issue) => {
    const label = issue.classValue || '未填班級'
    groups.set(label, [...(groups.get(label) ?? []), issue])
  })
  return [...groups.entries()]
    .map(([label, groupIssues]) => ({ key: label, label: `${label} 班`, issues: groupIssues }))
    .sort((left, right) => classSortKey(left.key) - classSortKey(right.key) || zhCollator.compare(left.label, right.label))
}

function loadIssueReview(key: string): Record<string, ReviewStatus> {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '{}')
    if (!parsed || typeof parsed !== 'object') return {}
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter((entry): entry is [string, ReviewStatus] =>
        ['pending', 'checked', 'fixed', 'skipped'].includes(String(entry[1])),
      ),
    )
  } catch {
    return {}
  }
}

function saveIssueReview(key: string, review: Record<string, ReviewStatus>) {
  try {
    localStorage.setItem(key, JSON.stringify(review))
  } catch {
    // localStorage 滿或被停用時，不影響校對主流程。
  }
}

function buildIssueTextReport(issues: ValidationResult[], fileName: string) {
  const lines = [
    `名單校對問題清單${fileName ? `：${fileName}` : ''}`,
    `共 ${issues.length} 筆`,
    '',
  ]
  issues.forEach((issue, index) => {
    const suggestion = issue.suggestion
      ? `${issue.suggestion.className} ${issue.suggestion.seatNo}號 ${issue.suggestion.name}`
      : '無'
    lines.push(
      `${index + 1}. 【${statusLabel(issue.status)}】${issue.classValue || '未填班級'} ${issue.seatNo || '未填座號'} ${issue.name || '未填姓名'}`,
      `   來源：${issue.sourceLabel || '—'}，列號：${issue.rowNo}，信心：${issue.confidence}%`,
      `   提示：${issue.issue}`,
      `   系統比對：${suggestion}`,
      '',
    )
  })
  return lines.join('\n')
}

function buildIssueCsv(issues: ValidationResult[], review: Record<string, ReviewStatus>) {
  const headers = ['排序', '狀態', '處理狀態', '列號', '來源', '原始班級', '原始座號', '原始姓名', '提示', '系統比對到的資料', '信心']
  const rows = issues.map((issue, index) => {
    const suggestion = issue.suggestion
      ? `${issue.suggestion.className} ${issue.suggestion.seatNo}號 ${issue.suggestion.name}`
      : ''
    return [
      String(index + 1),
      statusLabel(issue.status),
      reviewLabel(review[issue.id] ?? 'pending'),
      String(issue.rowNo),
      issue.sourceLabel || '',
      issue.classValue || '',
      issue.seatNo || '',
      issue.name || '',
      issue.issue,
      suggestion,
      `${issue.confidence}%`,
    ]
  })
  return '\uFEFF' + [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')
}

function csvCell(value: string) {
  return `"${value.replace(/"/g, '""')}"`
}

function reviewLabel(status: ReviewStatus) {
  return {
    pending: '未處理',
    checked: '已確認',
    fixed: '已修正',
    skipped: '略過',
  }[status]
}

function backendIssueToDisplayIssue(issue: BackendValidationIssue): ValidationResult {
  return {
    id: `backend-${issue.rowNo}-${issue.original.classValue}-${issue.original.seatNo}-${issue.original.name}`,
    rowNo: issue.rowNo,
    sourceLabel: issue.sourceLabel,
    raw: {},
    classValue: issue.original.classValue,
    seatNo: issue.original.seatNo,
    name: issue.original.name,
    status: issue.status,
    issue: issue.issue,
    suggestion: issue.suggestion
      ? {
          id: `${issue.suggestion.className}-${issue.suggestion.seatNo}-${issue.suggestion.name}`,
          grade: 0,
          className: issue.suggestion.className,
          classCode: normalizeClass(issue.suggestion.className),
          seatNo: issue.suggestion.seatNo,
          name: issue.suggestion.name,
        }
      : undefined,
    confidence: issue.confidence,
  }
}

function backendRowToImportedRow(row: BackendRosterRow, index: number): ImportedRow {
  const rowNo = Number(row.rowNo ?? index + 1)
  const raw = {
    班級: row.classValue ?? '',
    座號: row.seatNo ?? '',
    姓名: row.name ?? '',
  }
  return {
    id: row.id ?? `backend-row-${rowNo}`,
    rowNo,
    sourceLabel: row.sourceLabel,
    raw,
    classValue: row.classValue ?? '',
    seatNo: row.seatNo ?? '',
    name: row.name ?? '',
  }
}

function canBackendValidateFile(file: File) {
  return /\.(xlsx|csv|docx|pdf)$/i.test(file.name) && file.size <= 7 * 1024 * 1024
}

function reportTitle(stats: Record<ValidationStatus, number>) {
  if (stats.error > 0) return '這份名單有需要修正的資料'
  if (stats.warning > 0) return '這份名單有幾筆需要老師確認'
  return '這份名單目前全部比對正確'
}

function reportDescription(stats: Record<ValidationStatus, number>, issueCount: number) {
  if (stats.error > 0) {
    return `發現 ${stats.error} 筆錯誤、${stats.warning} 筆待確認。下方只列出 ${issueCount} 筆需要回原檔確認的項目。`
  }
  if (stats.warning > 0) {
    return `沒有明確錯誤，但有 ${stats.warning} 筆姓名或位置需要人工看一下。`
  }
  return `共 ${stats.pass} 筆資料通過比對，沒有發現姓名 KEY 錯或班級座號不符。`
}

function ocrStatusLabel(status: BackendOcrJobStatus['status']) {
  return {
    queued: '等待背景辨識',
    processing: '背景辨識中',
    completed: '辨識與校對完成',
    failed: '背景辨識失敗',
  }[status]
}

function ocrReportTitle(job: BackendOcrJobStatus) {
  if (job.status === 'completed') return '掃描 PDF 已完成後端校對'
  if (job.status === 'failed') return '掃描 PDF 尚未完成校對'
  return '掃描 PDF 正在背景辨識'
}

function ocrReportDescription(job: BackendOcrJobStatus) {
  if (job.status === 'completed') {
    const summary = job.resultSummary
    if (!summary) return `已完成背景辨識；校對紀錄編號：${job.resultValidationId ?? job.jobId}。`
    if (summary.error > 0) return `完成 ${summary.total} 筆校對，其中 ${summary.error} 筆錯誤、${summary.warning} 筆待確認。`
    if (summary.warning > 0) return `完成 ${summary.total} 筆校對，其中 ${summary.warning} 筆需要老師確認。`
    return `完成 ${summary.total} 筆校對，目前沒有發現姓名或班級座號問題。`
  }

  if (job.status === 'failed') {
    return job.errorMessage ?? '背景辨識未完成，請改用較清晰的 PDF，或先轉成 Excel / CSV 再上傳。'
  }

  return '系統正在背景處理，老師不用重新上傳；請等待進度條完成。'
}

function nameMatchLabel(level: 'high' | 'medium' | 'low') {
  return {
    high: '高信心建議',
    medium: '中信心待確認',
    low: '低信心人工確認',
  }[level]
}

function statusLabel(status: ValidationStatus) {
  return {
    pass: '通過',
    warning: '待確認',
    error: '錯誤',
  }[status]
}

function databaseModeLabel(mode: DatabaseMode) {
  return {
    demo: '公開匿名示範資料',
    local: '瀏覽器本機資料',
    firebase: 'Firebase 雲端資料庫',
  }[mode]
}

function backendModeLabel(mode: 'local' | 'checking' | 'ready' | 'fallback') {
  return {
    local: '本機即時檢查',
    checking: '後端校對中',
    ready: 'Firebase 後端校對',
    fallback: '後端暫不可用，已改用本機檢查',
  }[mode]
}

export default App
