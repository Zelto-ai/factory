import { useState } from 'react'
import { Download, LoaderCircle } from 'lucide-react'
import { request } from './api'
import type { ChatProvider } from './chat-api'

type Client = NonNullable<ChatProvider['installCli']>

// Keep the request in the parent so closing the model picker or changing
// tabs doesn't lose an in-flight install or show its result on another CLI.
export function useCliInstall(refresh: () => void) {
  const [state, setState] = useState<{
    client: Client
    pending: boolean
    error?: string
    previous?: ChatProvider
  }>()
  async function install(client: Client, previous: ChatProvider) {
    if (state?.pending) return
    setState({ client, pending: true })
    try {
      await request({ action: 'install_cli', client }, AbortSignal.timeout(300_000))
      setState({ client, pending: false, previous })
      refresh()
    } catch (e) {
      setState({ client, pending: false, error: e instanceof Error ? e.message : 'Installation failed.' })
    }
  }

  return (provider: ChatProvider) => {
    const client = provider.installCli
    const current = state?.client === provider.id ? state : undefined
    if (current?.previous && (!client || current.previous === provider))
      return (
        <p role="status">
          {provider.name} CLI installed.{client && ' Checking provider…'}
        </p>
      )
    if (!client) return null
    return (
      <>
        {current?.error && (
          <p className="error" role="alert">
            {current.error}
          </p>
        )}
        <button
          type="button"
          className="secondary"
          disabled={state?.pending}
          onClick={() => void install(client, provider)}
        >
          {current?.pending ? <LoaderCircle className="spin" /> : <Download />}
          {current?.pending
            ? 'Installing…'
            : (current?.error ? 'Retry installing ' : 'Install ') + provider.name + ' CLI'}
        </button>
      </>
    )
  }
}
