<script setup lang="ts">
import { computed, definePageMeta, navigateTo, ref, useHead, useRoute } from '#imports'
import { useAuth } from '~/composables/useAuth'
import {
  CONFIRMATION_LINK_ERROR,
  CONFIRM_EMAIL_NOTICE,
  SIGNUP_CLOSED,
  apiErrorMessage,
} from '~/utils/auth-errors'
import { postLoginTarget } from '~/utils/auth-guard'

useHead({ title: 'Connexion — Switchyard' })
definePageMeta({ middleware: 'guest' })

type Mode = 'login' | 'register'

const MIN_PASSWORD_LENGTH = 10

const route = useRoute()
const { login, register } = useAuth()

const mode = ref<Mode>('login')
const email = ref('')
const password = ref('')
const confirmation = ref('')
const error = ref(route.query.error === 'confirmation' ? CONFIRMATION_LINK_ERROR : '')
const notice = ref('')
const signupClosed = ref(false)
const loading = ref(false)

const isRegister = computed(() => mode.value === 'register')

const signalState = computed<'idle' | 'busy' | 'error' | 'notice'>(() => {
  if (loading.value) return 'busy'
  if (error.value) return 'error'
  if (notice.value) return 'notice'
  return 'idle'
})

function setMode(next: Mode) {
  mode.value = next
  error.value = ''
  notice.value = ''
  password.value = ''
  confirmation.value = ''
}

async function onSubmit() {
  if (loading.value) return
  error.value = ''
  notice.value = ''
  if (isRegister.value) {
    if (password.value.length < MIN_PASSWORD_LENGTH) {
      error.value = `Le mot de passe doit contenir au moins ${MIN_PASSWORD_LENGTH} caractères.`
      return
    }
    if (password.value !== confirmation.value) {
      error.value = 'Les mots de passe ne correspondent pas.'
      return
    }
  }
  loading.value = true
  try {
    if (isRegister.value) {
      const result = await register(email.value, password.value)
      if (result.status === 'confirmation-required') {
        // Email confirmation is on: the account is not logged in until the link is followed.
        notice.value = CONFIRM_EMAIL_NOTICE
        password.value = ''
        confirmation.value = ''
        return
      }
    } else {
      await login(email.value, password.value)
    }
    await navigateTo(postLoginTarget(route.query.redirect))
  } catch (err) {
    error.value = apiErrorMessage(err)
    if ((err as { code?: string } | null)?.code === 'signup_disabled') signupClosed.value = true
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <main class="auth">
    <section class="visual">
      <img
        class="visual-img"
        src="/img/hero.webp"
        width="2400"
        height="1350"
        alt=""
        aria-hidden="true"
        decoding="async"
        fetchpriority="high"
      />
      <div class="visual-shade" aria-hidden="true"></div>
      <div class="ht-screen" aria-hidden="true"></div>
      <div class="visual-content">
        <NuxtLink to="/" class="brand" aria-label="Switchyard, accueil">
          <svg
            width="28"
            height="16"
            viewBox="0 0 28 16"
            aria-hidden="true"
            shape-rendering="crispEdges"
          >
            <rect x="0" y="4" width="28" height="2" fill="currentColor" />
            <rect x="0" y="10" width="28" height="2" fill="currentColor" />
            <rect x="4" y="2" width="2" height="12" fill="currentColor" />
            <rect x="12" y="2" width="2" height="12" fill="currentColor" />
            <rect x="20" y="2" width="2" height="12" fill="currentColor" />
            <rect x="22" y="5" width="6" height="6" fill="var(--signal)" />
          </svg>
          <span>Switchyard</span>
        </NuxtLink>

        <div class="pitch">
          <p class="headline m-intro" :style="{ '--d': 0 }">Montez à bord.</p>
          <p class="tagline m-intro" :style="{ '--d': 1 }">
            Tous vos services, un seul tableau d'aiguillage.
          </p>
          <ul class="board m-intro" :style="{ '--d': 2 }">
            <li>Voie 01</li>
            <li>Quai Connexion</li>
            <li><span class="board-lamp" aria-hidden="true"></span>À l'heure</li>
          </ul>
        </div>
      </div>
    </section>

    <section class="panel" aria-labelledby="auth-title">
      <div class="column">
        <div class="kicker m-intro" :style="{ '--d': 0 }">
          <span class="mono-label kicker-text">Accès · Poste de contrôle</span>
          <span class="lamp" :class="`lamp-${signalState}`" aria-hidden="true"></span>
        </div>

        <h1 id="auth-title" class="m-intro" :style="{ '--d': 1 }">
          {{ isRegister ? 'Créer un compte' : 'Se connecter' }}
        </h1>

        <div
          class="tabs m-intro"
          :class="{ 'is-register': isRegister }"
          :style="{ '--d': 2 }"
          role="group"
          aria-label="Mode d'accès"
        >
          <button
            type="button"
            class="tab"
            :class="{ active: !isRegister }"
            :aria-pressed="!isRegister"
            @click="setMode('login')"
          >
            Se connecter
          </button>
          <button
            type="button"
            class="tab"
            :class="{ active: isRegister }"
            :aria-pressed="isRegister"
            @click="setMode('register')"
          >
            Créer un compte
          </button>
        </div>
        <p v-if="signupClosed" class="note">{{ SIGNUP_CLOSED }}</p>

        <form class="m-intro" :style="{ '--d': 3 }" novalidate @submit.prevent="onSubmit">
          <div class="field">
            <label for="email">Adresse e-mail</label>
            <input
              id="email"
              v-model="email"
              type="email"
              name="email"
              autocomplete="email"
              required
              :disabled="loading"
            />
          </div>
          <div class="field">
            <label for="password">Mot de passe</label>
            <input
              id="password"
              v-model="password"
              type="password"
              name="password"
              :autocomplete="isRegister ? 'new-password' : 'current-password'"
              required
              :minlength="isRegister ? MIN_PASSWORD_LENGTH : undefined"
              :aria-describedby="isRegister ? 'password-hint' : undefined"
              :disabled="loading"
            />
            <p v-if="isRegister" id="password-hint" class="hint">
              {{ MIN_PASSWORD_LENGTH }} caractères minimum.
            </p>
          </div>
          <div v-if="isRegister" class="field">
            <label for="confirmation">Confirmer le mot de passe</label>
            <input
              id="confirmation"
              v-model="confirmation"
              type="password"
              name="confirmation"
              autocomplete="new-password"
              required
              :disabled="loading"
            />
          </div>

          <div class="alert-area" role="alert">
            <p v-if="error" class="error">{{ error }}</p>
            <p v-else-if="notice" class="notice">{{ notice }}</p>
          </div>

          <button class="btn btn-dark submit" type="submit" :disabled="loading">
            {{ loading ? 'Veuillez patienter…' : isRegister ? 'Créer mon compte' : 'Se connecter' }}
            <PixelIcon v-if="!loading" name="arrow" />
          </button>
        </form>

        <footer class="foot m-intro" :style="{ '--d': 4 }">
          <NuxtLink to="/">← Retour à l'accueil</NuxtLink>
        </footer>
      </div>
    </section>
  </main>
</template>

<style scoped>
.auth {
  display: flex;
  min-height: 100vh;
  min-height: 100dvh;
}
.visual {
  position: relative;
  flex: 0 0 56%;
  display: flex;
  background-color: var(--prussian);
  color: var(--paper);
  overflow: hidden;
}
.visual::after {
  content: '';
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 1px;
  background: var(--line-light);
}
.visual-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: 30% center;
}
.visual-shade {
  position: absolute;
  inset: 0;
  background: rgba(27, 58, 140, 0.3);
}
.visual-content {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  justify-content: space-between;
  gap: 32px;
  padding: 40px;
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  align-self: flex-start;
  text-decoration: none;
  font-family: var(--font-pixel);
  font-size: 22px;
  color: var(--paper);
}
.headline {
  font-family: var(--font-pixel);
  font-size: clamp(48px, 6vw, 88px);
  line-height: 1;
  color: var(--paper);
}
.tagline {
  max-width: 36ch;
  margin-top: 16px;
  font-family: var(--font-sans);
  font-size: 17px;
  line-height: 1.45;
}
.board {
  display: inline-flex;
  margin-top: 32px;
  padding: 0;
  list-style: none;
  border: 1px solid var(--line-light);
  background: rgba(11, 22, 64, 0.55);
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.board li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
}
.board li + li {
  border-left: 1px solid var(--line-light);
}
.board-lamp {
  width: 8px;
  height: 8px;
  background: var(--signal);
}
.panel {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  background: var(--paper);
  color: var(--navy-ink);
}
.column {
  width: min(100% - 48px, 400px);
  padding: 32px 0;
}
.kicker {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 20px;
}
.kicker-text {
  color: var(--prussian);
  opacity: 0.8;
}
.lamp {
  width: 10px;
  height: 10px;
  border: 1px solid var(--prussian);
  background: transparent;
}
.lamp-idle {
  opacity: 0.4;
}
.lamp-busy {
  border-color: var(--signal);
  background: var(--signal);
  animation: lamp-blink 1s steps(2) infinite;
}
.lamp-error {
  border-color: var(--signal);
  background: var(--signal);
}
.lamp-notice {
  background: var(--prussian);
}
@keyframes lamp-blink {
  50% {
    opacity: 0.15;
  }
}
h1 {
  font-size: clamp(40px, 5vw, 56px);
  margin-bottom: 24px;
  color: var(--prussian);
}
.tabs {
  position: relative;
  display: grid;
  grid-template-columns: 1fr 1fr;
  margin-bottom: 24px;
  border: 1px solid var(--prussian);
}
.tabs::before {
  content: '';
  position: absolute;
  inset: 0 50% 0 0;
  background: var(--navy-ink);
  transition: transform 220ms;
}
.tabs.is-register::before {
  transform: translateX(100%);
}
.tab {
  position: relative;
  font-family: var(--font-mono);
  font-weight: 500;
  font-size: 13px;
  padding: 10px 12px;
  background: transparent;
  color: var(--navy-ink);
  border: 0;
  border-radius: 0;
  cursor: pointer;
}
.tab.active {
  color: var(--paper);
}
.note,
.hint {
  font-size: 13px;
  color: var(--prussian);
  opacity: 0.85;
}
.note {
  margin-bottom: 16px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 16px;
}
label {
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
input {
  font-family: var(--font-sans);
  font-size: 16px;
  padding: 12px 14px;
  color: var(--navy-ink);
  background: #fff;
  border: 1px solid rgba(27, 58, 140, 0.35);
  border-radius: 0;
}
input:focus,
input:focus-visible {
  border-color: var(--prussian);
  outline: 2px solid var(--signal);
  outline-offset: 2px;
}
input:disabled {
  opacity: 0.6;
}
.alert-area {
  min-height: 24px;
  margin-bottom: 12px;
}
.error,
.notice {
  padding-left: 10px;
  font-size: 14px;
  font-weight: 500;
}
.error {
  color: #a8340f;
  border-left: 2px solid #a8340f;
}
.notice {
  color: var(--prussian);
  border-left: 2px solid var(--prussian);
}
.submit {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 100%;
  padding: 15px 14px;
}
.submit:disabled {
  opacity: 0.6;
  cursor: progress;
}
.foot {
  margin-top: 28px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}
.foot a {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--navy-ink);
  text-decoration: none;
}
.foot a:hover {
  text-decoration: underline;
}
@media (prefers-reduced-motion: reduce) {
  .lamp-busy {
    animation: none;
  }
  .tabs::before {
    transition: none;
  }
}
@media (max-width: 820px) {
  .auth {
    flex-direction: column;
  }
  .visual {
    flex: none;
    min-height: 240px;
  }
  .visual::after {
    display: none;
  }
  .visual-content {
    padding: 24px 20px;
  }
  .headline {
    font-size: clamp(36px, 10vw, 52px);
  }
  .tagline,
  .board {
    display: none;
  }
  .panel {
    align-items: flex-start;
    padding: 32px 20px 48px;
  }
  .column {
    width: 100%;
    padding: 0;
  }
}
</style>
