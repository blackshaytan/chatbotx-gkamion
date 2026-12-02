import type { Context } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import nodemailer from "nodemailer"
import {
  LOCAL_SUBMIT_PORT,
  parseSmtpSubmitConfig,
  resolveLocalSubmitHost,
} from "./lib/submit-config"
import type { SmtpAuthValue, SmtpOutboundMail } from "./schema"

const createTransport = (auth: SmtpAuthValue, from: string) => {
  const localHost = resolveLocalSubmitHost(
    parseSmtpSubmitConfig(process.env),
    from,
  )
  if (localHost) {
    // Loopback hop: Exim's certificate names mail.gkamion.ru, not 127.0.0.1.
    return nodemailer.createTransport({
      host: localHost,
      port: LOCAL_SUBMIT_PORT,
      secure: false,
      ignoreTLS: true,
    })
  }
  return nodemailer.createTransport({
    host: auth.host,
    port: auth.port,
    secure: auth.port === 465,
    auth: { user: auth.username, pass: auth.password },
  })
}

export const sendMail = async (
  props: SmtpOutboundMail & { ctx: Context<SmtpAuthValue> },
): Promise<{ messageId: string }> => {
  const { ctx, ...mail } = props
  const transporter = createTransport(ctx.auth, mail.from)

  const info = await transporter.sendMail({
    from: mail.from,
    to: mail.to,
    subject: mail.subject,
    html: mail.html,
    ...(mail.text ? { text: mail.text } : {}),
    ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo } : {}),
    ...(mail.references ? { references: mail.references } : {}),
  })
  return {
    messageId: info.messageId || `<${createId()}@chatbotx.local>`,
  }
}
