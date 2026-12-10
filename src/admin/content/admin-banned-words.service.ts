import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../core/audit.service.js';
import { notFound } from '../../common/errors.js';
import type { AddBannedWordsRequest, AddBannedWordsResult, AdminBannedWordList, BannedWordsQuery } from './admin-content.schemas.js';

const normalize = (word: string) => word.trim().replace(/\s+/g, ' ').toLocaleLowerCase();

/** Banned words per locale (PLAN §10.7) — own questions containing one are rejected with TEXT_NOT_ALLOWED. */
@Injectable()
export class AdminBannedWordsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(query: BannedWordsQuery): Promise<AdminBannedWordList> {
    const items = await this.prisma.bannedWord.findMany({
      where: { locale: query.locale, word: query.q ? { contains: query.q.toLocaleLowerCase() } : undefined },
      orderBy: [{ locale: 'asc' }, { word: 'asc' }],
    });
    return { items };
  }

  /** Lower-cased and de-duplicated; words that already exist are skipped. */
  async add(adminId: string, input: AddBannedWordsRequest): Promise<AddBannedWordsResult> {
    const words = [...new Set(input.words.map(normalize).filter(Boolean))];
    const added = await this.prisma.$transaction(async (tx) => {
      const r = await tx.bannedWord.createMany({ data: words.map((word) => ({ locale: input.locale, word })), skipDuplicates: true });
      if (r.count > 0) await this.audit.log(adminId, 'bannedWord.add', 'bannedWord', null, { locale: input.locale, words, added: r.count }, tx);
      return r.count;
    });
    const items = await this.prisma.bannedWord.findMany({
      where: { locale: input.locale, word: { in: words } },
      orderBy: { word: 'asc' },
    });
    return { added, items };
  }

  async remove(adminId: string, id: string): Promise<void> {
    const row = await this.prisma.bannedWord.findUnique({ where: { id } });
    if (!row) throw notFound('Word not found');
    await this.prisma.$transaction(async (tx) => {
      await tx.bannedWord.delete({ where: { id } });
      await this.audit.log(adminId, 'bannedWord.delete', 'bannedWord', id, { locale: row.locale, word: row.word }, tx);
    });
  }
}
