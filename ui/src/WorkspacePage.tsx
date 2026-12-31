import { InlineNotice } from './Feedback'
import { FormField } from './FormField'
import { useReloadDraft } from './drafts'
import { useEffect, useState, type FormEvent } from 'react'
import {
  ArrowLeft,
  ArrowUpCircle,
  ArrowRight,
  Check,
  CirclePlus,
  Clapperboard,
  Headphones,
  FileJson,
  HardDrive,
  Settings2,
  Users,
  X,
} from 'lucide-react'
import { request, type Workspace, type Template } from './api'
import { useEditor, type SettingsPage } from './editor'
import { AgentConnectionSettings } from './AgentConnectionSettings'
import { connectionNames, connectionIds, isConnection, chatProviderIcon } from './providers'
import { useAuth } from './Auth'
import { uniqueId } from './graph'
import { describe } from './store'
import { LogoPicker, WorkspaceLogo } from './WorkspaceLogo'
import { CodexSettings } from './CodexSettings'
import { T3Settings } from './T3Settings'
import { Updates } from './Updates'
import { Storage } from './Storage'
import { DefinitionPanel } from './DefinitionPanel'
import { WorkspaceTeam } from './WorkspaceTeam'
import './workspace-page.css'

export type WorkspacePageMode = 'new' | 'team' | SettingsPage
const starters = [
  ['blank', 'Blank', 'An empty canvas for your own boards and agents.', CirclePlus],
  ['content', 'Content', 'Turn a topic into a brief and a script ready to record.', Clapperboard],
  ['support', 'Support', 'Turn incoming tickets into reviewed specs for Engineering.', Headphones],
] as const

export function WorkspacePage({
  mode,
  initialName,
  finish,
}: {
  mode: WorkspacePageMode
  initialName: string
  finish: (workspace: string, factory?: string, team?: boolean) => void
}) {
  const {
    workspace,
    factory,
    snapshot,
    busy,
    save,
    dirty,
    notice,
    notify,
    offline,
    dismiss,
    openSettings,
  } = useEditor()
  const { user, local } = useAuth()
  const creating = mode === 'new'
  const definition = mode === 'definition'
  const t3 = mode === 't3'
  const updates = mode === 'updates'
  const storage = mode === 'storage'
  const connection = isConnection(mode)
  const codex = mode === 'codex'
  const ownerOnly = connection || t3 || updates || storage || codex
  const settings = ownerOnly || mode === 'settings' || mode === 'members' || definition
  const [base, setBase] = useState(snapshot.config)
  const original = base.workspaces.find((w) => w.id === workspace.id) ?? workspace
  const [name, setName] = useState(creating ? initialName : workspace.name)
  const [manualId, setManualId] = useState<string>()
  useReloadDraft(['workspace-name', mode], name, setName, creating ? initialName : original.name)
  useReloadDraft(['workspace-id', mode], manualId ?? '', setManualId)

  const id = creating ? (manualId ?? uniqueId(name, base.workspaces, 'workspace')) : workspace.id
  const [logo, setLogo] = useState(creating ? '' : (workspace.logo ?? ''))
  const [processing, setProcessing] = useState(false)
  const [step, setStep] = useState(mode === 'team' || mode === 'members' ? 2 : 0)
  const [template, setTemplate] = useState<Template | 'blank'>('blank')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const changed = creating
    ? !!(name || logo || manualId || template !== 'blank')
    : name !== original.name || logo !== (original.logo ?? '')
  const duplicate = creating && base.workspaces.some((w) => w.id === id)
  const disabled = busy || processing || pending
  const allowed = user.owner || (!creating && user.roles[workspace.id] === 'admin')
  const profile = step === 0
  const title =
    step === 2
      ? settings
        ? 'Members'
        : 'Your team'
      : step === 1
        ? 'Choose a starting point'
        : creating
          ? 'Name your workspace'
          : 'Workspace settings'
  useEffect(() => {
    if (definition || ownerOnly) return
    dirty(changed)
    return () => dirty(false)
  }, [changed, dirty, definition, ownerOnly])
  useEffect(() => {
    if (!settings) document.title = title + ' · Factory'
    document.querySelector<HTMLElement>('.setup-content h1')?.focus()
  }, [title, settings])
  useEffect(() => {
    dismiss()
  }, [step])
  function close() {
    finish(workspace.id, factory.id)
  }
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (disabled || duplicate || !name.trim()) return
    if (creating && profile) {
      setStep(1)
      return
    }
    setPending(true)
    setError('')
    try {
      const config = structuredClone(base)
      if (creating) {
        const source =
          template === 'blank'
            ? { boards: [], factories: [{ id: 'main', name: 'Main', agents: [], layout: {} }] }
            : (await request<{ workspace: Workspace }>({ action: 'template', template })).workspace
        config.workspaces.push({ ...source, id, name: name.trim(), ...(logo ? { logo } : {}) })
      } else {
        const target = config.workspaces.find((w) => w.id === id)!
        target.name = name.trim()
        if (logo) target.logo = logo
        else delete target.logo
      }
      if (await save(config, 'edit', base)) {
        dirty(false)
        const current = config.workspaces.find((w) => w.id === id)!
        if (creating) finish(id, current.factories[0]?.id, !local)
        else {
          setBase(config)
          setName(current.name)
          notify('Workspace settings saved')
        }
      }
    } catch (reason) {
      setError(describe(reason))
    } finally {
      setPending(false)
    }
  }
  if ((!allowed && !definition) || (ownerOnly && !user.owner))
    return (
      <div className="loading">
        <h1>{ownerOnly ? 'Owner access required' : 'Administrator access required'}</h1>
        <button className="secondary" onClick={close}>
          Return to workspace
        </button>
      </div>
    )
  return (
    <div className="workspace-page">
      <aside className="setup-rail">
        {!settings && <img width="116" src="/assets/factory-dark.svg" alt="Factory" />}
        <div className="setup-progress">
          {creating || mode === 'team' ? (
            <ol>
              {['Workspace', 'Starter', ...(local ? [] : ['Team'])].map((label, index) => (
                <li key={label} aria-current={index === step ? 'step' : undefined}>
                  <span>{index < step ? <Check size={16} /> : index + 1}</span>
                  {label}
                </li>
              ))}
            </ol>
          ) : (
            <nav aria-label="Workspace settings">
              <h2>Workspace</h2>
              {allowed && (
                <>
                  <button
                    aria-current={mode === 'settings' ? 'page' : undefined}
                    onClick={() => openSettings()}
                  >
                    <Settings2 />
                    General
                  </button>
                  <button
                    aria-current={mode === 'members' ? 'page' : undefined}
                    onClick={() => openSettings('members')}
                  >
                    <Users />
                    Members
                  </button>
                </>
              )}
              {user.owner && (
                <button aria-current={t3 ? 'page' : undefined} onClick={() => openSettings('t3')}>
                  <img width="16" height="16" alt="" src="/assets/client-t3.png" /> T3 Code
                </button>
              )}
              {user.owner && (
                <button aria-current={codex ? 'page' : undefined} onClick={() => openSettings('codex')}>
                  <img width="16" height="16" alt="" src={chatProviderIcon('codex')} /> Codex
                </button>
              )}
              {user.owner &&
                connectionIds.map((id) => (
                  <button
                    key={id}
                    aria-current={mode === id ? 'page' : undefined}
                    onClick={() => openSettings(id)}
                  >
                    <img width="16" height="16" alt="" src={chatProviderIcon(id)} /> {connectionNames[id]}
                  </button>
                ))}
              {user.owner && (
                <button aria-current={updates ? 'page' : undefined} onClick={() => openSettings('updates')}>
                  <ArrowUpCircle /> Updates
                </button>
              )}
              {user.owner && (
                <button aria-current={storage ? 'page' : undefined} onClick={() => openSettings('storage')}>
                  <HardDrive /> Storage
                </button>
              )}
              <button
                aria-current={definition ? 'page' : undefined}
                onClick={() => openSettings('definition')}
              >
                <FileJson /> Definition
              </button>
            </nav>
          )}
        </div>
        {!settings && (
          <div className="setup-preview" aria-hidden="true">
            <WorkspaceLogo workspace={{ name: name || 'Workspace', logo }} />
            <strong>{name.trim() || 'Your workspace'}</strong>
            <span>{id}</span>
          </div>
        )}
      </aside>
      <section className="setup-content">
        <button
          type="button"
          className="setup-close"
          disabled={disabled}
          aria-label="Return to workspace"
          onClick={close}
        >
          <X />
        </button>
        {connection ? (
          <AgentConnectionSettings key={JSON.stringify([workspace.id, mode])} provider={mode} />
        ) : codex ? (
          <CodexSettings key={workspace.id} />
        ) : t3 ? (
          <T3Settings key={workspace.id} />
        ) : updates ? (
          <Updates />
        ) : storage ? (
          <Storage />
        ) : definition ? (
          <DefinitionPanel />
        ) : (
          <div className="setup-body">
            <h1 tabIndex={-1}>{title}</h1>
            <p>
              {step === 2
                ? local
                  ? 'Manage access to this workspace.'
                  : 'Invite people to ' + workspace.name + ' and choose what they can do.'
                : step === 1
                  ? 'Start from scratch or try a workflow with mock agents. You can change everything later.'
                  : creating
                    ? 'Keep your factories, boards and teammates together.'
                    : 'Change the name and logo people see in the workspace menu.'}
            </p>
            {step === 2 ? (
              <>
                <WorkspaceTeam workspace={workspace.id} />
                {!settings && (
                  <div className="setup-actions">
                    <button className="primary" onClick={close}>
                      Open workspace
                      <ArrowRight />
                    </button>
                  </div>
                )}
              </>
            ) : (
              <form onSubmit={submit}>
                {profile ? (
                  <>
                    <FormField label="Workspace name">
                      {(field) => (
                        <input
                          {...field}
                          required
                          autoFocus
                          maxLength={120}
                          value={name}
                          placeholder="Design studio"
                          onChange={(e) => setName(e.target.value)}
                        />
                      )}
                    </FormField>
                    <FormField
                      label="Workspace ID"
                      error={duplicate ? 'That ID is already in use.' : undefined}
                      help={
                        !duplicate &&
                        (creating
                          ? 'Used in commands and links. Choose a permanent ID.'
                          : 'IDs stay fixed so existing links and tasks keep working.')
                      }
                    >
                      {(field) => (
                        <input
                          {...field}
                          readOnly={!creating}
                          required
                          value={id}
                          pattern="[a-z0-9_\-]+"
                          maxLength={96}
                          onChange={(e) => setManualId(e.target.value)}
                        />
                      )}
                    </FormField>
                    <LogoPicker name={name} value={logo} onChange={setLogo} onPending={setProcessing} />
                  </>
                ) : (
                  <div className="starter-list" role="group" aria-label="Start with">
                    {starters.map(([key, label, copy, Icon]) => (
                      <button
                        type="button"
                        key={key}
                        aria-pressed={template === key}
                        onClick={() => setTemplate(key)}
                      >
                        <Icon />
                        <span>
                          <b>{label}</b>
                          <small>{copy}</small>
                        </span>
                        {template === key && <Check />}
                      </button>
                    ))}
                  </div>
                )}
                {(error || offline || notice?.error) && (
                  <InlineNotice tone="error">{error || offline || notice?.message}</InlineNotice>
                )}
                <div className="setup-actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={disabled}
                    onClick={() => {
                      if (step === 1) setStep(0)
                      else close()
                    }}
                  >
                    <ArrowLeft />
                    {step === 1 ? 'Back' : 'Cancel'}
                  </button>
                  <button
                    className="primary"
                    disabled={disabled || duplicate || !name.trim() || (!creating && !changed)}
                  >
                    {creating ? (profile ? 'Continue' : 'Create workspace') : 'Save changes'}
                    {creating && <ArrowRight />}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
