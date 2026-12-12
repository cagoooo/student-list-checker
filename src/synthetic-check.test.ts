import { describe, it, expect } from 'vitest'
import { validateRow } from './App'
import { hydrateRow } from './lib/importer/studentSource'

describe('synthetic roster', () => {
  it('imports a row and matches the synthetic student', () => {
    const student = { id: 'fake-1', grade: 1, classNo: 1, className: '101', classCode: '101', seatNo: '01', name: '虛構甲' }
    const row = hydrateRow({ class: '101', seat: '1', name: '虛構甲' }, 2, { classKey: 'class', seatKey: 'seat', nameKey: 'name' })
    const result = validateRow(row, [student])
    expect(result.status).toBe('pass')
    expect(result.suggestion?.id).toBe('fake-1')
  })
})
