import { Response, NextFunction } from 'express';
import { Role, ADMIN_ROLES, hasMinRole } from '../types/role.js';
import { BusinessError, SystemError } from '../types/error.js';
import { AuthRequest } from './authHandler.js';
import { discordMemberRoleService } from '../services/discordMemberRole.service.js';
import { discordGuildAccessService } from '../services/discordGuildAccess.service.js';
import { guildService } from '../services/guild.service.js';
import { DiscordMemberRole } from '../database/schema.js';
import { DISCORD_TOKEN_REJECTED } from '../types/discordAuth.js';

type GuildIdSource = { from: 'body' | 'params' | 'query'; key: string };

/** 요청에서 guildId를 추출 */
const extractGuildId = (req: AuthRequest, source: GuildIdSource): string | undefined => {
  const target = req[source.from] as Record<string, unknown>;
  const value = target?.[source.key];
  return typeof value === 'string' ? value : undefined;
};

/**
 * 전역 Admin 검증 미들웨어
 * @param minRole - 최소 요구 권한 ('adminNormal' | 'adminSuper')
 *
 * @example
 * router.post('/', requireAdmin('adminNormal'), createGuild);
 */
export const requireAdmin =
  (minRole: Extract<Role, 'adminNormal' | 'adminSuper'>) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      if (req.isBot) return next();

      const memberId = req.discordMemberId;
      if (!memberId) {
        throw new BusinessError('Unauthorized', 401, { isLoggable: true });
      }

      const roles = await discordMemberRoleService.getActiveRoles(memberId);
      const adminRoles = roles.filter((r) => ADMIN_ROLES.includes(r.role as Role));
      const hasPermission = adminRoles.some((r) => hasMinRole(r.role as Role, minRole));

      if (!hasPermission) {
        throw new BusinessError('Forbidden: insufficient admin role', 403, { isLoggable: true });
      }

      return next();
    } catch (error) {
      return next(error);
    }
  };

/**
 * Discord 장애로 확인할 수 없으면 DB 역할을 믿는다 — 장애가 모든 길드의 관리 기능을 막지 않게 한다.
 * 토큰 거부는 장애가 아니다: 앱 승인을 해제하면 로컬 만료 전까지 폐기된 토큰이 그대로 오므로, 통과시키면 우회로가 된다.
 */
const confirmDiscordGuildManager = async (
  req: AuthRequest,
  memberId: string,
  guildId: string,
  roles: DiscordMemberRole[],
): Promise<boolean> => {
  if (!req.accessToken) {
    console.warn(`[roleRecheck] 액세스 토큰 없음, DB 역할로 통과 member=${memberId} guild=${guildId}`);
    return true;
  }

  let isManager: boolean;
  try {
    isManager = await discordGuildAccessService.isDiscordGuildManagerNow(
      memberId,
      req.accessToken,
      guildId,
    );
  } catch (error) {
    if (error instanceof SystemError && error.code === DISCORD_TOKEN_REJECTED) {
      console.warn(`[roleRecheck] Discord 토큰 거부로 접근 거부 member=${memberId} guild=${guildId}`);
      return false;
    }
    console.warn(
      `[roleRecheck] Discord 확인 실패, DB 역할로 통과 member=${memberId} guild=${guildId}`,
      error,
    );
    return true;
  }

  if (isManager) return true;

  await discordMemberRoleService
    .syncGuildManagerRoles(memberId, [{ guildId, isDiscordManager: false }], roles)
    .catch((error) =>
      console.error(`[roleRecheck] 강등 실패 member=${memberId} guild=${guildId}`, error),
    );

  return false;
};

/**
 * Guild 스코프 권한 판정. 미들웨어가 아니라 결과가 필요한 곳에서 쓴다 —
 * 권한에 따라 막는 대신 보여줄 범위를 좁히는 조회(신청 목록)는 403으로 끊으면 안 된다.
 * 봇은 미들웨어와 같은 이유로 통과: 권한 검사는 봇이 책임진다.
 */
export const hasGuildRole = async (
  req: AuthRequest,
  minRole: Role,
  guildId: string,
): Promise<boolean> => {
  if (req.isBot) return true;

  const memberId = req.discordMemberId;
  if (!memberId) return false;

  const roles = await discordMemberRoleService.getActiveRolesByGuild(memberId, guildId);

  // Admin bypass: adminNormal 이상이면 guildId 무관하게 통과
  const isAdmin = roles
    .filter((r) => ADMIN_ROLES.includes(r.role as Role))
    .some((r) => hasMinRole(r.role as Role, 'adminNormal'));
  if (isAdmin) return true;

  if (!roles.some((r) => hasMinRole(r.role as Role, minRole))) return false;

  // DB의 guildManager는 마지막 웹 접속 때 값이라 그 뒤의 강퇴·탈퇴·권한 상실을 모른다.
  if (minRole === 'guildManager' && roles.some((r) => r.role === 'guildManager')) {
    return confirmDiscordGuildManager(req, memberId, guildId, roles);
  }

  return true;
};

/**
 * Guild 스코프 역할 검증 미들웨어
 * - adminNormal 이상은 자동 bypass
 * @param minRole - 최소 요구 권한
 * @param source  - 요청에서 guildId를 읽을 위치
 *
 * @example
 * router.put('/status', requireGuildRole('guildManager', { from: 'body', key: 'guildId' }), handler);
 */
export const requireGuildRole =
  (minRole: Role, source: GuildIdSource) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      if (req.isBot) return next();

      const memberId = req.discordMemberId;
      if (!memberId) {
        throw new BusinessError('Unauthorized', 401, { isLoggable: true });
      }

      const guildId = extractGuildId(req, source);
      if (!guildId) {
        throw new BusinessError('guildId is required', 400, { isLoggable: true });
      }

      if (!(await hasGuildRole(req, minRole, guildId))) {
        throw new BusinessError('Forbidden: insufficient guild role', 403, { isLoggable: true });
      }

      return next();
    } catch (error) {
      return next(error);
    }
  };

/**
 * 지금 그 Discord 서버 멤버인지 본다. DB 역할 행은 탈퇴해도 남으므로 Discord가 응답하면 그쪽을 믿고,
 * 장애일 때만 DB 역할 행으로 통과시킨다. 토큰 거부는 장애가 아니라 거부다(confirmDiscordGuildManager와 같은 이유).
 */
const isGuildMemberNow = async (
  req: AuthRequest,
  memberId: string,
  guildId: string,
): Promise<boolean> => {
  const roles = await discordMemberRoleService.getActiveRolesByGuild(memberId, guildId);
  const isAdmin = roles
    .filter((r) => ADMIN_ROLES.includes(r.role as Role))
    .some((r) => hasMinRole(r.role as Role, 'adminNormal'));
  if (isAdmin) return true;

  const hasDbRole = roles.some((r) => r.guildId === guildId);
  if (!req.accessToken) return hasDbRole;

  try {
    return await discordGuildAccessService.isDiscordGuildMemberNow(
      memberId,
      req.accessToken,
      guildId,
    );
  } catch (error) {
    if (error instanceof SystemError && error.code === DISCORD_TOKEN_REJECTED) return false;
    console.warn(
      `[guildMember] Discord 확인 실패, DB 역할로 판단 member=${memberId} guild=${guildId}`,
      error,
    );
    return hasDbRole;
  }
};

/** 그 클랜 멤버만 통과시키는 미들웨어. adminNormal 이상은 통과한다. */
export const requireGuildMember =
  (source: GuildIdSource) => async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const memberId = req.discordMemberId;
      if (!memberId) {
        throw new BusinessError('Unauthorized', 401, { isLoggable: true });
      }
      const guildId = extractGuildId(req, source);
      if (!guildId) {
        throw new BusinessError('guildId is required', 400, { isLoggable: false });
      }
      if (!(await isGuildMemberNow(req, memberId, guildId))) {
        throw new BusinessError('Only members of this clan can use this', 403, {
          type: 'guild-member-required',
          isLoggable: false,
        });
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };

/**
 * 웹 리플레이 업로드 권한 검증 미들웨어
 * - guild.allowAllUploads = true → 인증된 유저면 모두 허용
 * - guild.allowAllUploads = false → userUploader 이상 필요
 * - adminNormal 이상 → bypass
 * @param source - 요청에서 guildId를 읽을 위치
 */
export const requireUploadPermission =
  (source: GuildIdSource) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      if (req.isBot) return next();

      const memberId = req.discordMemberId;
      if (!memberId) {
        throw new BusinessError('Unauthorized', 401, { isLoggable: true });
      }

      const guildId = extractGuildId(req, source);
      if (!guildId) {
        throw new BusinessError('guildId is required', 400, { isLoggable: false });
      }

      const guildData = await guildService.findGuildById(guildId);
      if (!guildData) {
        throw new BusinessError('Guild not found', 400, { isLoggable: false });
      }

      const roles = await discordMemberRoleService.getActiveRolesByGuild(memberId, guildId);

      // Admin bypass: adminNormal 이상이면 무조건 통과
      const isAdmin = roles
        .filter((r) => ADMIN_ROLES.includes(r.role as Role))
        .some((r) => hasMinRole(r.role as Role, 'adminNormal'));
      if (isAdmin) return next();

      // allowAllUploads = true → 인증된 유저면 통과
      if (guildData.allowAllUploads) return next();

      // allowAllUploads = false → userUploader 이상 필요
      const hasPermission = roles.some((r) => hasMinRole(r.role as Role, 'userUploader'));

      if (!hasPermission) {
        throw new BusinessError('Forbidden: insufficient upload permission', 403, { isLoggable: true });
      }

      return next();
    } catch (error) {
      return next(error);
    }
  };
