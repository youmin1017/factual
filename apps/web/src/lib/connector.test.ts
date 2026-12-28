import assert from 'node:assert/strict'
import {
  isOAuthLine,
  mcpCommand,
  mergeSaved,
  newTokenLine,
  phoneBody,
  phoneHeader,
  phoneUrl,
  tokenAccessText,
  tokenBatch,
  tokenCellText,
  tokenChanged,
  tokenColumns,
  tokenKindText,
  tokenLines,
  tokenProblem,
  tokenStatus,
} from './connector.ts'
import type { AccessToken } from './connector.ts'

const connectorLines = (tokens: Array<AccessToken>) =>
  tokenLines(tokens, 'connector')

// A phone's token among the others: the MCP page does not show it.
const phoneToken: AccessToken = {
  id: 'p1',
  name: 'Pixel',
  purpose: 'phone',
  createdAt: '2026-12-28T00:00:00Z',
  lastUsedAt: null,
  write: false,
  client: null,
}

// Tokens and connections (ADR-184..190): lines of the MCP page.
{
  const saved = connectorLines([
    {
      id: 't1',
      name: 'Claude Code',
      purpose: 'connector',
      createdAt: '2026-12-01T00:00:00Z',
      lastUsedAt: null,
      write: false,
      client: null,
    },
    {
      id: 't2',
      name: '手機',
      purpose: 'connector',
      createdAt: '2026-12-02T00:00:00Z',
      lastUsedAt: '2026-12-03T00:00:00Z',
      write: true,
      client: null,
    },
    {
      id: 't4',
      name: 'Claude',
      purpose: 'connector',
      createdAt: '2026-12-04T00:00:00Z',
      lastUsedAt: '2026-12-05T00:00:00Z',
      write: true,
      client: 'claude.ai',
    },
    phoneToken,
  ])
  assert.deepEqual(
    saved.map((l) => l.id),
    ['t1', 't2', 't4'],
    "a phone's token is on its own page",
  )
  assert.equal(tokenChanged(saved[0]), false)
  assert.equal(isOAuthLine(saved[0]), false)
  assert.equal(isOAuthLine(saved[2]), true)
  assert.equal(tokenKindText(saved[0]), '權杖')
  assert.equal(tokenKindText(saved[2]), '連線・claude.ai')
  assert.equal(tokenCellText(saved[0], 'used'), '還沒用過')
  assert.equal(tokenCellText(saved[2], 'created'), '2026/12/4')
  assert.equal(tokenCellText(saved[2], 'write'), '是')
  assert.equal(tokenAccessText(saved[0].write), '只能讀取')

  const fresh = newTokenLine('t3', 'connector')
  assert.equal(fresh.write, true, 'a new token may write')
  assert.equal(tokenStatus(fresh), 'new')
  assert.equal(tokenCellText(fresh, 'used'), '')
  assert.equal(tokenProblem(fresh), '請替權杖取個名稱，例如 Claude Code')
  assert.equal(tokenProblem({ ...fresh, name: 'x'.repeat(201) }) !== null, true)

  const edited = [
    { ...saved[0], name: ' 筆電 ' },
    { ...saved[1], deleted: true },
    { ...saved[2], write: false },
    { ...fresh, name: 'Claude Code' },
  ]
  assert.deepEqual(edited.map(tokenStatus), [
    'changed',
    'deleted',
    'changed',
    'new',
  ])
  assert.equal(
    tokenProblem(edited[1]),
    null,
    'a token revoked has no name to check',
  )
  assert.deepEqual(tokenBatch(edited), {
    upserts: [
      { id: 't1', name: '筆電', write: false },
      { id: 't4', name: 'Claude', write: false },
      { id: 't3', name: 'Claude Code', write: true, purpose: 'connector' },
    ],
    deletes: ['t2'],
  })
  assert.deepEqual(tokenBatch(saved), { upserts: [], deletes: [] })

  // After a save, a line typed meanwhile stays over what was saved.
  const after = mergeSaved(
    [saved[0].base!, saved[2].base!, phoneToken],
    'connector',
    [
      { ...saved[2], name: 'Claude 網頁' },
      { ...newTokenLine('t5', 'connector'), name: '新' },
    ],
  )
  assert.deepEqual(
    after.map((l) => [l.id, l.name]),
    [
      ['t5', '新'],
      ['t1', 'Claude Code'],
      ['t4', 'Claude 網頁'],
    ],
  )
  assert.equal(after[2].base?.name, 'Claude')

  assert.equal(
    mcpCommand('https://f.example', 'fct_abc'),
    'claude mcp add --transport http factual https://f.example/api/mcp --header "Authorization: Bearer fct_abc"',
  )
  assert.equal(
    mcpCommand('https://f.example'),
    'claude mcp add --transport http factual https://f.example/api/mcp',
  )
}

// A phone's token only sends notifications, on a page of its own (ADR-241).
{
  assert.deepEqual(tokenColumns.phone, ['name', 'created', 'used'])
  assert.equal(tokenColumns.connector[0], 'name')
  const phone = newTokenLine('p1', 'phone')
  assert.equal(phone.write, false, "a phone's token never writes")
  assert.equal(tokenProblem(phone), '請替權杖取個名稱，例如 我的手機')
  assert.deepEqual(tokenBatch([{ ...phone, name: 'Pixel' }]).upserts, [
    { id: 'p1', name: 'Pixel', write: false, purpose: 'phone' },
  ])

  // Saved, its purpose is not sent again: it cannot change.
  const [saved] = tokenLines([phoneToken], 'phone')
  assert.deepEqual(tokenBatch([{ ...saved, name: '舊手機' }]).upserts, [
    { id: 'p1', name: '舊手機', write: false },
  ])

  assert.equal(
    phoneUrl('https://f.example'),
    'https://f.example/api/phone-notifications',
  )
  assert.equal(phoneHeader('fct_abc'), 'Bearer fct_abc')
  assert.equal(phoneBody.split('\n').length, 3, 'app, title and text')
}

console.log('connector: ok')
