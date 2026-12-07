// controllers/matchParticipant.controller.ts
import { Request, Response } from 'express';
import {
  CustomMatch,
  MatchResponse,
  MatchQuery,
  RecentGame,
  DashboardData,
  MostPicksResponse,
  GameDetail,
} from '../types/matchParticipant.js';
import { matchParticipantService } from '../services/matchParticipant.service.js';
import { guildMemberService } from '../services/guildMember.service.js';
import { systemConfigService } from '../services/systemConfig.service.js';
import { riotLinkService } from '../services/riotLink.service.js';
import { AuthRequest } from '../middlewares/authHandler.js';
import { scopeFromQuery } from '../types/matchScope.js';
import { BusinessError } from '../types/error.js';

const formatMember = (members: any[]) => {
  return members.map((member) => ({
    playerCode: member.playerCode,
    riotName: member.riotName,
    riotNameTag: member.riotNameTag,
  }));
};

/**
 * @desc 최근 게임 목록 상세 조회 (페이지네이션)
 * @route GET /api/matches/:guildId/:riotName/games
 * @access Public
 */
export const getRecentGames = async (
  req: Request<
    { guildId: string; riotName: string },
    MatchResponse<RecentGame[]>,
    Record<string, never>,
    MatchQuery
  >,
  res: Response<MatchResponse<RecentGame[]>>,
) => {
  try {
    const { guildId, riotName } = req.params;
    const { riotNameTag, season, page, limit } = req.query;

    const defaultSeason = await systemConfigService.getConfigOrDefault('LOL_SEASON', 'error_season');
    const lolSeason = season || defaultSeason;

    const members = await guildMemberService.searchGuildMemberByRiotId(guildId, {
      riotName,
      riotNameTag,
    });

    if (!members || members.length === 0) {
      return res.status(404).json({
        status: 'error',
        message: 'guild member not found',
        data: null,
      });
    }

    if (members.length > 1) {
      const formattedMembers = formatMember(members);
      return res.status(200).json({
        status: 'success',
        message: 'Multiple members found',
        data: formattedMembers,
      });
    }

    const { playerCode } = members[0];

    const { games, totalCount } = await matchParticipantService.getRecentGamesByRiotName(
      playerCode,
      lolSeason,
      guildId,
      Number(page) || 1,
      Number(limit) || 20,
      scopeFromQuery(req.query),
    );

    res.setHeader('X-Total-Count', totalCount.toString());
    res.setHeader('X-Page', (page ?? 1).toString());
    res.setHeader('X-Limit', (limit ?? 20).toString());
    res.setHeader('X-Total-Pages', Math.ceil(totalCount / (Number(limit) || 20)).toString());

    return res.status(200).json({
      status: 'success',
      message: 'Recent games retrieved successfully',
      data: games,
    });
  } catch (error) {
    console.error('Error retrieving recent games:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Internal server error while retrieving recent games',
      data: null,
    });
  }
};

/**
 * @desc 전적 대시보드 데이터 조회 (요약 + 라인별 + 모스트)
 * @route GET /api/matches/:guildId/:riotName/dashboard
 * @access Public
 */
export const getMatchDashboard = async (
  req: Request<
    { guildId: string; riotName: string },
    MatchResponse<DashboardData>,
    Record<string, never>,
    MatchQuery
  >,
  res: Response<MatchResponse<DashboardData>>,
) => {
  try {
    const { guildId, riotName } = req.params;
    const { riotNameTag, season } = req.query;

    const defaultSeason = await systemConfigService.getConfigOrDefault('LOL_SEASON', 'error_season');
    const lolSeason = season || defaultSeason;

    const members = await guildMemberService.searchGuildMemberByRiotId(guildId, {
      riotName,
      riotNameTag,
    });
    if (!members || members.length === 0) {
      return res.status(404).json({
        status: 'error',
        message: 'guild member not found',
        data: null,
      });
    }

    if (members.length > 1) {
      const formattedMembers = formatMember(members);
      return res.status(200).json({
        status: 'success',
        message: 'Multiple members found',
        data: formattedMembers,
      });
    }

    const { playerCode } = members[0];
    const scope = scopeFromQuery(req.query);

    const [monthRecord, lineRecord, { mostPicks }, synergy, rank] = await Promise.all([
      matchParticipantService.getRecentMonthRecord(playerCode, guildId, scope),
      matchParticipantService.getLineRecord(playerCode, lolSeason, guildId, scope),
      matchParticipantService.getMostPicks(playerCode, lolSeason, guildId, 1, 10, undefined, scope),
      matchParticipantService.getSynergisticTeammates(playerCode, lolSeason, guildId, scope),
      // 티어는 부가 정보라 실패해도 전적은 보여 준다.
      riotLinkService
        .rankForAccount(playerCode, {
          riotName: members[0].riotName,
          riotTag: members[0].riotNameTag,
        })
        .catch((error) => {
          console.error('Error retrieving riot link rank for dashboard:', error);
          return null;
        }),
    ]);

    return res.status(200).json({
      status: 'success',
      message: 'Match dashboard data retrieved successfully',
      data: {
        member: members[0],
        summary: monthRecord,
        lines: lineRecord,
        mostPicks,
        synergy,
        rank,
      },
    });
  } catch (error) {
    console.error('Error retrieving match dashboard:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Internal server error while retrieving match dashboard',
      data: null,
    });
  }
};

/**
 * @desc 모스트 픽 상세 목록 조회 (페이징 가능)
 * @route GET /api/matches/:guildId/:riotName/most-picks
 * @access Public
 */
export const getMostPicks = async (
  req: Request<
    { guildId: string; riotName: string },
    MostPicksResponse,
    Record<string, never>,
    MatchQuery
  >,
  res: Response<MostPicksResponse>,
) => {
  try {
    const { guildId, riotName } = req.params;
    const { riotNameTag, season, page, limit, position, datePreset, fromMonth, toMonth } =
      req.query;

    const defaultSeason = await systemConfigService.getConfigOrDefault('LOL_SEASON', 'error_season');
    const lolSeason = season || defaultSeason;

    const members = await guildMemberService.searchGuildMemberByRiotId(guildId, {
      riotName,
      riotNameTag,
    });

    if (!members || members.length === 0) {
      return res.status(404).json({
        status: 'error',
        message: 'guild member not found',
        data: null,
      });
    }

    if (members.length > 1) {
      const formattedMembers = formatMember(members);
      return res.status(200).json({
        status: 'success',
        message: 'Multiple members found',
        data: formattedMembers,
      });
    }

    const { playerCode } = members[0];
    const scope = { ...scopeFromQuery(req.query), datePreset, fromMonth, toMonth };

    const [{ mostPicks, totalCount }, lines] = await Promise.all([
      matchParticipantService.getMostPicks(
        playerCode,
        lolSeason,
        guildId,
        Number(page) || 1,
        Number(limit) || 10,
        position,
        scope,
      ),
      matchParticipantService.getLineRecord(playerCode, lolSeason, guildId, scope),
    ]);

    res.setHeader('X-Total-Count', totalCount.toString());
    res.setHeader('X-Page', (page ?? 1).toString());
    res.setHeader('X-Limit', (limit ?? 10).toString());
    res.setHeader('X-Total-Pages', Math.ceil(totalCount / (Number(limit) || 10)).toString());

    return res.status(200).json({
      status: 'success',
      message: 'Most picks retrieved successfully',
      data: { mostPicks, lines },
    });
  } catch (error) {
    console.error('Error retrieving most picks:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Internal server error while retrieving most picks',
      data: null,
    });
  }
};

/**
 * @desc 게임 상세 정보 조회 (10인 데이터)
 * @route GET /api/matches/:guildId/games/:gameId
 */
export const getGameDetail = async (
  req: Request<
    { guildId: string; gameId: string },
    MatchResponse<GameDetail[]>,
    Record<string, never>,
    Record<string, never>
  >,
  res: Response<MatchResponse<GameDetail[]>>,
) => {
  try {
    const { guildId, gameId } = req.params;

    const gameDetails = await matchParticipantService.getGameDetail(gameId, guildId);

    if (!gameDetails || gameDetails.length === 0) {
      return res.status(404).json({
        status: 'error',
        message: 'Game not found',
        data: null,
      });
    }

    return res.status(200).json({
      status: 'success',
      message: 'Game details retrieved successfully',
      data: gameDetails,
    });
  } catch (error) {
    console.error('Error retrieving game detail', error);
    return res.status(500).json({
      status: 'error',
      message: 'Internal server error while retrieving game detail',
      data: null,
    });
  }
};

/**
 * @desc 게임 기록 삭제 (소프트 삭제)
 * @route DELETE /api/matches/:guildId/games/:gameId
 */
export const deleteMatch = async (req: AuthRequest, res: Response<MatchResponse<CustomMatch>>) => {
  try {
    const { guildId, gameId } = req.params as { guildId: string; gameId: string };

    // 삭제 주체(actor): 웹은 세션 memberId(requireGuildRole이 존재 보장), 봇(!drop)은
    // body.actorMemberId로 명령 사용자를 전달받음 — 미전달(구버전 봇)이면 'bot'으로 기록.
    const bodyActor = (req.body as { actorMemberId?: unknown } | undefined)?.actorMemberId;
    const actor = req.isBot
      ? {
          memberId: typeof bodyActor === 'string' && bodyActor ? bodyActor : 'bot',
          source: 'bot' as const,
        }
      : { memberId: req.discordMemberId ?? 'unknown', source: 'web' as const };

    const deletedMatch = await matchParticipantService.deleteMatch(gameId, guildId, actor);

    if (!deletedMatch) {
      return res.status(404).json({
        status: 'error',
        message: 'Game not found or already deleted',
        data: null,
      });
    }

    return res.status(200).json({
      status: 'success',
      message: 'Game match deleted successfully',
      data: deletedMatch,
    });
  } catch (error) {
    // 봇·프론트는 에러 본문의 message를 그대로 보여준다.
    if (error instanceof BusinessError) {
      return res.status(error.status).json({ status: 'error', message: error.message, data: null });
    }
    console.error('Error deleting match:', error);
    return res.status(500).json({
      status: 'error',
      message: 'Internal server error while deleting match',
      data: null,
    });
  }
};
