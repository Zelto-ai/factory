// WebAuthn needs a domain name, so browsers refuse passkeys on 127.0.0.1.
// The same server answers on localhost, and at the public address its operator set.
export type PasskeySupport = 'ready' | 'unavailable' | { open: string }

export function passkeySupport(
  { hostname, port, protocol, origin }: Pick<Location, 'hostname' | 'port' | 'protocol' | 'origin'>,
  available: boolean,
  publicOrigin?: string | null,
): PasskeySupport {
  if (available && protocol === 'https:' && origin === publicOrigin) return 'ready'
  if (protocol !== 'http:' || !available) return 'unavailable'
  if (hostname === 'localhost') return 'ready'
  if (hostname === '127.0.0.1') return { open: 'http://localhost' + (port ? ':' + port : '') + '/' }
  return 'unavailable'
}

export const currentSupport = (publicOrigin?: string | null) =>
  passkeySupport(location, typeof PublicKeyCredential !== 'undefined', publicOrigin)

// Older servers know only localhost and reject the field.
export const passkeySite = () => (location.protocol === 'https:' ? { origin: location.origin } : {})

type Descriptor = { type: 'public-key'; id: string }
export type CreationOptions = {
  publicKey: Omit<PublicKeyCredentialCreationOptions, 'challenge' | 'user' | 'excludeCredentials'> & {
    challenge: string
    user: { id: string; name: string; displayName: string }
    excludeCredentials: Descriptor[]
  }
}
export type RequestOptions = {
  publicKey: Omit<PublicKeyCredentialRequestOptions, 'challenge' | 'allowCredentials'> & {
    challenge: string
  }
}

export function decode(value: string): Uint8Array<ArrayBuffer> {
  const text = atob(value.replaceAll('-', '+').replaceAll('_', '/'))
  return Uint8Array.from(text, (c) => c.charCodeAt(0))
}

export function encode(value: ArrayBuffer) {
  return btoa(Array.from(new Uint8Array(value), (byte) => String.fromCharCode(byte)).join(''))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

function explain(error: unknown): never {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError') throw Error('The passkey request was canceled or timed out. Try again.')
  if (name === 'InvalidStateError') throw Error('This device already has a passkey for your account.')
  if (name === 'NotSupportedError' || name === 'ConstraintError')
    throw Error('This device cannot create a passkey protected by a fingerprint, face or PIN.')
  throw error
}

// PublicKeyCredential.toJSON() is missing in older Safari versions, and some
// password managers return objects without it.
export async function createPasskey({ publicKey }: CreationOptions) {
  const credential = await navigator.credentials
    .create({
      publicKey: {
        ...publicKey,
        challenge: decode(publicKey.challenge),
        user: { ...publicKey.user, id: decode(publicKey.user.id) },
        excludeCredentials: publicKey.excludeCredentials.map((c) => ({ ...c, id: decode(c.id) })),
      },
    })
    .catch(explain)
  const { rawId, response } = credential as PublicKeyCredential
  const { clientDataJSON, attestationObject } = response as AuthenticatorAttestationResponse
  return {
    id: encode(rawId),
    rawId: encode(rawId),
    type: 'public-key',
    response: { clientDataJSON: encode(clientDataJSON), attestationObject: encode(attestationObject) },
  }
}

export async function getPasskey({ publicKey }: RequestOptions) {
  const credential = await navigator.credentials
    .get({ publicKey: { ...publicKey, challenge: decode(publicKey.challenge), allowCredentials: [] } })
    .catch(explain)
  const { rawId, response } = credential as PublicKeyCredential
  const { clientDataJSON, authenticatorData, signature, userHandle } =
    response as AuthenticatorAssertionResponse
  return {
    id: encode(rawId),
    rawId: encode(rawId),
    type: 'public-key',
    response: {
      clientDataJSON: encode(clientDataJSON),
      authenticatorData: encode(authenticatorData),
      signature: encode(signature),
      ...(userHandle && { userHandle: encode(userHandle) }),
    },
  }
}
export type PasskeyAssertion = Awaited<ReturnType<typeof getPasskey>>
export type PasskeyRegistration = Awaited<ReturnType<typeof createPasskey>>
