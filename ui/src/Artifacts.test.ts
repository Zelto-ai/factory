import { expect, test } from 'vitest'
import type { Artifact } from './api'
import { artifactViews, reportTitle, taskArtifacts } from './Artifacts'

const pr: Artifact = { kind: 'pull_request', url: 'https://github.com/team/web.app/pull/33' }

test('a PR badge uses the real destination and keeps the output title across duplicate references', () => {
  const items = taskArtifacts({
    input_artifacts: [{ ...pr, url: pr.url + '/files' }],
    artifacts: [{ ...pr, title: 'Fix a broken redirect' }],
  })
  const views = artifactViews(items)
  expect(views).toHaveLength(1)
  expect(views[0]).toMatchObject({
    short: '#33',
    title: 'Fix a broken redirect',
    label: 'Open team/web.app#33 on GitHub',
    url: pr.url,
  })
  expect(reportTitle('PR [#90](' + pr.url + ') merged', items)).toBe('PR team/web.app#33 merged')
})

test('invalid references never become links', () => {
  const urls = [
    'https://github.com.evil.io/a/b/pull/9',
    'https://github.com/a/b/issues/1',
    'https://github.com/a/b/pull/2bad',
    'https://me:secret@github.com/a/b/pull/33',
  ]
  expect(
    artifactViews([...urls.map((url) => ({ ...pr, url })), { kind: 'link', url: 'javascript:alert(1)' }]),
  ).toEqual([])
})

test('cards use the real host and preserve text outside recognized artifacts', () => {
  const items: Artifact[] = [
    { kind: 'document', url: 'https://example.org/Final%20brief.pdf?key=a+b' },
    { kind: 'linear_issue', url: 'https://linear.app/acme/issue/WEB-31/redirect-loop' },
    { kind: 'deployment', url: 'https://preview.vercel.app/' },
    { kind: 'image', url: 'https://assets.example.org/chart.png', title: 'Traffic' },
    { kind: 'file', url: 'https://assets.example.org/a.csv' },
    { kind: 'link', url: 'https://example.org/', title: 'Example' },
  ]
  expect(artifactViews(items).map((v) => v.title)).toEqual([
    'Final brief.pdf',
    'WEB-31',
    'preview.vercel.app',
    'Traffic',
    'a.csv',
    'Example',
  ])
  const input = 'Read [the brief](' + items[0].url + ') and [the notes](https://docs.example.com).'
  expect(reportTitle(input, items)).toBe('Read the brief and [the notes](https://docs.example.com).')
  expect(reportTitle(input)).toBe(input)
})

test('link shortening matches full URLs and never processes a title as another link', () => {
  const next = { ...pr, url: pr.url + '4' }
  const item: Artifact = { kind: 'file', url: 'https://example.org/changes.csv', title: pr.url }
  const body = [pr.url, next.url, item.url].join(', ') + '.'
  expect(reportTitle(body, [item, pr, next])).toBe('team/web.app#33, team/web.app#334, ' + pr.url + '.')
})

test('a GitHub PR sent as a document keeps its real destination on older tasks', () => {
  const doc: Artifact = {
    kind: 'document',
    title: 'PR #34: approved SEO proposals',
    url: 'https://github.com/acme/example.com/pull/34',
  }
  expect(artifactViews([doc])).toMatchObject([{ kind: 'pull_request', short: '#34', url: doc.url }])
  expect(artifactViews([{ ...doc, url: 'https://github.com.example.com/acme/docs/pull/34' }])[0].kind).toBe(
    'document',
  )
})
