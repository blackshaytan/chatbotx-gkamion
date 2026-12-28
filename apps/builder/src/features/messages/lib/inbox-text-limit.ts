import {
  countMessageCharacters,
  resolveSendTextLengthLimits,
} from "@chatbotx.io/flow-config"

export const inboxTextLimitForChannel = (
  channel: string | null | undefined,
): number => resolveSendTextLengthLimits({ channel }).text

export const countInboxTextCharacters = (
  text: string | null | undefined,
): number => countMessageCharacters((text ?? "").trim())

export const isInboxTextOverChannelLimit = ({
  channel,
  text,
}: {
  channel: string | null | undefined
  text: string | null | undefined
}): boolean =>
  countInboxTextCharacters(text) > inboxTextLimitForChannel(channel)
