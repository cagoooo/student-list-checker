import fs from 'node:fs'
import path from 'node:path'
import ExcelJS from 'exceljs'

const sourceArg = process.argv[2]
const cwd = process.cwd()
const sourceFile = sourceArg
  ? path.resolve(cwd, sourceArg)
  : path.join(cwd, fs.readdirSync(cwd).find((name) => /\.xlsx$/i.test(name)) ?? '')

if (!sourceFile || !fs.existsSync(sourceFile)) {
  throw new Error('找不到學生資料 Excel 檔，請傳入 .xlsx 檔案路徑。')
}

const workbook = new ExcelJS.Workbook()
await workbook.xlsx.readFile(sourceFile)
const sheet = workbook.worksheets[0]
const rows = []
for (let r = 1; r <= sheet.rowCount; r++) {
  const row = sheet.getRow(r)
  const cells = []
  for (let c = 1; c <= Math.max(sheet.columnCount, row.cellCount); c++) {
    const val = row.getCell(c).value
    cells.push(val === null || val === undefined ? '' : String(val))
  }
  rows.push(cells)
}

const dataRows = rows.slice(3).filter((row) => row.some((cell) => String(cell).trim() !== ''))
const students = dataRows.map((row) => {
  const name = String(row[0] ?? '').trim()
  const studentNo = String(row[1] ?? '').trim()
  const grade = Number(String(row[2] ?? '').trim())
  const gender = String(row[3] ?? '').trim()
  const classNo = Number(String(row[4] ?? '').trim())
  const seatNo = String(Number(String(row[5] ?? '').trim())).padStart(2, '0')
  const classCode = `${grade}${String(classNo).padStart(2, '0')}`

  return {
    id: studentNo || `${classCode}-${seatNo}`,
    studentNo,
    grade,
    classNo,
    className: `${grade}年${classNo}班`,
    classCode,
    seatNo,
    name,
    gender,
  }
})

const outDir = path.join(cwd, 'src', 'data')
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(
  path.join(outDir, 'students.json'),
  JSON.stringify(
    {
      sourceFile: path.basename(sourceFile),
      importedAt: new Date().toISOString(),
      students,
    },
    null,
    2,
  ),
  'utf8',
)

console.log(`已匯入 ${students.length} 位學生資料。`)
