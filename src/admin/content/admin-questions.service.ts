import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma, type QuestionTemplate } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../core/audit.service.js';
import { badRequest, conflict, notFound } from '../../common/errors.js';
import { pickText, SUPPORTED_LOCALES } from '../../common/i18n.js';
import { RenderError, renderQuestion, type RenderMember, type TemplateOption } from '../../questions/render.js';
import {
  cleanI18n,
  defaultWeight,
  NO_OPTIONS,
  QuestionImportRow,
  questionIssues,
  storedMinMembers,
  storedOptions,
  WRITE_IN_QUICK_PACK,
  type AdminI18nText,
  type AdminQuestionOption,
  type AdminQuestionType,
  type QuestionIssue,
} from './question-rules.js';
import { csvRows, ImportFormatError, jsonRows, questionsToCsv, questionsToJson, type ExportQuestion, type RawRow } from './question-io.js';
import { pick } from './admin-sections.service.js';
import type {
  AdminExportFile,
  AdminImportResult,
  AdminImportRowError,
  AdminQuestion,
  AdminQuestionPage,
  AdminQuestionPreview,
  BulkQuestionsRequest,
  BulkQuestionsResult,
  CreateQuestionRequest,
  DeleteQuestionResult,
  ImportQuestionsRequest,
  PreviewQuestionRequest,
  QuestionListQuery,
  QuestionSearchQuery,
  AdminQuestionSearchPage,
  UpdateQuestionRequest,
} from './admin-content.schemas.js';

const MAX_IMPORT_ROWS = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FAKE_MEMBERS = ['Amra', 'Belma', 'Dino', 'Emir', 'Hana', 'Kenan', 'Lejla', 'Mirza', 'Nina', 'Tarik', 'Una', 'Zlatan'];

/** Duplicate check key: English text, case/whitespace-insensitive. */
const textKey = (text: unknown) => pickText(text, 'en').trim().replace(/\s+/g, ' ').toLocaleLowerCase();

/** Template options → Json column (DbNull clears it). */
const jsonOptions = (options: TemplateOption[] | null) => (options ? (options as unknown as Prisma.InputJsonValue) : Prisma.DbNull);

/** 400 with the per-field problems of a template (dashboard shows them next to the fields). */
function invalid(issues: QuestionIssue[]): BadRequestException {
  return new BadRequestException({
    statusCode: 400,
    code: 'INVALID_CHOICE',
    message: issues.map((i) => `${i.path}: ${i.message}`).join('; '),
    issues,
  });
}

/** Questions of a pack (PLAN §5, §10.4): table, type-aware create/update, preview, bulk actions, CSV/JSON import/export. */
@Injectable()
export class AdminQuestionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(packId: string, query: QuestionListQuery): Promise<AdminQuestionPage> {
    await this.requirePack(packId);
    const rows = await this.prisma.questionTemplate.findMany({
      where: {
        packId,
        type: query.type,
        tone: query.tone,
        isActive: query.active === undefined ? undefined : query.active === 'true',
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const reports = await this.openReports(rows.map((r) => r.id));
    return this.paginate(rows.map((t) => this.dto(t, reports.get(t.id) ?? 0)), query);
  }

  /** All packs at once: text search (every translation), filters, the same sorting; each row names its pack. */
  async search(query: QuestionSearchQuery): Promise<AdminQuestionSearchPage> {
    const rows = await this.prisma.questionTemplate.findMany({
      where: {
        packId: query.packId,
        type: query.type,
        tone: query.tone,
        ageRating: query.ageRating,
        isActive: query.active === undefined ? undefined : query.active === 'true',
      },
      include: { pack: { select: { id: true, slug: true, name: true, emoji: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const reports = await this.openReports(rows.map((r) => r.id));
    const items = rows.map((t) => ({
      ...this.dto(t, reports.get(t.id) ?? 0),
      pack: { id: t.pack.id, slug: t.pack.slug, name: pickText(t.pack.name, 'en'), emoji: t.pack.emoji },
    }));
    return this.paginate(items, query);
  }

  /** Text search, reported filter, sort and page — shared by the per-pack list and the global search. */
  private paginate<T extends AdminQuestion>(all: T[], query: QuestionListQuery): { items: T[]; total: number; page: number; pageSize: number } {
    const q = query.q?.toLocaleLowerCase();
    let items = all
      .filter((t) => !q || Object.values(t.text).some((v) => v.toLocaleLowerCase().includes(q)))
      .filter((t) => query.reported === undefined || (query.reported === 'true') === t.openReports > 0);

    const rating = (t: AdminQuestion) => t.rating ?? -1;
    const sorters: Record<QuestionListQuery['sort'], ((a: AdminQuestion, b: AdminQuestion) => number) | null> = {
      createdAt: null,
      '-createdAt': () => 0,
      rating: (a, b) => rating(a) - rating(b),
      '-rating': (a, b) => rating(b) - rating(a),
      timesUsed: (a, b) => a.timesUsed - b.timesUsed,
      '-timesUsed': (a, b) => b.timesUsed - a.timesUsed,
      '-openReports': (a, b) => b.openReports - a.openReports,
    };
    if (query.sort === '-createdAt') items = items.reverse();
    else if (sorters[query.sort]) items = items.sort(sorters[query.sort]!);

    const start = (query.page - 1) * query.pageSize;
    return { items: items.slice(start, start + query.pageSize), total: items.length, page: query.page, pageSize: query.pageSize };
  }

  async get(id: string): Promise<AdminQuestion> {
    const t = await this.prisma.questionTemplate.findUnique({ where: { id } });
    if (!t) throw notFound('Question not found');
    return this.dto(t, (await this.openReports([id])).get(id) ?? 0);
  }

  async create(adminId: string, packId: string, input: CreateQuestionRequest): Promise<AdminQuestion> {
    const pack = await this.requirePack(packId);
    const issues = questionIssues(input);
    if (pack.mode === 'QUICK' && input.type === 'WRITE') issues.push(WRITE_IN_QUICK_PACK);
    if (issues.length) throw invalid(issues);
    await this.assertUniqueText(packId, input.text);
    const t = await this.prisma.$transaction(async (tx) => {
      const row = await tx.questionTemplate.create({ data: { packId, ...this.data(input) } });
      await this.audit.log(adminId, 'question.create', 'question', row.id, { packId, type: row.type, text: row.text }, tx);
      return row;
    });
    return this.dto(t, 0);
  }

  async update(adminId: string, id: string, input: UpdateQuestionRequest): Promise<AdminQuestion> {
    const before = await this.prisma.questionTemplate.findUnique({ where: { id } });
    if (!before) throw notFound('Question not found');
    const type = input.type ?? (before.type as AdminQuestionType);
    // Switching to a member-picking type drops the old options unless new ones are sent.
    const typeTakesOptions = !NO_OPTIONS.includes(type);
    const options =
      input.options !== undefined ? input.options : typeTakesOptions ? (before.options as AdminQuestionOption[] | null) : null;
    const merged = {
      type,
      text: input.text ?? (before.text as AdminI18nText),
      options,
      minMembers: input.minMembers ?? before.minMembers,
    };
    const issues = questionIssues(merged);
    if (type === 'WRITE' && (await this.requirePack(before.packId)).mode === 'QUICK') issues.push(WRITE_IN_QUICK_PACK);
    if (issues.length) throw invalid(issues);
    if (input.text) await this.assertUniqueText(before.packId, input.text, id);

    const t = await this.prisma.$transaction(async (tx) => {
      const row = await tx.questionTemplate.update({
        where: { id },
        data: {
          type,
          text: input.text ? cleanI18n(input.text) : undefined,
          options: jsonOptions(storedOptions(type, options)),
          isAnonymous: input.isAnonymous,
          allowSelf: input.allowSelf,
          minMembers: storedMinMembers(type, merged.minMembers),
          ageRating: input.ageRating,
          tone: input.tone,
          tags: input.tags,
          weight: input.weight === null ? defaultWeight(type) : (input.weight ?? undefined),
          isActive: input.isActive,
        },
      });
      await this.audit.log(adminId, 'question.update', 'question', id, { before: pick(before, input), after: input }, tx);
      return row;
    });
    return this.dto(t, (await this.openReports([id])).get(id) ?? 0);
  }

  /** Hard delete only if no group ever got it; otherwise deactivate (history keeps pointing at it). */
  async remove(adminId: string, id: string): Promise<DeleteQuestionResult> {
    const t = await this.prisma.questionTemplate.findUnique({ where: { id } });
    if (!t) throw notFound('Question not found');
    const used = await this.prisma.groupQuestion.count({ where: { templateId: id } });
    return this.prisma.$transaction(async (tx) => {
      if (used > 0) {
        await tx.questionTemplate.update({ where: { id }, data: { isActive: false } });
        await this.audit.log(adminId, 'question.deactivate', 'question', id, { used }, tx);
        return { result: 'DEACTIVATED' as const };
      }
      await tx.questionTemplate.delete({ where: { id } });
      await this.audit.log(adminId, 'question.delete', 'question', id, { packId: t.packId, text: t.text }, tx);
      return { result: 'DELETED' as const };
    });
  }

  async bulk(adminId: string, input: BulkQuestionsRequest): Promise<BulkQuestionsResult> {
    const ids = [...new Set(input.ids)];
    let data: Prisma.QuestionTemplateUncheckedUpdateManyInput;
    if (input.action === 'move') {
      if (!input.packId) throw badRequest('INVALID_CHOICE', 'move needs packId');
      const target = await this.requirePack(input.packId);
      if (target.mode === 'QUICK' && (await this.prisma.questionTemplate.count({ where: { id: { in: ids }, type: 'WRITE' } })) > 0) {
        throw invalid([WRITE_IN_QUICK_PACK]);
      }
      data = { packId: input.packId };
    } else {
      data = { isActive: input.action === 'activate' };
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const r = await tx.questionTemplate.updateMany({ where: { id: { in: ids } }, data });
      await this.audit.log(adminId, `question.bulk.${input.action}`, 'question', null, { ids, packId: input.packId, updated: r.count }, tx);
      return r.count;
    });
    return { updated };
  }

  /** Renders a (draft) template with made-up members, per locale — the dashboard's live preview. */
  preview(input: PreviewQuestionRequest): AdminQuestionPreview {
    const t = input.template;
    const issues = questionIssues(t);
    const needs = t.type === 'TEAMS' || t.type === 'TEAM_2V2' ? 4 : 2;
    const names = FAKE_MEMBERS.slice(0, Math.max(input.memberCount, needs, t.minMembers ?? 0));
    const members: RenderMember[] = names.map((nickname, i) => ({ userId: `member-${i + 1}`, nickname }));
    try {
      const rendered = renderQuestion({ type: t.type, text: t.text, options: storedOptions(t.type, t.options) }, members);
      const locales: NonNullable<AdminQuestionPreview['locales']> = {};
      for (const locale of SUPPORTED_LOCALES) {
        locales[locale] = {
          text: pickText(rendered.text, locale),
          options: rendered.options.map((o) => {
            if (o.kind === 'member') return { key: o.key, kind: o.kind, label: o.nickname, emoji: null };
            if (o.kind === 'team') return { key: o.key, kind: o.kind, label: o.members.map((m) => m.nickname).join(' & '), emoji: null };
            return { key: o.key, kind: o.kind, label: pickText(o.label, locale), emoji: o.emoji };
          }),
        };
      }
      return { issues, members: names, locales };
    } catch (err) {
      if (!(err instanceof RenderError)) throw err;
      return { issues: [...issues, { path: '', message: err.message }], members: names, locales: null };
    }
  }

  /**
   * Validates every row with the seed rules + type checks. Dry run → report only. Otherwise inserts the valid rows
   * (skipping English texts already in the pack) — but only when no row has errors (400 IMPORT_INVALID otherwise).
   */
  async import(adminId: string, packId: string, input: ImportQuestionsRequest): Promise<AdminImportResult> {
    const pack = await this.requirePack(packId);
    let rows: RawRow[];
    try {
      rows = input.format === 'csv' ? csvRows(input.content) : jsonRows(input.content);
    } catch (err) {
      if (err instanceof ImportFormatError) throw badRequest('IMPORT_INVALID', err.message);
      throw err;
    }
    if (rows.length === 0) throw badRequest('IMPORT_INVALID', 'No questions in the file');
    if (rows.length > MAX_IMPORT_ROWS) throw badRequest('IMPORT_INVALID', `At most ${MAX_IMPORT_ROWS} questions per import`);

    const existing = await this.prisma.questionTemplate.findMany({ where: { packId }, select: { text: true } });
    const seen = new Set(existing.map((t) => textKey(t.text)));
    const errors: AdminImportRowError[] = [];
    const toCreate: CreateQuestionRequest[] = [];
    let duplicates = 0;
    for (const r of rows) {
      if (r.error) {
        errors.push({ row: r.row, ...r.error });
        continue;
      }
      const parsed = QuestionImportRow.safeParse(r.raw);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) errors.push({ row: r.row, path: issue.path.join('.'), message: issue.message });
        continue;
      }
      if (pack.mode === 'QUICK' && parsed.data.type === 'WRITE') {
        errors.push({ row: r.row, ...WRITE_IN_QUICK_PACK });
        continue;
      }
      const key = textKey(parsed.data.text);
      if (seen.has(key)) {
        duplicates++;
        continue;
      }
      seen.add(key);
      toCreate.push(parsed.data);
    }

    const invalidRows = new Set(errors.map((e) => e.row)).size;
    const valid = rows.length - invalidRows;
    const result: AdminImportResult = { dryRun: input.dryRun, total: rows.length, valid, duplicates, created: 0, errors };
    if (input.dryRun) return result;
    if (errors.length) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'IMPORT_INVALID',
        message: `${invalidRows} row(s) have errors — nothing was imported`,
        ...result,
      });
    }
    if (toCreate.length) {
      await this.prisma.$transaction(async (tx) => {
        await tx.questionTemplate.createMany({ data: toCreate.map((q) => ({ packId, ...this.data(q) })) });
        await this.audit.log(adminId, 'question.import', 'pack', packId, { format: input.format, total: rows.length, created: toCreate.length, duplicates }, tx);
      });
    }
    return { ...result, created: toCreate.length };
  }

  async export(packId: string, format: 'json' | 'csv'): Promise<AdminExportFile> {
    const pack = await this.requirePack(packId);
    const rows = await this.prisma.questionTemplate.findMany({ where: { packId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const questions: ExportQuestion[] = rows.map((t) => ({
      type: t.type,
      text: t.text as Record<string, string>,
      options: (t.options as TemplateOption[] | null) ?? null,
      isAnonymous: t.isAnonymous,
      allowSelf: t.allowSelf,
      minMembers: t.minMembers,
      ageRating: t.ageRating,
      tone: t.tone,
      tags: t.tags,
      weight: t.weight,
      isActive: t.isActive,
    }));
    const date = new Date().toISOString().slice(0, 10);
    return format === 'csv'
      ? { filename: `${pack.slug}-questions-${date}.csv`, contentType: 'text/csv', content: questionsToCsv(questions), count: rows.length }
      : { filename: `${pack.slug}-questions-${date}.json`, contentType: 'application/json', content: questionsToJson(questions), count: rows.length };
  }

  /** OPEN reports on group questions rendered from these templates, per template. */
  private async openReports(templateIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (templateIds.length === 0) return out;
    const reports = await this.prisma.report.findMany({ where: { status: 'OPEN', targetType: 'QUESTION' }, select: { targetId: true } });
    const targetIds = [...new Set(reports.map((r) => r.targetId).filter((id) => UUID.test(id)))];
    if (targetIds.length === 0) return out;
    const questions = await this.prisma.groupQuestion.findMany({
      where: { id: { in: targetIds }, templateId: { in: templateIds } },
      select: { id: true, templateId: true },
    });
    const templateOf = new Map(questions.map((q) => [q.id, q.templateId!]));
    for (const r of reports) {
      const t = templateOf.get(r.targetId);
      if (t) out.set(t, (out.get(t) ?? 0) + 1);
    }
    return out;
  }

  private async requirePack(id: string) {
    const pack = await this.prisma.pack.findUnique({ where: { id }, select: { id: true, slug: true, mode: true } });
    if (!pack) throw notFound('Pack not found');
    return pack;
  }

  private async assertUniqueText(packId: string, text: AdminI18nText, exceptId?: string): Promise<void> {
    const key = textKey(text);
    const rows = await this.prisma.questionTemplate.findMany({ where: { packId, id: exceptId ? { not: exceptId } : undefined }, select: { text: true } });
    if (rows.some((r) => textKey(r.text) === key)) throw conflict('ALREADY_EXISTS', 'This pack already has a question with that English text');
  }

  private data(q: CreateQuestionRequest) {
    return {
      type: q.type,
      text: cleanI18n(q.text),
      options: jsonOptions(storedOptions(q.type, q.options)),
      isAnonymous: q.isAnonymous,
      allowSelf: q.allowSelf,
      minMembers: storedMinMembers(q.type, q.minMembers),
      ageRating: q.ageRating,
      tone: q.tone,
      tags: q.tags,
      weight: q.weight ?? defaultWeight(q.type),
      isActive: q.isActive,
    };
  }

  private dto(t: QuestionTemplate, openReports: number): AdminQuestion {
    const votes = t.ratingUp + t.ratingDown;
    return {
      id: t.id,
      packId: t.packId,
      type: t.type as AdminQuestionType,
      text: t.text as AdminI18nText,
      options: (t.options as AdminQuestionOption[] | null) ?? null,
      isAnonymous: t.isAnonymous,
      allowSelf: t.allowSelf,
      minMembers: t.minMembers,
      ageRating: t.ageRating,
      tone: t.tone,
      tags: t.tags,
      weight: t.weight,
      ratingUp: t.ratingUp,
      ratingDown: t.ratingDown,
      rating: votes ? Math.round((t.ratingUp / votes) * 1000) / 1000 : null,
      timesUsed: t.timesUsed,
      isActive: t.isActive,
      pinnedFor: t.pinnedFor?.toISOString().slice(0, 10) ?? null,
      openReports,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    };
  }
}
