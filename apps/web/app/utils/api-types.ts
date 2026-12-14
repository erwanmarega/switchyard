import type { CheckStatus } from '@switchyard/plugin-sdk'

export interface ApiProject {
  id: string
  name: string
  createdAt: string
  updatedAt: string
}

export interface ApiConnection {
  id: string
  projectId: string
  integrationId: string
  label: string
  /** Non-secret credential fields only. */
  config: Record<string, string>
  /** Keys of the secret fields that are set (values are never returned). */
  secretFields: string[]
  createdAt: string
  updatedAt: string
}

export interface ApiPathNode {
  id: string
  integrationId: string
  label: string
  connectionId: string | null
}

export interface ApiPathEdge {
  id: string
  from: string
  to: string
  label?: string
}

export interface ApiPath {
  nodes: ApiPathNode[]
  edges: ApiPathEdge[]
}

export interface ApiCheckResult {
  connectionId: string
  checkId: string
  status: CheckStatus
  message: string
  details?: Record<string, unknown> | null
  checkedAt: string
}

export interface ApiCredentialField {
  key: string
  label: string
  secret: boolean
  optional: boolean
  pattern: string | null
  /** Plain-text French explanation of where to find the value (never HTML). */
  help?: string
  /** https link to the provider page where the value is found. */
  helpUrl?: string
}

export interface ApiIntegrationCheck {
  id: string
  title: string
}

export interface ApiIntegration {
  id: string
  name: string
  checks: ApiIntegrationCheck[]
  credentialsSchema: ApiCredentialField[]
}

/** One validation problem in a 400 response. */
export interface ApiIssue {
  path: string
  message: string
}

export interface CreateConnectionBody {
  integrationId: string
  label: string
  credentials: Record<string, string>
}

export interface UpdateConnectionBody {
  label?: string
  /** Replaces the whole credential set. */
  credentials?: Record<string, string>
}

export type SavePathBody = ApiPath

/** @deprecated Alias kept for compatibility; use `ApiIntegration`. */
export type IntegrationSummary = ApiIntegration
