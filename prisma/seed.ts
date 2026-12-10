/**
 * Seeds pack sections, packs and question templates from content/ (PLAN.md §6).
 * Idempotent: sections/packs are upserted; questions are matched by their English text and only missing ones are added
 * (edits to existing questions happen in the dashboard, not here).
 * Run: pnpm db:seed
 *
 * Content sync (dev / staging only, refused in production): `pnpm db:seed:sync` also rewrites text, options, tone and
 * flags of questions matched by English text, and deactivates questions of a pack that are no longer in its file
 * (questions added in the dashboard on that DB are deactivated too — use it only while content lives in content/).
 */
import 'dotenv/config';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { z } from 'zod';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { hashPassword } from '../src/admin/core/password.js';

const SYNC = process.argv.includes('--sync-content');
if (SYNC && process.env.NODE_ENV === 'production') throw new Error('--sync-content is not allowed in production');

const i18n = z.record(z.string(), z.string());

const optionSchema = z.object({
  key: z.string(),
  emoji: z.string().optional(),
  label: i18n,
});

const questionSchema = z.object({
  type: z.enum([
    'PICK_ONE',
    'PICK_MANY',
    'YES_NO',
    'OPTIONS',
    'WOULD_YOU_RATHER',
    'DUEL_1V1',
    'TEAM_2V2',
    'PREDICT',
    'TEAMS',
    'ROLE',
    /** "Napiši odgovor" (PLAN §3.14): no options, everyone writes a short answer. Not allowed in QUICK packs. */
    'WRITE',
  ]),
  text: i18n,
  options: z.array(optionSchema).optional(),
  isAnonymous: z.boolean().default(false),
  allowSelf: z.boolean().default(true),
  minMembers: z.number().int().min(2).default(3),
  ageRating: z.enum(['ALL', 'AGE_16', 'AGE_18']).default('ALL'),
  /** MILD = kind / neutral, NORMAL = teasing, SPICY = roast (PLAN §5.4); the group's tone filters the daily pool by it. */
  tone: z.enum(['MILD', 'NORMAL', 'SPICY']).default('NORMAL'),
  tags: z.array(z.string()).default([]),
  /** Pick weight; default by type (see defaultWeight). */
  weight: z.number().positive().optional(),
});

/**
 * "Who's most likely to…" (pick a member) is the heart of the game, so member-picking types come up
 * more often than opinion questions (PLAN §1, §5.1).
 */
function defaultWeight(type: z.infer<typeof questionSchema>['type']): number {
  if (type === 'PICK_ONE' || type === 'PICK_MANY' || type === 'ROLE') return 3;
  if (type === 'DUEL_1V1' || type === 'TEAM_2V2' || type === 'PREDICT') return 2;
  return 1;
}

const packSchema = z.object({
  slug: z.string(),
  isSystem: z.boolean().default(false),
  section: z.string().nullable(),
  emoji: z.string().optional(),
  color: z.array(z.string()).optional(),
  priceCoins: z.number().int(),
  iapProductId: z.string().optional(),
  /** Ignored for QUICK packs (they have no daily purchases). */
  questionsPerPurchase: z.number().int().default(20),
  /** DAILY (default) = daily slot pack; QUICK = quick game "Party" pack (PLAN §3.7). */
  mode: z.enum(['DAILY', 'QUICK']).default('DAILY'),
  dailyQuota: z.number().int().min(1).default(1),
  ageRating: z.enum(['ALL', 'AGE_16', 'AGE_18']).default('ALL'),
  minMembers: z.number().int().default(3),
  isNew: z.boolean().default(false),
  name: i18n,
  subtitle: i18n.optional(),
  description: i18n.optional(),
  examples: z.record(z.string(), z.array(z.string())).optional(),
  questions: z.array(questionSchema).min(1),
});

const sectionSchema = z.array(
  z.object({ key: z.string(), emoji: z.string().optional(), order: z.number().int(), name: i18n }),
);

const contentDir = join(import.meta.dirname, '..', 'content');
const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL ?? '' }),
});

async function main() {
  const sections = sectionSchema.parse(
    JSON.parse(readFileSync(join(contentDir, 'sections.json'), 'utf8')),
  );
  const sectionIds = new Map<string, string>();
  for (const s of sections) {
    const row = await prisma.packSection.upsert({
      where: { key: s.key },
      create: { key: s.key, emoji: s.emoji, order: s.order, name: s.name },
      update: { emoji: s.emoji, order: s.order, name: s.name },
    });
    sectionIds.set(s.key, row.id);
  }
  console.log(`sections: ${sections.length}`);

  const packFiles = readdirSync(join(contentDir, 'packs')).filter((f) => f.endsWith('.json'));
  for (const [index, file] of packFiles.entries()) {
    const pack = packSchema.parse(
      JSON.parse(readFileSync(join(contentDir, 'packs', file), 'utf8')),
    );
    const withOptions = pack.questions.find((q) => q.type === 'WRITE' && q.options?.length);
    if (withOptions) throw new Error(`${file}: WRITE question "${withOptions.text.en}" must not have options`);
    if (pack.mode === 'QUICK' && pack.questions.some((q) => q.type === 'WRITE')) {
      throw new Error(`${file}: WRITE questions are not allowed in a QUICK pack`);
    }
    const sectionId = pack.section ? sectionIds.get(pack.section) : undefined;
    if (pack.section && !sectionId) throw new Error(`${file}: unknown section "${pack.section}"`);

    const data = {
      sectionId: sectionId ?? null,
      name: pack.name,
      subtitle: pack.subtitle,
      description: pack.description,
      examples: pack.examples,
      emoji: pack.emoji,
      color: pack.color,
      priceCoins: pack.priceCoins,
      iapProductId: pack.iapProductId,
      questionsPerPurchase: pack.questionsPerPurchase,
      mode: pack.mode,
      dailyQuota: pack.dailyQuota,
      ageRating: pack.ageRating,
      minMembers: pack.minMembers,
      isSystem: pack.isSystem,
      isNew: pack.isNew,
      order: index,
    };
    const row = await prisma.pack.upsert({
      where: { slug: pack.slug },
      create: { slug: pack.slug, ...data },
      update: data,
    });

    const present = await prisma.questionTemplate.findMany({ where: { packId: row.id }, select: { id: true, text: true, weight: true } });
    const known = new Set(present.map((t) => (t.text as Record<string, string>).en));
    // Keep weights in sync with the content files (texts/options of existing questions are edited in the dashboard).
    let reweighted = 0;
    for (const q of pack.questions) {
      const t = present.find((x) => (x.text as Record<string, string>).en === q.text.en);
      const weight = q.weight ?? defaultWeight(q.type);
      if (t && t.weight !== weight) {
        await prisma.questionTemplate.update({ where: { id: t.id }, data: { weight } });
        reweighted++;
      }
    }
    if (reweighted) console.log(`pack ${pack.slug}: ${reweighted} weights updated`);
    if (SYNC) {
      const inFile = new Set(pack.questions.map((q) => q.text.en));
      let synced = 0;
      for (const q of pack.questions) {
        const t = present.find((x) => (x.text as Record<string, string>).en === q.text.en);
        if (!t) continue;
        await prisma.questionTemplate.update({
          where: { id: t.id },
          data: {
            type: q.type,
            text: q.text,
            options: q.options,
            isAnonymous: q.isAnonymous,
            allowSelf: q.allowSelf,
            minMembers: q.type === 'TEAM_2V2' || q.type === 'TEAMS' ? Math.max(4, q.minMembers) : q.minMembers,
            ageRating: q.ageRating,
            tone: q.tone,
            tags: q.tags,
            isActive: true,
          },
        });
        synced++;
      }
      const stale = present.filter((t) => !inFile.has((t.text as Record<string, string>).en)).map((t) => t.id);
      const off = stale.length
        ? await prisma.questionTemplate.updateMany({ where: { id: { in: stale }, isActive: true }, data: { isActive: false } })
        : { count: 0 };
      console.log(`pack ${pack.slug}: synced ${synced}, deactivated ${off.count}`);
    }
    const missing = pack.questions.filter((q) => !known.has(q.text.en));
    if (missing.length === 0) {
      console.log(`pack ${pack.slug}: up to date (${present.length} questions)`);
      continue;
    }
    await prisma.questionTemplate.createMany({
      data: missing.map((q) => ({
        packId: row.id,
        type: q.type,
        text: q.text,
        options: q.options,
        isAnonymous: q.isAnonymous,
        allowSelf: q.allowSelf,
        minMembers: q.type === 'TEAM_2V2' || q.type === 'TEAMS' ? Math.max(4, q.minMembers) : q.minMembers,
        ageRating: q.ageRating,
        tone: q.tone,
        tags: q.tags,
        weight: q.weight ?? defaultWeight(q.type),
      })),
    });
    console.log(`pack ${pack.slug}: ${missing.length} questions added (${present.length + missing.length} total)`);
  }
}

const photoPromptSchema = z.array(
  z.object({
    key: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'kebab-case key'),
    text: i18n.refine((t) => !!t.en, 'missing "en" text'),
  }),
);

/**
 * Photo challenge prompts (PLAN §3.13) from content/photo-prompts.json: [{ "key": "kebab-case-key", "text": { en, bs } }].
 * Upserted by key (text follows the file, the prompt is active again); prompts no longer in the file are deactivated,
 * never deleted — past challenges keep their own snapshot of the text.
 */
async function seedPhotoPrompts() {
  const file = join(contentDir, 'photo-prompts.json');
  if (!existsSync(file)) {
    console.warn('photo prompts: content/photo-prompts.json not found — skipped');
    return;
  }
  const prompts = photoPromptSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  const keys = prompts.map((p) => p.key);
  const duplicate = keys.find((k, i) => keys.indexOf(k) !== i);
  if (duplicate) throw new Error(`photo-prompts.json: duplicate key "${duplicate}"`);
  for (const p of prompts) {
    await prisma.photoPrompt.upsert({
      where: { key: p.key },
      create: { key: p.key, text: p.text },
      update: { text: p.text, isActive: true },
    });
  }
  const off = await prisma.photoPrompt.updateMany({ where: { key: { notIn: keys }, isActive: true }, data: { isActive: false } });
  console.log(`photo prompts: ${prompts.length} active, ${off.count} deactivated`);
}

/** First dashboard OWNER from ADMIN_BOOTSTRAP_EMAIL / ADMIN_BOOTSTRAP_PASSWORD — only while no admin exists. */
async function seedBootstrapAdmin() {
  const email = process.env.ADMIN_BOOTSTRAP_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_BOOTSTRAP_PASSWORD;
  if (!email || !password) return;
  if ((await prisma.adminUser.count()) > 0) return;
  await prisma.adminUser.create({ data: { email, role: 'OWNER', passwordHash: await hashPassword(password) } });
  console.log(`bootstrap admin: ${email} (OWNER) — change the password and turn on 2FA`);
}

/** Test promo codes for local/test builds only (never seeded in production). */
async function seedDevPromoCodes() {
  if (process.env.NODE_ENV === 'production') return;
  const codes = [
    { code: 'SPILLIT-COINS', coins: 10_000, premium: false, maxUses: 10_000 },
    { code: 'SPILLIT-PREMIUM', coins: null, premium: true, maxUses: 1_000 },
  ];
  for (const c of codes) {
    await prisma.promoCode.upsert({ where: { code: c.code }, create: c, update: {} });
  }
  console.log(`dev promo codes: ${codes.map((c) => c.code).join(', ')}`);
}

try {
  await main();
  await seedPhotoPrompts();
  await seedDevPromoCodes();
  await seedBootstrapAdmin();
} finally {
  await prisma.$disconnect();
}
