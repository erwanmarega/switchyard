import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import type { Store } from '../store/types.js'
import { parseBody, parseParams, uuid } from './util.js'

const NOT_FOUND = 'Projet introuvable.'
const RANGE_MS = { '24h': 24 * 3600_000, '7d': 7 * 24 * 3600_000 } as const
const historyQuery = z.strictObject({ range: z.enum(['24h', '7d']).default('24h') })
const params = z.strictObject({ projectId: uuid })

export const checkRoutes =
  (store: Store): FastifyPluginAsync =>
  async (app) => {
    app.get(
      '/api/projects/:projectId/checks',
      { preHandler: app.requireAuth },
      async (request, reply) => {
        const p = parseParams(params, request.params, reply, NOT_FOUND)
        if (!p) return reply
        const results = await store.latestCheckResults(request.user!.id, p.projectId)
        if (!results) return reply.code(404).send({ error: NOT_FOUND })
        return {
          checks: results.map((r) => ({
            connectionId: r.connectionId,
            checkId: r.checkId,
            status: r.status,
            message: r.message,
            details: r.details,
            checkedAt: r.checkedAt,
          })),
        }
      },
    )

    app.get(
      '/api/projects/:projectId/checks/history',
      { preHandler: app.requireAuth },
      async (request, reply) => {
        const p = parseParams(params, request.params, reply, NOT_FOUND)
        if (!p) return reply
        const q = parseBody(historyQuery, request.query, reply)
        if (!q) return reply
        const to = new Date()
        const from = new Date(to.getTime() - RANGE_MS[q.range])
        const series = await store.checkHistory(request.user!.id, p.projectId, from.toISOString())
        if (!series) return reply.code(404).send({ error: NOT_FOUND })
        return { from: from.toISOString(), to: to.toISOString(), series }
      },
    )
  }
