import { ArrowUpRight, CircleDot, File, FileText, Globe, Image, Link2 } from 'lucide-react'
import type { Artifact, Task } from './api'
import './artifacts.css'

const icons = {
  pull_request: () => <img src="/assets/github.svg" width="18" height="18" alt="" />,
  linear_issue: CircleDot,
  document: FileText,
  deployment: Globe,
  image: Image,
  file: File,
  link: Link2,
}

const kinds = {
  pull_request: 'GitHub',
  linear_issue: 'Linear',
  document: 'Document',
  deployment: 'Deployment',
  image: 'Image',
  file: 'File',
  link: 'Link',
}

function describe(item: Artifact) {
  if (!Object.hasOwn(icons, item.kind)) return
  let url: URL
  try {
    url = new URL(item.url)
  } catch {
    return
  }
  if (url.protocol !== 'https:' || url.username || url.password) return
  const { host, pathname } = url
  const [, org, repo, path, number] = pathname.split('/')
  // Older reports stored GitHub PRs as documents. Never infer the destination from a title.
  const github = host === 'github.com' && org && repo && path === 'pull' && /^[1-9]\d*$/.test(number)
  if (github && (item.kind === 'document' || item.kind === 'link')) item = { ...item, kind: 'pull_request' }
  const kind = kinds[item.kind]
  let detail = host
  let short = kind
  let key = url.href
  let title = item.title?.trim()
  if (item.kind === 'pull_request') {
    if (!github) return
    short = '#' + number
    detail = org + '/' + repo + short
    key = 'github:' + detail.toLowerCase()
  } else if (item.kind === 'linear_issue') {
    if (host !== 'linear.app' || repo !== 'issue' || !path) return
    short = detail = path
    key = 'linear:' + org + '/' + path
  } else if (!title && item.kind !== 'deployment') {
    const file = pathname.split('/').at(-1)
    if (file) {
      try {
        title = decodeURIComponent(file)
      } catch {
        title = file
      }
    }
  }
  const tracker = item.kind === 'pull_request' || item.kind === 'linear_issue'
  return {
    ...item,
    key,
    label: tracker ? 'Open ' + detail + ' on ' + kind : 'Open ' + (title || kind) + ' on ' + host,
    title: title || detail,
    subtitle: title ? kind + ' · ' + detail : kind,
    short,
    reference: tracker ? detail : title || detail,
  }
}

export function taskArtifacts(task: Pick<Task, 'artifacts' | 'input_artifacts'>) {
  return [...(task.artifacts ?? []), ...(task.input_artifacts ?? [])]
}

// The server decides which URLs are artifacts. Labels can never change their destinations.
export function artifactViews(items: Artifact[]) {
  const seen = new Set<string>()
  return items.flatMap((item) => {
    const view = describe(item)
    if (!view || seen.has(view.key)) return []
    seen.add(view.key)
    return [view]
  })
}

function reportParts(text: string, items: Artifact[] = []) {
  const parts: { text: string; href?: string }[] = []
  if (!items.length) return [{ text, href: undefined }]
  const names = new Map<string, string>()
  const prs = new Map<string, string | undefined>()
  for (const item of items) {
    const view = describe(item)
    if (!view) continue
    names.set(item.url, view.reference)
    if (view.kind === 'pull_request') {
      const key = view.short
      // A bare number is ambiguous if two repositories have the same PR number.
      prs.set(key, prs.has(key) && prs.get(key) !== item.url ? undefined : item.url)
    }
  }
  const pattern = /\[([^\[\]\n]*)\]\((https:\/\/[^\s)]+)\)|https:\/\/[^\s<>"'\x60\])}]+|\bPR (#[1-9]\d*)\b/g
  let offset = 0
  for (const match of text.matchAll(pattern)) {
    const [raw, label, target, number] = match
    const url = number ? prs.get(number) : (target ?? raw.replace(/[.,;:!?]+$/, ''))
    const reference = url && names.get(url)
    if (!reference) continue
    parts.push({ text: text.slice(offset, match.index) })
    parts.push({
      text: number ? raw : target && label && !/^#?\d+$/.test(label) ? label : reference,
      href: url,
    })
    offset = match.index + (target || number ? raw.length : url.length)
  }
  parts.push({ text: text.slice(offset) })
  return parts
}

export function reportTitle(text: string, items?: Artifact[]) {
  return reportParts(text, items)
    .map((part) => part.text)
    .join('')
}

export function ReportText({ text, items }: { text: string; items?: Artifact[] }) {
  return (
    <pre>
      {reportParts(text, items).map((part, i) =>
        part.href ? (
          <a
            key={i}
            className="report-reference"
            href={part.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {part.text}
          </a>
        ) : (
          part.text
        ),
      )}
    </pre>
  )
}

export function Artifacts({ items = [], compact = false }: { items?: Artifact[]; compact?: boolean }) {
  const views = artifactViews(items)
  if (!views.length) return null
  return (
    <div className={compact ? 'artifact-badge' : 'artifact-list'}>
      {views.slice(0, compact ? 1 : views.length).map((view) => {
        const Icon = icons[view.kind]
        return (
          <a
            className="artifact-link nodrag nopan"
            key={view.key}
            href={view.url}
            title={view.label}
            aria-label={view.label}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
          >
            <Icon size={18} aria-hidden />
            {compact ? (
              <span>{view.short}</span>
            ) : (
              <span>
                <strong>{view.title}</strong>
                <small>{view.subtitle}</small>
              </span>
            )}
            {!compact && view.kind === 'pull_request' && <b className="open-pr">Open PR</b>}
            <ArrowUpRight size={compact ? 12 : 16} aria-hidden />
          </a>
        )
      })}
    </div>
  )
}
