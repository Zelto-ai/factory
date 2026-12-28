import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ExternalLink, KeyRound, Pencil, ShieldCheck, Smartphone, Trash2, X } from 'lucide-react'
import { request, type SecurityRequest } from './api'
import { Icon, Submit } from './controls'
import { InlineNotice } from './Feedback'
import { FormField } from './FormField'
import { Modal } from './Modal'
import { createPasskey, currentSupport, passkeySite, type CreationOptions } from './passkeys'
import { Snippet } from './Snippet'

type Passkey = { id: string; name: string; created: number; lastUsed: number | null }
type Status = {
  id: string
  passkeys: Passkey[]
  authenticator: { enabled: boolean; recoveryCodesRemaining: number }
  recoveryCodes?: string[]
}
type Setup = { secret: string; uri: string; qr: string }
type Step =
  | { kind: 'overview' }
  | { kind: 'add' | 'authenticator' | 'codes' | 'off' }
  | { kind: 'rename' | 'remove'; passkey: Passkey }
  | { kind: 'scan'; setup: Setup }
  | { kind: 'saved'; codes: string[] }

const day = (at: number) => new Date(at * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' })
const overview: Step = { kind: 'overview' }

export function AccountSecurity({
  account,
  passkeyOrigin,
  close,
}: {
  account: string
  passkeyOrigin?: string | null
  close: () => void
}) {
  const [status, setStatus] = useState<Status>()
  const [step, setStep] = useState<Step>(overview)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [attempt, setAttempt] = useState(0)
  const title = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const support = currentSupport(passkeyOrigin)

  const send = <T = Status,>(request_: SecurityRequest, password?: string) =>
    request<T>({
      action: 'security',
      request: request_,
      expected_account: account,
      ...(password !== undefined && { password }),
    })

  useEffect(() => {
    let current = true
    setError('')
    send({ operation: 'status' }).then(
      (next) => current && setStatus(next),
      (reason) =>
        current && setError(reason instanceof Error ? reason.message : 'Unable to reach Factory.'),
    )
    return () => {
      current = false
    }
  }, [account, attempt])

  function go(next: Step) {
    setStep(next)
    setError('')
    setNotice('')
  }
  function back(message = '') {
    go(overview)
    setNotice(message)
    heading.current?.focus()
  }

  // Each form owns its password. It never outlives the step that asked for it.
  function submit(work: (form: FormData) => Promise<void>) {
    return async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (busy) return
      const form = new FormData(event.currentTarget)
      setBusy(true)
      setError('')
      try {
        await work(form)
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'Unable to reach Factory. Try again.')
      } finally {
        setBusy(false)
      }
    }
  }
  const password = (form: FormData) => String(form.get('password'))
  function finish(next: Status, message: string) {
    const codes = next.recoveryCodes
    setStatus(next)
    if (codes) go({ kind: 'saved', codes })
    else back(message)
  }

  const actions = (label: string, danger = false) => (
    <div className="security-actions">
      <button type="button" className="secondary" disabled={busy} onClick={() => back()}>
        Cancel
      </button>
      {danger ? (
        <button type="submit" className="danger" disabled={busy}>
          {label}
        </button>
      ) : (
        <Submit busy={busy}>{label}</Submit>
      )}
    </div>
  )

  let body: ReactNode
  if (!status) {
    body = error ? (
      <section>
        <InlineNotice tone="error">{error}</InlineNotice>
        <button className="secondary" onClick={() => setAttempt(attempt + 1)}>
          Try again
        </button>
      </section>
    ) : (
      <section role="status">Loading your sign-in methods…</section>
    )
  } else if (step.kind === 'overview') {
    const { passkeys, authenticator } = status
    body = (
      <>
        {notice && (
          <section>
            <InlineNotice tone="info" announce="status">
              {notice}
            </InlineNotice>
          </section>
        )}
        <section aria-labelledby={title + '-passkeys'}>
          <h3 id={title + '-passkeys'}>
            <KeyRound /> Passkeys
          </h3>
          <p>Sign in with your fingerprint, face or device PIN instead of a password and code.</p>
          {passkeys.length > 0 && (
            <ul className="security-list">
              {passkeys.map((passkey) => (
                <li key={passkey.id}>
                  <span>
                    <b>{passkey.name}</b>
                    <small>
                      Added {day(passkey.created)} ·{' '}
                      {passkey.lastUsed ? 'Last used ' + day(passkey.lastUsed) : 'Never used'}
                    </small>
                  </span>
                  <Icon label={'Rename ' + passkey.name} onClick={() => go({ kind: 'rename', passkey })}>
                    <Pencil />
                  </Icon>
                  <Icon label={'Remove ' + passkey.name} onClick={() => go({ kind: 'remove', passkey })}>
                    <Trash2 />
                  </Icon>
                </li>
              ))}
            </ul>
          )}
          {support === 'ready' ? (
            <button className="secondary" onClick={() => go({ kind: 'add' })}>
              Add a passkey
            </button>
          ) : support === 'unavailable' ? (
            <small>
              {location.protocol === 'https:' && location.origin !== passkeyOrigin
                ? `Passkeys are not set up for this address. On the Factory host, run: factory passkey-address ${location.origin}`
                : 'Open Factory at its localhost address in a browser with passkey support to add one.'}
            </small>
          ) : (
            <>
              <small>
                Browsers only allow passkeys on localhost. Open this same server there and sign in once.
              </small>
              <a
                className="button secondary"
                href={support.open + '#security'}
                target="_blank"
                rel="noreferrer"
              >
                Continue on localhost <ExternalLink />
              </a>
            </>
          )}
        </section>
        <section aria-labelledby={title + '-app'}>
          <h3 id={title + '-app'}>
            <Smartphone /> Authenticator app
          </h3>
          {authenticator.enabled ? (
            <>
              <p>
                Factory asks for a code after your password. You have {authenticator.recoveryCodesRemaining}{' '}
                recovery {authenticator.recoveryCodesRemaining === 1 ? 'code' : 'codes'} left.
              </p>
              <div className="security-actions">
                <button className="secondary" onClick={() => go({ kind: 'codes' })}>
                  New recovery codes
                </button>
                <button className="secondary" onClick={() => go({ kind: 'off' })}>
                  Turn off
                </button>
              </div>
            </>
          ) : (
            <>
              <p>
                Add a 6-digit code after your password, from Google Authenticator, 1Password or a similar
                app.
              </p>
              <button className="secondary" onClick={() => go({ kind: 'authenticator' })}>
                Set up authenticator app
              </button>
            </>
          )}
        </section>
      </>
    )
  } else if (step.kind === 'saved') {
    body = (
      <section>
        <h3>
          <ShieldCheck /> Save your recovery codes
        </h3>
        <p>
          Each code signs you in once if you lose your phone. Keep them somewhere private. Factory won’t
          show them again.
        </p>
        <Snippet value={step.codes.join('\n')} label="Copy recovery codes" />
        <div className="security-actions">
          <button className="primary" onClick={() => back('Authenticator app is on.')}>
            I saved these codes
          </button>
        </div>
      </section>
    )
  } else if (step.kind === 'scan') {
    body = (
      <form
        onSubmit={submit(async (form) => {
          const code = String(form.get('code'))
          finish(await send({ operation: 'confirm_authenticator', code }), '')
        })}
      >
        <h3>Scan with your authenticator app</h3>
        <img className="security-qr" src={step.setup.qr} alt="QR code for your authenticator app" />
        <p>Or enter this key by hand:</p>
        <Snippet value={step.setup.secret} label="Copy authenticator key" />
        <FormField label="6-digit code">
          {(field) => (
            <input
              {...field}
              name="code"
              required
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\s*(\d\s*){6}"
              maxLength={12}
            />
          )}
        </FormField>
        {error && <InlineNotice tone="error">{error}</InlineNotice>}
        {actions('Turn on')}
      </form>
    )
  } else if (step.kind === 'rename') {
    const { id, name } = step.passkey
    body = (
      <form
        onSubmit={submit(async (form) =>
          finish(
            await send({ operation: 'rename_passkey', id, name: String(form.get('name')) }),
            'Passkey renamed.',
          ),
        )}
      >
        <h3>Rename passkey</h3>
        <PasskeyName value={name} />
        {error && <InlineNotice tone="error">{error}</InlineNotice>}
        {actions('Save name')}
      </form>
    )
  } else {
    const forms: Record<
      typeof step.kind,
      {
        title: string
        copy: string
        label: string
        danger?: boolean
        run: (form: FormData) => Promise<void>
      }
    > = {
      add: {
        title: 'Add a passkey',
        copy: 'Confirm your password, then follow your browser’s prompt.',
        label: 'Continue',
        run: async (form) => {
          const options = await send<CreationOptions>(
            { operation: 'passkey_options', ...passkeySite() },
            password(form),
          )
          const credential = await createPasskey(options)
          finish(
            await send({ operation: 'add_passkey', name: String(form.get('name')), credential }),
            'Passkey added. You can use it next time you sign in.',
          )
        },
      },
      remove: {
        title: step.kind === 'remove' ? 'Remove ' + step.passkey.name + '?' : '',
        copy: 'It will stop working in Factory. Delete it from your device or password manager too.',
        label: 'Remove passkey',
        danger: true,
        run: async (form) => {
          if (step.kind !== 'remove') return
          finish(
            await send({ operation: 'remove_passkey', id: step.passkey.id }, password(form)),
            'Passkey removed.',
          )
        },
      },
      authenticator: {
        title: 'Set up authenticator app',
        copy: 'Confirm your password to get a QR code.',
        label: 'Continue',
        run: async (form) =>
          go({
            kind: 'scan',
            setup: await send<Setup>({ operation: 'start_authenticator' }, password(form)),
          }),
      },
      codes: {
        title: 'Create new recovery codes?',
        copy: 'Your current recovery codes will stop working.',
        label: 'Create new codes',
        run: async (form) => finish(await send({ operation: 'recovery_codes' }, password(form)), ''),
      },
      off: {
        title: 'Turn off authenticator app?',
        copy: 'Your password alone will sign you in. Your recovery codes will be deleted.',
        label: 'Turn off',
        danger: true,
        run: async (form) =>
          finish(
            await send({ operation: 'remove_authenticator' }, password(form)),
            'Authenticator app is off.',
          ),
      },
    }
    const form = forms[step.kind]
    body = (
      <form key={step.kind} onSubmit={submit(form.run)}>
        <h3>{form.title}</h3>
        <p>{form.copy}</p>
        {step.kind === 'add' && <PasskeyName value="This device" />}
        <FormField label="Current password">
          {(field) => (
            <input
              {...field}
              name="password"
              type="password"
              required
              autoFocus
              maxLength={128}
              autoComplete="current-password"
            />
          )}
        </FormField>
        {error && <InlineNotice tone="error">{error}</InlineNotice>}
        {actions(form.label, form.danger)}
      </form>
    )
  }

  const locked = busy || step.kind === 'saved'
  return (
    <Modal
      className="connect-agent account-security"
      aria-labelledby={title}
      onDismiss={() => !locked && close()}
    >
      <div className="inspector-head">
        <ShieldCheck />
        <h2 id={title} ref={heading} tabIndex={-1}>
          Sign-in and security
        </h2>
        <Icon label="Close security settings" disabled={locked} onClick={close}>
          <X />
        </Icon>
      </div>
      <div className="panel-body">{body}</div>
    </Modal>
  )
}

function PasskeyName({ value }: { value: string }) {
  return (
    <FormField label="Passkey name">
      {(field) => (
        <input {...field} name="name" required maxLength={60} pattern=".*\S.*" defaultValue={value} />
      )}
    </FormField>
  )
}
