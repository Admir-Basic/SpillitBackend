import { z } from 'zod';

/**
 * Public runtime config (GET /v1/config). Clients must read prices, rewards and limits
 * from here — never hardcode them (CLAUDE.md). Values are defaults merged with AppConfig rows.
 */
export const AppConfigResponse = z
  .object({
    minAppVersion: z.object({ ios: z.string(), android: z.string() }),
    languages: z.array(z.string()),
    rewards: z.object({
      firstAnswerOfDay: z.number().int(),
      answer: z.number().int(),
      rewardedAd: z.number().int(),
      rewardedAdPerDay: z.number().int(),
      referral: z.number().int(),
      referralPerMonth: z.number().int(),
      streak7: z.number().int(),
      streak30: z.number().int(),
      /** "Pogodi ishod" (PLAN §3.9): coins for a correct prediction, paid when the question closes. */
      predictionHit: z.number().int(),
      /** Photo challenge (PLAN §3.13): coins for the winning photo. */
      photoWin: z.number().int(),
    }),
    prices: z.object({
      customQuestion: z.number().int(),
      packUnlockDefault: z.number().int(),
      streakSave: z.number().int(),
      /** AI questions about the group (PLAN §3.15): coins for one batch. */
      aiQuestions: z.number().int(),
    }),
    limits: z.object({
      minActiveMembers: z.number().int(),
      maxMembers: z.number().int(),
      groupNameMaxLength: z.number().int(),
      customQuestionMaxLength: z.number().int(),
      dailyTimeChangeCooldownDays: z.number().int(),
      referralsForPremium: z.number().int(),
      anonymousResultsMinVotes: z.number().int(),
      /** "You haven't voted" reminder, hours after the question of the day arrived. */
      reminderAfterHours: z.number().int(),
      /** "Streak ends soon" warning, hours before the question of the day closes. */
      streakWarningHours: z.number().int(),
      /** Streak warnings only for streaks at least this long. */
      streakWarningMinDays: z.number().int(),
      /** Free questions of the day per group from the base pack (picked from the larger daily pool); then the DAILY slot is EXHAUSTED. */
      dailyPackQuestions: z.number().int(),
      /** A lost streak can be bought back for this many hours after it was reset. */
      streakSaveHours: z.number().int(),
      /** Referral counts only for accounts younger than this (days). */
      referralWindowDays: z.number().int(),
      /** Own questions per member per day. */
      customQuestionsPerDay: z.number().int(),
      /** Quick game (PLAN §3.7): answers per user per local day that still earn the +1 coin; over the cap → 0. */
      quickCoinAnswersPerDay: z.number().int(),
      /** Quick game guests (PLAN §3.12): browser players per game who are not group members. */
      quickMaxGuests: z.number().int(),
      /** Written answers (PLAN §3.14): max characters of one answer. */
      writeAnswerMaxLength: z.number().int(),
      /** AI questions (PLAN §3.15): questions per batch. */
      aiQuestionsPerBatch: z.number().int(),
      /** AI questions: batches per group per rolling 7 days. */
      aiGenerationsPerWeek: z.number().int(),
      /** Weekly awards (PLAN §3.10): generated on Sunday from this group-local hour (0–23). */
      weeklyAwardsHour: z.number().int(),
      /** Photo challenge (PLAN §3.13): ISO weekday (1 = Mon … 7 = Sun) it arrives on; WEEKDAYS groups get it on Friday when this is 6 or 7. */
      photoChallengeWeekday: z.number().int(),
      /** Photo challenge: photos (files) are deleted this many days after the challenge closed. */
      photoRetentionDays: z.number().int(),
    }),
    premium: z.object({
      /** Premium profile: coins from answers × this. */
      answerCoinMultiplier: z.number().int(),
      /** Premium profile: free streak saves per calendar month. */
      freeStreakSavesPerMonth: z.number().int(),
      /** Premium group: extra questions per day (from the base pool, not counted in dailyPackQuestions). */
      groupBonusQuestions: z.number().int(),
    }),
    /** In-app products (RevenueCat / store product ids). Prices come from the store, never from here. */
    store: z.object({
      coinProducts: z.array(z.object({ productId: z.string(), coins: z.number().int(), badge: z.string().nullable() })),
      premiumProfileProductId: z.string(),
      premiumGroupProductId: z.string(),
    }),
    ads: z.object({
      interstitialEnabled: z.boolean(),
      interstitialFrequency: z.number().int(),
    }),
    features: z.record(z.string(), z.boolean()),
  })
  .meta({ id: 'AppConfig' });

export type AppConfigResponse = z.infer<typeof AppConfigResponse>;

export const APP_CONFIG_DEFAULTS: AppConfigResponse = {
  minAppVersion: { ios: '1.0.0', android: '1.0.0' },
  languages: ['en', 'bs'],
  rewards: {
    firstAnswerOfDay: 5,
    answer: 1,
    rewardedAd: 100,
    rewardedAdPerDay: 2,
    referral: 250,
    referralPerMonth: 20,
    streak7: 50,
    streak30: 300,
    predictionHit: 2,
    photoWin: 20,
  },
  prices: {
    customQuestion: 300,
    packUnlockDefault: 5000,
    streakSave: 200,
    aiQuestions: 500,
  },
  limits: {
    minActiveMembers: 3,
    maxMembers: 30,
    groupNameMaxLength: 30,
    customQuestionMaxLength: 120,
    dailyTimeChangeCooldownDays: 7,
    referralsForPremium: 6,
    anonymousResultsMinVotes: 3,
    reminderAfterHours: 4,
    streakWarningHours: 2,
    streakWarningMinDays: 3,
    dailyPackQuestions: 60,
    streakSaveHours: 24,
    referralWindowDays: 7,
    customQuestionsPerDay: 5,
    quickCoinAnswersPerDay: 15,
    quickMaxGuests: 10,
    writeAnswerMaxLength: 140,
    aiQuestionsPerBatch: 5,
    aiGenerationsPerWeek: 2,
    weeklyAwardsHour: 18,
    photoChallengeWeekday: 6,
    photoRetentionDays: 90,
  },
  ads: {
    interstitialEnabled: false,
    interstitialFrequency: 3,
  },
  premium: {
    answerCoinMultiplier: 2,
    freeStreakSavesPerMonth: 1,
    groupBonusQuestions: 1,
  },
  store: {
    coinProducts: [
      { productId: 'coins_1000', coins: 1000, badge: null },
      { productId: 'coins_5500', coins: 5500, badge: 'bestForPacks' },
      { productId: 'coins_12000', coins: 12000, badge: null },
      { productId: 'coins_30000', coins: 30000, badge: 'popular' },
      { productId: 'coins_65000', coins: 65000, badge: 'bestValue' },
    ],
    premiumProfileProductId: 'premium_profile',
    premiumGroupProductId: 'premium_group',
  },
  features: {
    widgets: true,
    recap: false,
    packs: true,
    customQuestions: true,
    streakSave: true,
    promoCodes: true,
    rewardedAds: true,
    iap: true,
    referrals: true,
    quickGame: true,
    predictions: true,
    weeklyAwards: true,
    memberCard: true,
    groupTone: true,
    hotSeat: true,
    quickGuests: true,
    photoChallenge: true,
    writeAnswers: true,
    aiQuestions: true,
    yearRecap: true,
    tvScreen: true,
    rivalries: true,
  },
};
