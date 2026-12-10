import { Injectable } from '@nestjs/common';
import type { Group, GroupMember } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { forbidden, notFound } from '../common/errors.js';

export interface Membership {
  group: Group;
  member: GroupMember;
}

/** Membership checks shared by every /groups/:id/* route. */
@Injectable()
export class GroupAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async requireMember(groupId: string, userId: string): Promise<Membership> {
    const member = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId } },
      include: { group: true },
    });
    if (!member || member.group.deletedAt) throw notFound('Group not found');
    if (member.leftAt) throw forbidden('NOT_A_MEMBER', 'You are not a member of this group');
    const { group, ...rest } = member;
    return { group, member: rest };
  }

  async requireAdmin(groupId: string, userId: string): Promise<Membership> {
    const m = await this.requireMember(groupId, userId);
    if (m.group.adminId !== userId) throw forbidden('ADMIN_ONLY', 'Only the group admin can do this');
    return m;
  }
}
