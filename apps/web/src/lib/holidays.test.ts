// Run with `pnpm test`; dependency-free like money.test.ts.
import assert from 'node:assert/strict'
import { rocYear, sourceStatus } from './holidays.ts'

const listed = {
  year: 2025,
  url: 'https://www.dgpa.gov.tw/FileConversion?filename=dgpa/files/202510/b84.csv',
}
assert.equal(sourceStatus(listed, []), 'missing')
assert.equal(
  sourceStatus(listed, [{ year: 2025, sourceUrl: listed.url }]),
  'current',
)
// The government put up a corrected file.
assert.equal(
  sourceStatus(listed, [
    {
      year: 2025,
      sourceUrl:
        'https://www.dgpa.gov.tw/FileConversion?filename=dgpa/files/202407/22f.csv',
    },
  ]),
  'replaced',
)
assert.equal(sourceStatus(listed, [{ year: 2025, sourceUrl: '' }]), 'file')
assert.equal(
  sourceStatus(listed, [
    { year: 2025, sourceUrl: 'https://example.com/a.csv' },
  ]),
  'other',
)
// Another year imported says nothing about this one.
assert.equal(
  sourceStatus(listed, [{ year: 2026, sourceUrl: listed.url }]),
  'missing',
)
assert.equal(rocYear(2026), 115)

console.log('holidays: ok')
