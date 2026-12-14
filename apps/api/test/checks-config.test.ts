import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { TEST_ENV, fakeDb, makeSigner, testApp, testConfig } from './helpers.js'
import { createMemoryStore } from './support/memory-store.js'

describe('check runner config', () => {
  it('defaults to enabled with a 300 s interval', () => {
    const c = loadConfig(TEST_ENV)
    expect(c.CHECKS_ENABLED).toBe(true)
    expect(c.CHECK_INTERVAL_SECONDS).toBe(300)
  })

  it('accepts CHECKS_ENABLED=false and =true', () => {
    expect(loadConfig({ ...TEST_ENV, CHECKS_ENABLED: 'false' }).CHECKS_ENABLED).toBe(false)
    expect(loadConfig({ ...TEST_ENV, CHECKS_ENABLED: 'true' }).CHECKS_ENABLED).toBe(true)
  })

  it.each(['yes', '1', 'TRUE', ''])('rejects CHECKS_ENABLED=%j', (value) => {
    expect(() => loadConfig({ ...TEST_ENV, CHECKS_ENABLED: value })).toThrow(/CHECKS_ENABLED/)
  })

  it.each([
    ['60', 60],
    ['86400', 86400],
    ['900', 900],
  ])('accepts CHECK_INTERVAL_SECONDS=%s', (value, expected) => {
    expect(loadConfig({ ...TEST_ENV, CHECK_INTERVAL_SECONDS: value }).CHECK_INTERVAL_SECONDS).toBe(
      expected,
    )
  })

  it.each(['59', '86401', 'abc', '1.5', '-1', '0'])(
    'rejects CHECK_INTERVAL_SECONDS=%s',
    (value) => {
      expect(() => loadConfig({ ...TEST_ENV, CHECK_INTERVAL_SECONDS: value })).toThrow(
        /CHECK_INTERVAL_SECONDS/,
      )
    },
  )
})

describe('alerts config', () => {
  it('disables email by default and sets the default sender', () => {
    const c = loadConfig(TEST_ENV)
    expect(c.SMTP_URL).toBeUndefined()
    expect(c.PUBLIC_APP_URL).toBeUndefined()
    expect(c.ALERTS_EMAIL_FROM).toBe('Switchyard <alertes@switchyard.local>')
  })

  it('accepts smtp URLs and treats an empty value as unset', () => {
    expect(loadConfig({ ...TEST_ENV, SMTP_URL: 'smtps://u:p@mail.example.com:465' }).SMTP_URL).toBe(
      'smtps://u:p@mail.example.com:465',
    )
    expect(loadConfig({ ...TEST_ENV, SMTP_URL: '' }).SMTP_URL).toBeUndefined()
  })

  it('rejects a bad SMTP_URL without echoing it', () => {
    const run = () => loadConfig({ ...TEST_ENV, SMTP_URL: 'http://user:hunter2@host' })
    expect(run).toThrow(/SMTP_URL/)
    expect(run).not.toThrow(/hunter2/)
  })

  it('rejects CR/LF in the sender', () => {
    expect(() => loadConfig({ ...TEST_ENV, ALERTS_EMAIL_FROM: 'a@b.c\r\nBcc: x@y.z' })).toThrow(
      /ALERTS_EMAIL_FROM/,
    )
  })

  it('strips the trailing slash of PUBLIC_APP_URL and validates it', () => {
    expect(
      loadConfig({ ...TEST_ENV, PUBLIC_APP_URL: 'http://localhost:3000/' }).PUBLIC_APP_URL,
    ).toBe('http://localhost:3000')
    expect(() => loadConfig({ ...TEST_ENV, PUBLIC_APP_URL: 'ftp://x.test' })).toThrow(
      /PUBLIC_APP_URL/,
    )
  })

  it('requires https for PUBLIC_APP_URL in production', () => {
    const prod = {
      ...TEST_ENV,
      NODE_ENV: 'production',
      SUPABASE_URL: 'https://abc.supabase.co',
      DATABASE_SSL: 'require',
    }
    expect(() => loadConfig({ ...prod, PUBLIC_APP_URL: 'http://app.example.com' })).toThrow(
      /PUBLIC_APP_URL/,
    )
    expect(loadConfig({ ...prod, PUBLIC_APP_URL: 'https://app.example.com/' }).PUBLIC_APP_URL).toBe(
      'https://app.example.com',
    )
  })
})

describe('scheduler wiring', () => {
  afterEach(() => vi.restoreAllMocks())

  it('refuses startScheduler with an injected db', () => {
    expect(() =>
      buildApp({
        config: testConfig(),
        db: fakeDb(),
        store: createMemoryStore(),
        startScheduler: true,
      }),
    ).toThrow(/startScheduler/)
  })

  it('never starts a scheduler by default (no interval timer is created)', async () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    const app = testApp(await makeSigner())
    await app.ready()
    await app.close()
    expect(setIntervalSpy).not.toHaveBeenCalled()
  })
})
