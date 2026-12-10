import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { OkResponse } from '../me/me.schemas.js';
import {
  CreateGroupRequest,
  CreateJoinRequestRequest,
  GroupDetail,
  GroupList,
  InvitePreview,
  JoinGroupRequest,
  JoinRequestList,
  JoinResult,
  TransferAdminRequest,
  UpdateGroupRequest,
  UpdateMyMembershipRequest,
} from './groups.schemas.js';
import { GroupsService } from './groups.service.js';

const Id = { schema: z.uuid() };
const LeaveResult = z.object({ groupDeleted: z.boolean() }).meta({ id: 'LeaveResult' });

@ApiTags('groups')
@ApiBearerAuth()
@Controller('groups')
export class GroupsController {
  constructor(private readonly groups: GroupsService) {}

  @Get()
  @ApiOperation({ operationId: 'listMyGroups', summary: 'Home: my groups with badge counts' })
  @ApiOkResponse({ standardSchema: GroupList })
  list(@CurrentUser() user: AuthUser): Promise<GroupList> {
    return this.groups.list(user.userId);
  }

  @Post()
  @ApiOperation({ operationId: 'createGroup' })
  @ApiOkResponse({ standardSchema: GroupDetail })
  create(@CurrentUser() user: AuthUser, @Body({ schema: CreateGroupRequest }) body: CreateGroupRequest): Promise<GroupDetail> {
    return this.groups.create(user.userId, body);
  }

  @Get('invite/:code')
  @ApiOperation({ operationId: 'getInvitePreview', summary: '"Join Dev team?" screen behind an invite link' })
  @ApiOkResponse({ standardSchema: InvitePreview })
  invitePreview(
    @CurrentUser() user: AuthUser,
    @Param('code', { schema: z.string().min(4).max(32) }) code: string,
  ): Promise<InvitePreview> {
    return this.groups.invitePreview(code, user.userId);
  }

  @Post('join')
  @HttpCode(200)
  @ApiOperation({ operationId: 'joinGroup', summary: 'Join with an invite code' })
  @ApiOkResponse({ standardSchema: JoinResult })
  join(@CurrentUser() user: AuthUser, @Body({ schema: JoinGroupRequest }) body: JoinGroupRequest): Promise<JoinResult> {
    return this.groups.join(user.userId, body);
  }

  @Post('join-requests')
  @HttpCode(200)
  @ApiOperation({ operationId: 'requestToJoinGroup', summary: 'Ask to join by group ID (admin approves)' })
  @ApiOkResponse({ standardSchema: JoinResult })
  requestToJoin(
    @CurrentUser() user: AuthUser,
    @Body({ schema: CreateJoinRequestRequest }) body: CreateJoinRequestRequest,
  ): Promise<JoinResult> {
    return this.groups.requestToJoin(user.userId, body);
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getGroup' })
  @ApiOkResponse({ standardSchema: GroupDetail })
  detail(@CurrentUser() user: AuthUser, @Param('id', Id) id: string): Promise<GroupDetail> {
    return this.groups.detail(id, user.userId);
  }

  @Patch(':id')
  @ApiOperation({ operationId: 'updateGroup', summary: 'Admin: name, question time, approval, 18+' })
  @ApiOkResponse({ standardSchema: GroupDetail })
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Body({ schema: UpdateGroupRequest }) body: UpdateGroupRequest,
  ): Promise<GroupDetail> {
    return this.groups.update(id, user.userId, body);
  }

  @Delete(':id')
  @ApiOperation({ operationId: 'deleteGroup' })
  @ApiOkResponse({ standardSchema: OkResponse })
  async remove(@CurrentUser() user: AuthUser, @Param('id', Id) id: string): Promise<OkResponse> {
    await this.groups.remove(id, user.userId);
    return { ok: true };
  }

  @Get(':id/requests')
  @ApiOperation({ operationId: 'listJoinRequests' })
  @ApiOkResponse({ standardSchema: JoinRequestList })
  requests(@CurrentUser() user: AuthUser, @Param('id', Id) id: string): Promise<JoinRequestList> {
    return this.groups.listRequests(id, user.userId);
  }

  @Post(':id/requests/:rid/accept')
  @HttpCode(200)
  @ApiOperation({ operationId: 'acceptJoinRequest' })
  @ApiOkResponse({ standardSchema: GroupDetail })
  accept(@CurrentUser() user: AuthUser, @Param('id', Id) id: string, @Param('rid', Id) rid: string): Promise<GroupDetail> {
    return this.groups.decideRequest(id, rid, user.userId, true);
  }

  @Post(':id/requests/:rid/reject')
  @HttpCode(200)
  @ApiOperation({ operationId: 'rejectJoinRequest' })
  @ApiOkResponse({ standardSchema: GroupDetail })
  reject(@CurrentUser() user: AuthUser, @Param('id', Id) id: string, @Param('rid', Id) rid: string): Promise<GroupDetail> {
    return this.groups.decideRequest(id, rid, user.userId, false);
  }

  @Patch(':id/members/me')
  @ApiOperation({ operationId: 'updateMyMembership', summary: 'My nickname and notification settings in this group' })
  @ApiOkResponse({ standardSchema: GroupDetail })
  updateMe(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Body({ schema: UpdateMyMembershipRequest }) body: UpdateMyMembershipRequest,
  ): Promise<GroupDetail> {
    return this.groups.updateMyMembership(id, user.userId, body);
  }

  @Delete(':id/members/:userId')
  @ApiOperation({ operationId: 'removeGroupMember', summary: 'Leave (own id) or kick (admin)' })
  @ApiOkResponse({ standardSchema: LeaveResult })
  removeMember(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Param('userId', Id) userId: string,
  ): Promise<z.infer<typeof LeaveResult>> {
    return this.groups.removeMember(id, user.userId, userId);
  }

  @Post(':id/admin/transfer')
  @HttpCode(200)
  @ApiOperation({ operationId: 'transferGroupAdmin' })
  @ApiOkResponse({ standardSchema: GroupDetail })
  transfer(
    @CurrentUser() user: AuthUser,
    @Param('id', Id) id: string,
    @Body({ schema: TransferAdminRequest }) body: TransferAdminRequest,
  ): Promise<GroupDetail> {
    return this.groups.transferAdmin(id, user.userId, body.userId);
  }

  @Post(':id/invite/rotate')
  @HttpCode(200)
  @ApiOperation({ operationId: 'rotateGroupInvite', summary: 'New invite link (old one stops working)' })
  @ApiOkResponse({ standardSchema: GroupDetail })
  rotate(@CurrentUser() user: AuthUser, @Param('id', Id) id: string): Promise<GroupDetail> {
    return this.groups.rotateInvite(id, user.userId);
  }
}
