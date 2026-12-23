import type { MessageKey } from './i18n'
import type { ReplyNotice } from './ipc'

/** Étape 608 : la phrase de chaque avertissement — la même au Chat, dans le widget et sur le téléphone. */
export const REPLY_NOTICE_TEXT: Record<ReplyNotice, MessageKey> = {
  cut: 'chat.notice.cut',
  forgot: 'chat.notice.forgot'
}
