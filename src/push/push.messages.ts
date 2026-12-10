import type { Locale } from '../common/i18n.js';

/**
 * Push texts per locale (PLAN §8). The backend sends pushes, so their copy lives here, not in the apps.
 * Placeholders: {group} {name} {count} {text}.
 */
export type PushKind =
  | 'questionsWaiting'
  | 'joinRequest'
  | 'nudge'
  | 'reminder'
  | 'streakWarning'
  | 'chatMessage'
  | 'packUnlocked'
  | 'customQuestion'
  | 'aiQuestions'
  | 'referralReward'
  | 'recapReady'
  | 'yearRecap'
  | 'awardsReady'
  | 'photoChallenge'
  | 'photoWinner'
  | 'supportReply'
  | 'broadcast'
  | 'quickGame';

interface PushText {
  title: string;
  body: string;
}

const MESSAGES: Record<PushKind, Record<Locale, { one: PushText; many?: PushText }>> = {
  questionsWaiting: {
    en: {
      one: { title: '{group}', body: '🔔 A new question is waiting for {group}' },
      many: { title: '{group}', body: '🔔 {count} new questions are waiting for {group}' },
    },
    bs: {
      one: { title: '{group}', body: '🔔 Novo pitanje čeka ekipu {group}' },
      many: { title: '{group}', body: '🔔 {count} nova pitanja čekaju ekipu {group}' },
    },
  },
  joinRequest: {
    en: { one: { title: '{group}', body: '{name} wants to join {group}' } },
    bs: { one: { title: '{group}', body: '{name} želi u grupu {group}' } },
  },
  nudge: {
    en: { one: { title: '{group}', body: '{name} is nudging you to answer 👉' } },
    bs: { one: { title: '{group}', body: '{name} te gura da odgovoriš 👉' } },
  },
  reminder: {
    en: { one: { title: '{group}', body: 'The crew is waiting for your vote in {group} 👀' } },
    bs: { one: { title: '{group}', body: 'Ekipa čeka tvoj glas u grupi {group} 👀' } },
  },
  streakWarning: {
    en: { one: { title: '{group}', body: 'Your {count}-day streak ends soon 🔥 Vote to keep it!' } },
    bs: { one: { title: '{group}', body: 'Tvoj streak od {count} dana uskoro ističe 🔥 Glasaj da ga zadržiš!' } },
  },
  chatMessage: {
    en: { one: { title: '{group}', body: '{name}: {text}' } },
    bs: { one: { title: '{group}', body: '{name}: {text}' } },
  },
  packUnlocked: {
    en: { one: { title: '{group}', body: '{name} unlocked {text} for the group 🎁' } },
    bs: { one: { title: '{group}', body: '{name} je otključao/la {text} za grupu 🎁' } },
  },
  customQuestion: {
    en: { one: { title: '{group}', body: '{name} is asking the group something 🤔' } },
    bs: { one: { title: '{group}', body: '{name} pita grupu nešto 🤔' } },
  },
  aiQuestions: {
    en: { one: { title: '{group}', body: 'New questions written just for your crew ✨' } },
    bs: { one: { title: '{group}', body: 'Stigla su pitanja napisana baš za vašu ekipu ✨' } },
  },
  supportReply: {
    en: { one: { title: 'Spillit support', body: 'Support replied to your ticket 💬' } },
    bs: { one: { title: 'Spillit podrška', body: 'Podrška ti je odgovorila 💬' } },
  },
  /** Dashboard broadcast: title/body come from the admin ({group} = title, {text} = body). */
  broadcast: {
    en: { one: { title: '{group}', body: '{text}' } },
    bs: { one: { title: '{group}', body: '{text}' } },
  },
  recapReady: {
    en: { one: { title: '{group}', body: 'Your monthly recap for {group} is ready 🎉' } },
    bs: { one: { title: '{group}', body: 'Mjesečni recap ekipe {group} je spreman 🎉' } },
  },
  /** Year in review (PLAN §3.16): {count} = the year. */
  yearRecap: {
    en: { one: { title: '{group}', body: 'Your {count} in review for {group} is ready ✨' } },
    bs: { one: { title: '{group}', body: 'Vaša {count}. godina u pregledu je spremna — {group} ✨' } },
  },
  /** Photo challenge (PLAN §3.13): {text} = the prompt, in the recipient's language (`textByLocale`). */
  photoChallenge: {
    en: { one: { title: '{group}', body: '📸 Photo challenge in {group}: {text}' } },
    bs: { one: { title: '{group}', body: '📸 Foto izazov u grupi {group}: {text}' } },
  },
  photoWinner: {
    en: { one: { title: '{group}', body: '🏆 {name} won the photo challenge in {group}' } },
    bs: { one: { title: '{group}', body: '🏆 {name} je pobijedio/la u foto izazovu grupe {group}' } },
  },
  awardsReady: {
    en: { one: { title: '{group}', body: "🏆 This week's awards are in for {group}" } },
    bs: { one: { title: '{group}', body: '🏆 Nagrade sedmice su stigle u {group}' } },
  },
  quickGame: {
    en: { one: { title: '{group}', body: '{name} starts a quick game in {group} 🎮' } },
    bs: { one: { title: '{group}', body: '{name} pokreće brzu igru u grupi {group} 🎮' } },
  },
  referralReward: {
    en: { one: { title: 'Spillit', body: 'Your friend just voted for the first time — +{count} coins for you 🪙' } },
    bs: { one: { title: 'Spillit', body: 'Tvoj prijatelj je prvi put glasao — +{count} coina za tebe 🪙' } },
  },
};

export function renderPush(
  kind: PushKind,
  locale: Locale,
  /** `textByLocale` (optional): {text} per recipient language; falls back to `text`. */
  vars: { group?: string; name?: string; count?: number; text?: string; textByLocale?: Record<string, string> },
): PushText {
  const entry = MESSAGES[kind][locale] ?? MESSAGES[kind].en;
  const text = (vars.count ?? 1) > 1 && entry.many ? entry.many : entry.one;
  const fill = (s: string) =>
    s
      .replaceAll('{group}', vars.group ?? '')
      .replaceAll('{name}', vars.name ?? '')
      .replaceAll('{count}', String(vars.count ?? 1))
      .replaceAll('{text}', vars.textByLocale?.[locale] ?? vars.text ?? '');
  return { title: fill(text.title), body: fill(text.body) };
}
