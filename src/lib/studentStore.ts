import type { Student } from '../types'

export const STUDENT_STORAGE_KEY = 'smes-student-database'

type StudentStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

// 雲端下載的學生一定帶 updatedAt，老師自行上傳的檔案解析結果沒有這個欄位
function isCloudCopy(students: Student[]) {
  return students.some((student) => 'updatedAt' in student)
}

/**
 * 讀取老師在這台裝置自行上傳的學生資料。
 * 舊版會把雲端的正式名單存進瀏覽器，這裡讀到時會直接刪除，不再使用。
 */
export function loadLocalStudents(storage: StudentStorage = localStorage): Student[] | null {
  try {
    const value = storage.getItem(STUDENT_STORAGE_KEY)
    if (!value) return null
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed)) return null
    const students = parsed as Student[]
    if (isCloudCopy(students)) {
      storage.removeItem(STUDENT_STORAGE_KEY)
      return null
    }
    return students
  } catch {
    return null
  }
}

export function saveLocalStudents(students: Student[], storage: StudentStorage = localStorage) {
  storage.setItem(STUDENT_STORAGE_KEY, JSON.stringify(students))
}

export function clearLocalStudents(storage: StudentStorage = localStorage) {
  storage.removeItem(STUDENT_STORAGE_KEY)
}
