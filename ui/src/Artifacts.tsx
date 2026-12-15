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
  const kind = kinds[item.kind]
  let detail = host
  let short = kind
  let key = url.href
  let title = item.title?.trim()
  if (item.kind === 'pull_request') {
    if (host !== 'github.com' || !org || !repo || path !== 'pull' || !/^[1-9]\d*$/.test(number)) return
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

export function reportTitle(text: string, items?: Artifact[]) {
  if (!items?.length) return text
  const names = new Map<string, string>()
  for (const item of items) {
    const view = describe(item)
    if (view) names.set(item.url, view.reference)
  }
  // Visit each link once. Replacing a short URL inside a longer one or
  // interpreting an attachment title as a second link can corrupt the report.
  return text.replace(
    /\[([^\[\]\n]*)\]\((https:\/\/[^\s)]+)\)|https:\/\/[^\s<>"'`\])}]+/g,
    (match, label: string | undefined, target: string | undefined) => {
      const url = target ?? match.replace(/[.,;:!?]+$/, '')
      const reference = names.get(url)
      if (!reference) return match
      if (target) return !label || /^#?\d+$/.test(label) ? reference : label
      return reference + match.slice(url.length)
    },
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
            <ArrowUpRight size={compact ? 12 : 16} aria-hidden />
          </a>
        )
      })}
    </div>
  )
}
