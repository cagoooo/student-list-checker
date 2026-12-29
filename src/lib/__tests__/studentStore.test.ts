import { describe, expect, it } from 'vitest'
import type { Student } from '../../types'
import { STUDENT_STORAGE_KEY, clearLocalStudents, loadLocalStudents, saveLocalStudents } from '../studentStore'

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  }
}

const uploaded: Student = {
  id: 'T001', studentNo: 'T001', grade: 6, classNo: 1, className: '6年1班',
  classCode: '601', seatNo: '01', name: '測試甲', gender: '',
}

describe('studentStore', () => {
  it('保留老師自行上傳的學生資料', () => {
    const storage = fakeStorage()
    saveLocalStudents([uploaded], storage)
    expect(loadLocalStudents(storage)).toEqual([uploaded])
  })

  it('刪除舊版存進瀏覽器的雲端名單', () => {
    const storage = fakeStorage({
      [STUDENT_STORAGE_KEY]: JSON.stringify([{ ...uploaded, updatedAt: '2026-06-30T00:00:00Z' }]),
    })
    expect(loadLocalStudents(storage)).toBeNull()
    expect(storage.data.has(STUDENT_STORAGE_KEY)).toBe(false)
  })

  it('updatedAt 為空字串的雲端名單也會刪除', () => {
    const storage = fakeStorage({ [STUDENT_STORAGE_KEY]: JSON.stringify([{ ...uploaded, updatedAt: '' }]) })
    expect(loadLocalStudents(storage)).toBeNull()
    expect(storage.data.has(STUDENT_STORAGE_KEY)).toBe(false)
  })

  it('沒有資料、格式錯誤或已清除時回傳 null', () => {
    expect(loadLocalStudents(fakeStorage())).toBeNull()
    expect(loadLocalStudents(fakeStorage({ [STUDENT_STORAGE_KEY]: '{' }))).toBeNull()
    const storage = fakeStorage()
    saveLocalStudents([uploaded], storage)
    clearLocalStudents(storage)
    expect(loadLocalStudents(storage)).toBeNull()
  })
})
