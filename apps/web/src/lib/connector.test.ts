import assert from 'node:assert/strict'
import {
  isOAuthLine,
  mcpCommand,
  mergeSaved,
  newTokenLine,
  tokenAccessText,
  tokenBatch,
  tokenCellText,
  tokenChanged,
  tokenKindText,
  tokenLines,
  tokenProblem,
  tokenStatus,
} from './connector.ts'

// Tokens and connections (ADR-184..190): lines of the Claude 連線 page.
{
  const saved = tokenLines([
    {
      id: 't1',
      name: 'Claude Code',
      createdAt: '2026-12-01T00:00:00Z',
      lastUsedAt: null,
      write: false,
      client: null,
    },
    {
      id: 't2',
      name: '手機',
      createdAt: '2026-12-02T00:00:00Z',
      lastUsedAt: '2026-12-03T00:00:00Z',
      write: true,
      client: null,
    },
    {
      id: 't4',
      name: 'Claude',
      createdAt: '2026-12-04T00:00:00Z',
      lastUsedAt: '2026-12-05T00:00:00Z',
      write: true,
      client: 'claude.ai',
    },
  ])
  assert.equal(tokenChanged(saved[0]), false)
  assert.equal(isOAuthLine(saved[0]), false)
  assert.equal(isOAuthLine(saved[2]), true)
  assert.equal(tokenKindText(saved[0]), '權杖')
  assert.equal(tokenKindText(saved[2]), '連線・claude.ai')
  assert.equal(tokenCellText(saved[0], 'used'), '還沒用過')
  assert.equal(tokenCellText(saved[2], 'created'), '2026/12/4')
  assert.equal(tokenCellText(saved[2], 'write'), '是')
  assert.equal(tokenAccessText(saved[0].write), '只能讀取')

  const fresh = newTokenLine('t3')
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
      { id: 't3', name: 'Claude Code', write: true },
    ],
    deletes: ['t2'],
  })
  assert.deepEqual(tokenBatch(saved), { upserts: [], deletes: [] })

  // After a save, a line typed meanwhile stays over what was saved.
  const after = mergeSaved(
    [saved[0].base!, saved[2].base!],
    [
      { ...saved[2], name: 'Claude 網頁' },
      { ...newTokenLine('t5'), name: '新' },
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

console.log('connector: ok')
