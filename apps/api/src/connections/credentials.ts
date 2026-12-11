import { credentialPattern, type Integration } from '@switchyard/plugin-sdk'
import { openJson, sealJson, type SecretBox } from '../crypto/secrets.js'

export interface CredentialIssue {
  path: string
  message: string
}

/** Invalid credentials. Issues name fields only, never received values. */
export class CredentialsError extends Error {
  constructor(readonly issues: CredentialIssue[]) {
    super('Invalid credentials')
    this.name = 'CredentialsError'
  }
}

export const connectionAad = (connectionId: string, userId: string) =>
  `connection:${connectionId}:user:${userId}`

// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/

export interface SplitCredentials {
  config: Record<string, string>
  /** Sealed ciphertext; null when the integration has no secret field. */
  secrets: string | null
}

/**
 * Checks that `credentials` only has the integration's fields (optional ones may be absent), that
 * values match their `pattern`, that no value contains control characters, then keeps non-secret fields in `config` and seals the secret ones
 * bound to this connection and user.
 */
export function splitCredentials(
  box: SecretBox,
  integration: Readonly<Integration>,
  credentials: Readonly<Record<string, string>>,
  connectionId: string,
  userId: string,
): SplitCredentials {
  const issues: CredentialIssue[] = []
  const expected = new Set(integration.credentialsSchema.map((f) => f.key))
  for (const key of Object.keys(credentials)) {
    if (!expected.has(key)) {
      issues.push({ path: `credentials.${key.slice(0, 64)}`, message: 'Champ non autorisé.' })
    }
  }
  for (const field of integration.credentialsSchema) {
    const path = `credentials.${field.key}`
    if (!Object.hasOwn(credentials, field.key)) {
      if (!field.optional) issues.push({ path, message: 'Champ requis.' })
    } else {
      const value = credentials[field.key]!
      // Never echo the value: it may be a secret.
      if (CONTROL_CHARS_RE.test(value) || !(credentialPattern(field)?.test(value) ?? true)) {
        issues.push({ path, message: 'Format invalide.' })
      }
    }
  }
  if (issues.length > 0) throw new CredentialsError(issues)

  const config: Record<string, string> = {}
  const secretFields: Record<string, string> = {}
  for (const field of integration.credentialsSchema) {
    if (!Object.hasOwn(credentials, field.key)) continue
    const value = credentials[field.key]!
    if (field.secret) secretFields[field.key] = value
    else config[field.key] = value
  }
  const secrets =
    Object.keys(secretFields).length > 0
      ? sealJson(box, secretFields, connectionAad(connectionId, userId))
      : null
  return { config, secrets }
}

/** For the future check runner: decrypts the stored secrets of a connection. */
export function openConnectionSecrets(
  box: SecretBox,
  sealed: string,
  connectionId: string,
  userId: string,
): Record<string, string> {
  return openJson(box, sealed, connectionAad(connectionId, userId))
}

/**
 * For a credentials replacement: fills the integration's secret fields absent from `submitted`
 * with the values currently stored (providers often show a secret only once). Submitted values
 * win and only declared secret fields are taken from `sealed`. When there is nothing stored or it
 * cannot be opened, `submitted` is returned unchanged so validation asks for the missing fields.
 * Never throws, and decrypted values never leave this function except in the returned object.
 */
export function withStoredSecrets(
  box: SecretBox,
  integration: Readonly<Integration>,
  submitted: Readonly<Record<string, string>>,
  sealed: string | null,
  connectionId: string,
  userId: string,
): Record<string, string> {
  const missing = secretFieldKeys(integration).filter((key) => !Object.hasOwn(submitted, key))
  if (sealed === null || missing.length === 0) return { ...submitted }
  let stored: Record<string, unknown>
  try {
    stored = openConnectionSecrets(box, sealed, connectionId, userId)
  } catch {
    return { ...submitted }
  }
  const merged = { ...submitted }
  for (const key of missing) {
    const value = Object.hasOwn(stored, key) ? stored[key] : undefined
    if (typeof value === 'string') merged[key] = value
  }
  return merged
}

export function secretFieldKeys(integration: Readonly<Integration>): string[] {
  return integration.credentialsSchema.filter((f) => f.secret).map((f) => f.key)
}
