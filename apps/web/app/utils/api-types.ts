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

export type AlertChannelKind = 'discord' | 'email'

export interface ApiAlertChannel {
  id: string
  projectId: string
  kind: AlertChannelKind
  label: string
  enabled: boolean
  /** The email address, or "Webhook Discord" (the webhook URL is never returned). */
  destination: string
  lastDeliveryAt: string | null
  lastDeliveryOk: boolean | null
  createdAt: string
  updatedAt: string
}

export interface ApiAlertChannelList {
  channels: ApiAlertChannel[]
  emailAvailable: boolean
  /** Confirmed account email, empty when unconfirmed. */
  accountEmail: string
  emailVerified: boolean
}

export type CreateAlertChannelBody =
  { kind: 'discord'; label: string; webhookUrl: string } | { kind: 'email'; label: string }

export interface UpdateAlertChannelBody {
  label?: string
  enabled?: boolean
  webhookUrl?: string
}

export interface ApiIncident {
  id: string
  connectionId: string
  severity: 'warning' | 'error'
  summary: string
  openedAt: string
  resolvedAt: string | null
}

export interface ApiIncidentList {
  incidents: ApiIncident[]
  nextBefore: string | null
}

export type HistoryRange = '24h' | '7d'

export interface ApiHistorySegment {
  status: CheckStatus
  from: string
  to: string
  message: string
}

export interface ApiHistorySeries {
  connectionId: string
  checkId: string
  segments: ApiHistorySegment[]
}

export interface ApiCheckHistory {
  from: string
  to: string
  series: ApiHistorySeries[]
}

export type SavePathBody = ApiPath

/** @deprecated Alias kept for compatibility; use `ApiIntegration`. */
export type IntegrationSummary = ApiIntegration
