import { test, expect, vi } from 'vitest'
import { scanWork, migrationDraft, maxSelected } from './bringWorkScan'

function file(path: string, text = '') {
  return Object.assign(new File([text], path.split('/').pop()!), {
    webkitRelativePath: path.includes('/') ? path : '',
  })
}

test('a draft only includes the selected labels and known categories', async () => {
  const n8n = JSON.stringify({
    name: 'PRIVATE_NAME',
    nodes: [
      { type: 'n8n-nodes-base.scheduleTrigger', parameters: { password: 'PRIVATE_VALUE' } },
      { type: 'n8n-nodes-base.webhook' },
      { type: 'PRIVATE_MODULE' },
    ],
  })
  const result = await scanWork([
    file('repo/.github/workflows/release.yml', 'on: [push, pull_request]\njobs:\n  run: PRIVATE_COMMAND'),
    file('lead-route.json', n8n),
    file('another.sh', 'PRIVATE_SCRIPT'),
  ])
  expect(result.candidates).toEqual([
    { label: 'release', kind: 'GitHub Actions · push · pull_request' },
    { label: 'lead-route', kind: 'n8n · 3 nodes · schedule · webhook' },
    { label: 'another', kind: 'SH script' },
  ])
  const draft = migrationDraft(result.candidates.slice(0, 2), '   Forward leads for review.   ')
  expect(draft).toContain('release')
  expect(draft).toContain('lead-route')
  expect(draft).toContain('triggers paused')
  expect(draft).toMatch(/Forward leads for review\.$/)
  expect(draft).not.toMatch(/PRIVATE|another|repo/)
})

test('does not inspect script contents, dependency or secret files', async () => {
  const files = [
    file('repo/scripts/weekly.py'),
    file('repo/.git/hooks/post-merge.sh'),
    file('repo/node_modules/actions.yaml'),
    file('repo/auth.json'),
    file('repo/src/not-a-job.ts'),
    file('repo/.env.json'),
    file('repo/credentials.json'),
  ]
  for (const entry of files) vi.spyOn(entry, 'text')
  expect((await scanWork(files)).candidates).toEqual([{ label: 'weekly', kind: 'PY script' }])
  for (const entry of files) expect(entry.text).not.toHaveBeenCalled()
})

test('malformed or oversized files do not prevent further local discovery', async () => {
  const result = await scanWork([
    file('broken.json', '{'),
    file('big.json', 'x'.repeat(512 * 1024 + 1)),
    file('random.json', '{"nodes": [null]}'),
    file('cron.yaml', "on:\n  schedule:\n    - cron: '* * * * *'\njobs:\n  test: {}"),
    file('a'.repeat(28) + '.sh'),
  ])
  expect(result.skipped).toBe(2)
  expect(result.candidates).toEqual([
    { label: 'cron', kind: 'GitHub Actions · schedule' },
    { label: 'Untitled', kind: 'SH script' },
  ])
})

test('the description alone is enough and scanning respects the draft limit', async () => {
  expect(migrationDraft([], '  ')).toBe('')
  expect(migrationDraft([], 'Check new posts')).toContain('Check new posts')
  const result = await scanWork(Array.from({ length: 101 }, (_, i) => file('post-' + i + '.py')))
  expect(result.truncated).toBe(true)
  expect(migrationDraft(result.candidates.slice(0, maxSelected), 'x'.repeat(4000)).length).toBeLessThan(
    8000,
  )
})
