import type { SecretBox } from '../crypto/secrets.js'

/** Binds a sealed alert secret to its channel and owner. */
export const alertChannelAad = (channelId: string, userId: string) =>
  `alert-channel:${channelId}:user:${userId}`

export function sealAlertSecret(
  box: SecretBox,
  plaintext: string,
  channelId: string,
  userId: string,
): string {
  return box.seal(plaintext, alertChannelAad(channelId, userId))
}

/** Throws a generic error when the value was sealed for another channel or user. */
export function openAlertSecret(
  box: SecretBox,
  sealed: string,
  channelId: string,
  userId: string,
): string {
  return box.open(sealed, alertChannelAad(channelId, userId))
}
