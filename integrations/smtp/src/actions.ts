import type { Context } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import nodemailer from "nodemailer"
import {
  extractSmtpSenderAddress,
  LOCAL_SUBMIT_PORT,
  parseSmtpSubmitConfig,
  resolveLocalSubmitHost,
} from "./lib/submit-config"
import type { SmtpAuthValue, SmtpOutboundMail } from "./schema"

const createTransport = (auth: SmtpAuthValue, localHost: string | null) => {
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

/**
 * Pins MAIL FROM to the same address the local-submit gate allow-listed, so an
 * envelope cannot be spoofed past the gate by a crafted display name. `to` is
 * set explicitly because nodemailer clears recipients once `envelope` is given.
 */
const resolveLocalEnvelope = (
  from: string,
  to: string,
): { from: string; to: string } => {
  const address = extractSmtpSenderAddress(from)
  if (!address) {
    throw new Error("Local SMTP submit needs a valid sender address")
  }
  return { from: address, to }
}

export const sendMail = async (
  props: SmtpOutboundMail & { ctx: Context<SmtpAuthValue> },
): Promise<{ messageId: string }> => {
  const { ctx, ...mail } = props
  const localHost = resolveLocalSubmitHost(
    parseSmtpSubmitConfig({
      SMTP_SUBMIT_HOST: process.env.SMTP_SUBMIT_HOST,
      SMTP_SUBMIT_DOMAINS: process.env.SMTP_SUBMIT_DOMAINS,
    }),
    mail.from,
  )
  const localEnvelope = localHost
    ? resolveLocalEnvelope(mail.from, mail.to)
    : null
  const transporter = createTransport(ctx.auth, localHost)

  const info = await transporter.sendMail({
    from: mail.from,
    to: mail.to,
    subject: mail.subject,
    html: mail.html,
    ...(mail.text ? { text: mail.text } : {}),
    ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo } : {}),
    ...(mail.references ? { references: mail.references } : {}),
    ...(localEnvelope ? { envelope: localEnvelope } : {}),
  })
  return {
    messageId: info.messageId || `<${createId()}@chatbotx.local>`,
  }
}
