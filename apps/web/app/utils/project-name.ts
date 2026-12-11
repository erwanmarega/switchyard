export const PROJECT_NAME_MAX = 100

/** Client-side check mirroring the API rule (1..100 characters once trimmed). */
export function projectNameError(raw: string): string | null {
  const name = raw.trim()
  if (name.length === 0) return 'Donne un nom à ton projet.'
  if (name.length > PROJECT_NAME_MAX) {
    return `Le nom ne peut pas dépasser ${PROJECT_NAME_MAX} caractères.`
  }
  return null
}

export const NAME_TAKEN_MESSAGE = 'Un projet porte déjà ce nom.'
