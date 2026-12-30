import { useEffect, useState, type ReactNode } from 'react'
import { Layers, GitBranch, Check } from 'lucide-react'
import { request, type Workspace } from './api'
import { useAuth } from './Auth'
import { useEditor } from './editor'
import { Inspector, Submit } from './controls'
import { Select } from './Select'
import { ModelPicker } from './ModelPicker'
import { uniqueId } from './graph'
import { byName, type T3Status } from './t3'
import type { ChatProvider } from './chat-api'
import './factory-templates.css'

export function TemplateSelect({ value, change }: { value: string; change: (v: string) => void }) {
  const { workspace } = useEditor()
  return (
    <label>
      Template
      <Select
        label="Template"
        value={value}
        onChange={change}
        options={[
          { value: '', label: 'Blank factory' },
          { value: 'maintenance', label: 'Project maintenance' },
          ...(workspace.templates ?? [])
            .filter((t) => t.id !== 'maintenance')
            .map((t) => ({ value: t.id, label: t.name })),
        ]}
      />
    </label>
  )
}

type Edit = Record<string, unknown>
type Preview = { revision: string; preview: Workspace; changes: string[] }
function Review({ result, before }: { result: Preview; before: Workspace }) {
  const { preview, changes } = result
  const changed = preview.factories.filter(
    (f) => JSON.stringify(f) !== JSON.stringify(before.factories.find((v) => v.id === f.id)),
  )
  const boards = preview.boards.filter(
    (b) => JSON.stringify(b) !== JSON.stringify(before.boards.find((v) => v.id === b.id)),
  )
  const templates = preview.templates?.filter(
    (t) => JSON.stringify(t) !== JSON.stringify(before.templates?.find((v) => v.id === t.id)),
  )
  return (
    <section className="template-review">
      <h3>
        <GitBranch size={15} /> Review changes
      </h3>
      {changes.map((c) => (
        <p key={c}>{c}</p>
      ))}
      {changed.map((f) => (
        <details key={f.id} open>
          <summary>
            {f.name} · {f.agents.length} agents
          </summary>
          {f.agents.map((a) => (
            <details key={a.id}>
              <summary>
                {a.name} · {a.enabled ? 'Enabled' : 'Paused'}
              </summary>
              <p>{a.instructions}</p>
              {a.triggers.map((t) => (
                <small key={t.id}>
                  {t.cron} {t.timezone}
                </small>
              ))}
            </details>
          ))}
        </details>
      ))}
      {boards.map((b) => (
        <small key={b.id}>
          {b.name} · {b.review ? 'Review' : 'Queue'}
        </small>
      ))}
      <details>
        <summary>Full proposed definitions</summary>
        <pre>{JSON.stringify({ templates, factories: changed, boards }, null, 2)}</pre>
      </details>
    </section>
  )
}

export function TemplateEditor({
  template,
  update,
  initial,
  selector,
}: {
  template?: string
  update?: string
  initial?: string
  selector?: ReactNode
}) {
  const { workspace, factory, open, navigate, refresh, dirty, notify } = useEditor()
  const { user } = useAuth()
  const saved = workspace.templates ?? []
  const maintenance =
    template === 'maintenance' || saved.find((t) => t.id === template)?.source.binding?.maintenance
  const source = saved.find((t) => t.id === template)
  const scheduled =
    maintenance ||
    source?.source.agents.some((a) => a.triggers.length) ||
    source?.boards.some((b) => b.triggers?.length)
  const title = template ? 'New factory' : update ? 'Update template' : 'Save as template'
  const [name, setName] = useState(initial ?? factory.name)
  const [customId, setId] = useState<string>()
  const id =
    customId ??
    uniqueId(
      name,
      template ? workspace.factories : [...saved, { id: 'maintenance' }],
      template ? 'factory' : 'template',
    )
  const [repository, setRepository] = useState('')
  const [sentry, setSentry] = useState('')
  const [time, setTime] = useState(maintenance ? '21:00' : '')
  const [timezone, setTimezone] = useState(maintenance ? 'America/Montevideo' : '')
  const [catalog, setCatalog] = useState<T3Status>()
  const [environmentId, selectEnvironment] = useState('')
  const [projectId, selectProject] = useState('')
  const [model, selectModel] = useState('')
  const [revision, reload] = useState(0)
  const [error, fail] = useState('')
  const [loading, setLoading] = useState(false)
  const [review, setReview] = useState<{ edit: Edit; result: Preview; before: Workspace }>()
  useEffect(() => {
    if (!template || !user.owner) return
    const controller = new AbortController()
    request<T3Status>(
      { action: 't3', workspace: workspace.id, operation: revision ? 'refresh' : 'status' },
      controller.signal,
    )
      .then((c) => {
        if (!controller.signal.aborted) setCatalog(c)
      })
      .catch(() => {
        if (!controller.signal.aborted) setCatalog(undefined)
      })
    return () => controller.abort()
  }, [workspace.id, user.owner, template, revision])
  const environments = catalog?.environments?.filter((e) => e.projects.length) ?? []
  const environment = environments.find((e) => e.id === environmentId)
  const project = environment?.projects.find((p) => p.id === projectId)
  const provider: ChatProvider = {
    id: 't3-connect',
    name: 'T3 Code',
    available: true,
    detail: 'Select a model for this project',
    models: [],
    targets: new Map(),
  }
  if (environment && project)
    for (const p of environment.providers)
      for (const m of p.models) {
        const key = JSON.stringify([p.id, m.id])
        provider.models.push(key)
        provider.targets!.set(key, {
          key: JSON.stringify([environment.id, project.id]),
          project: project.name,
          environmentId: environment.id,
          environment: environment.name,
          provider: p.name,
          model: m.name,
        })
      }
  useEffect(() => {
    dirty(
      !!review ||
        !!customId ||
        !!environmentId ||
        !!sentry ||
        !!repository ||
        name !== (initial ?? factory.name),
    )
    return () => dirty(false)
  }, [dirty, review, customId, environmentId, sentry, repository, name, initial, factory.name])
  async function submit() {
    const edit = update
      ? { op: 'update_factory_template', template: update }
      : template
        ? {
            op: 'create_from_template',
            template,
            name: name.trim(),
            id,
            repository: repository.trim() || undefined,
            sentry: sentry.trim() || undefined,
            time: time || undefined,
            timezone: timezone.trim() || undefined,
            environment: environment?.id,
            project: project?.id,
            model: model || undefined,
          }
        : { op: 'save_factory_template', factory: factory.id, id, name: name.trim() }
    fail('')
    setLoading(true)
    try {
      if (review) {
        await request({
          action: 'design',
          workspace: workspace.id,
          edits: [review.edit],
          revision: review.result.revision,
        })
        await refresh()
        dirty(false)
        if (template) navigate(workspace.id, String(review.edit.id))
        else open()
        notify(
          template
            ? 'Factory created with agents paused.'
            : update
              ? 'Template updated.'
              : 'Template saved.',
        )
      } else {
        const result = await request<Preview>({ action: 'design', workspace: workspace.id, edits: [edit] })
        setReview({ edit, result, before: workspace })
      }
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  return (
    <Inspector
      title={title}
      icon={<Layers />}
      onClose={() => {
        if (!loading) open()
      }}
    >
      <form
        className="factory-template"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        {review ? (
          <Review result={review.result} before={review.before} />
        ) : (
          <section>
            {selector}
            {update ? (
              <>
                <h3>{saved.find((t) => t.id === update)?.name}</h3>
                <p>
                  Publish changes from {factory.name}. Local overrides, connections and permissions stay in
                  each factory. Removed resources are kept.
                </p>
                {workspace.factories
                  .filter((f) => f.binding?.template === update && f.id !== factory.id)
                  .map((f) => (
                    <small key={f.id}>{f.name}</small>
                  ))}
              </>
            ) : (
              <>
                {maintenance && (
                  <div className="template-note">
                    <strong>Project maintenance</strong>
                    <p>
                      Review dependencies, detect Sentry issues and work through fixes one at a time.
                      Verified fixes close their task and settle the thread.
                    </p>
                  </div>
                )}
                {!template && (
                  <p>
                    Save agents, schedules and boards from {factory.name}. Connections, signed hooks,
                    comments and history stay here. Review instructions for project-specific details.
                  </p>
                )}
                <label>
                  Name
                  <input autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <label>
                  ID
                  <input
                    required
                    pattern="[a-z0-9_\-]+"
                    maxLength={96}
                    value={id}
                    onChange={(e) => setId(e.target.value)}
                  />
                </label>
                {template && (
                  <>
                    <label>
                      Repository
                      <input
                        required={maintenance}
                        placeholder="owner/repository"
                        value={repository}
                        onChange={(e) => setRepository(e.target.value)}
                      />
                    </label>
                    <label>
                      Sentry projects
                      <input
                        required={maintenance}
                        placeholder="org/web, org/api"
                        value={sentry}
                        onChange={(e) => setSentry(e.target.value)}
                      />
                    </label>
                    {scheduled && (
                      <>
                        {!maintenance && (
                          <small>
                            Leave both fields blank to keep the original schedules. A daily time replaces
                            every schedule in this copy.
                          </small>
                        )}
                        <label>
                          Daily run
                          <input
                            type="time"
                            required={maintenance}
                            value={time}
                            onChange={(e) => setTime(e.target.value)}
                          />
                        </label>
                        <label>
                          Time zone
                          <input
                            required={maintenance}
                            value={timezone}
                            onChange={(e) => setTimezone(e.target.value)}
                          />
                        </label>
                      </>
                    )}
                    {environments.length > 0 ? (
                      <>
                        <label>
                          T3 environment
                          <Select
                            label="T3 environment"
                            value={environmentId}
                            onChange={(id) => {
                              selectEnvironment(id)
                              selectProject('')
                              selectModel('')
                            }}
                            options={[
                              { value: '', label: 'Configure later' },
                              ...environments.map((e) => ({ value: e.id, label: e.name })),
                            ]}
                          />
                        </label>
                        {environment && (
                          <label>
                            T3 project
                            <Select
                              label="T3 project"
                              searchable
                              placeholder="Choose a project"
                              value={projectId}
                              onChange={(id) => {
                                selectProject(id)
                                selectModel('')
                              }}
                              options={environment.projects
                                .map((p) => ({ value: p.id, label: p.name }))
                                .sort((a, b) => byName.compare(a.label, b.label))}
                            />
                          </label>
                        )}
                      </>
                    ) : (
                      <small>
                        Connect T3 Code in workspace settings to choose a project. You can configure workers
                        later.
                      </small>
                    )}
                    {project && (
                      <ModelPicker
                        providers={[provider]}
                        provider={model ? provider : undefined}
                        model={model}
                        disabled={loading}
                        locked={false}
                        installCli={() => null}
                        storageKey="factory-template"
                        choose={(_, key) => selectModel(key)}
                        refresh={() => reload((v) => v + 1)}
                      />
                    )}
                    <small>
                      Agents and schedules start paused. Check the destination and instructions before
                      enabling them.
                    </small>
                  </>
                )}
              </>
            )}
          </section>
        )}
        <section>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {review && (
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                setReview(undefined)
                fail('')
              }}
            >
              Back to settings
            </button>
          )}
          <Submit
            busy={loading}
            disabled={
              !update &&
              (!name.trim() || (!!environmentId && (!project || !provider.models.includes(model))))
            }
          >
            {review ? (
              <>
                <Check />
                {template ? 'Create factory' : update ? 'Publish update' : 'Save template'}
              </>
            ) : (
              'Preview changes'
            )}
          </Submit>
        </section>
      </form>
    </Inspector>
  )
}
