import { Router } from 'express';
import { verifyAuth, restrictBotToLocalhost } from '../middlewares/authHandler.js';
import healthRouter from './health.routes.js';
import exampleRouter from './example.routes.js';
import guildRouter from './guild.routes.js';
import testRouter from './test.routes.js';
import replayRouter from './replay.routes.js';
import authRouter from './discordAuth.routes.js';
import guildMemberRoutes from './guildMember.routes.js';
import matchParticipantRoutes from './matchParticipant.routes.js';
import statisticsRoutes from './statistics.route.js';
import h2hRoutes from './h2h.routes.js';
import riotCallbackRoutes from './riotCallback.routes.js';
import tournamentRoutes, { publicTournamentRoutes } from './tournament.routes.js';
import competitionRoutes from './competition.routes.js';
import championRoutes from './champion.routes.js';
import publicGuildReadRouter from './publicGuildRead.routes.js';
import siteStatisticsRouter from './siteStatistics.routes.js';
import postRoutes from './post.routes.js';
import adminPostRoutes from './adminPost.routes.js';
import adminUploadRoutes from './adminUpload.routes.js';
import donationRoutes, { publicDonationRoutes } from './donation.routes.js';
import adminDonationRoutes from './adminDonation.routes.js';
import meRoutes from './me.routes.js';
import adminRiotLinkRoutes from './adminRiotLink.routes.js';
import riotLinkRoutes from './riotLink.routes.js';
import recruitRoutes, { recruitScheduleRoutes } from './recruit.routes.js';

const router: Router = Router();

// Health check route
router.use('/health', healthRouter);

// discord auth routes
router.use('/auth', authRouter);

// Riot 토너먼트 콜백 — 세션 없는 외부 호출. 경로 시크릿으로 자체 인증하므로 인증 체인보다 위.
router.use('/callback', riotCallbackRoutes);

router.use(restrictBotToLocalhost);

router.use(siteStatisticsRouter);

// 공개 길드의 승인된 조회만 기존 URL에서 세션 없이 처리한다.
router.use(publicGuildReadRouter);

router.use('/tournament', publicTournamentRoutes);

// 개발자 게시판 읽기는 비로그인 공개 — 작성·수정·삭제(/admin/posts)만 세션 검증 아래에 둔다.
router.use('/posts', postRoutes);

// 후원 랭킹·최근 리스트는 비로그인 공개 — 후원 등록은 아래 세션 검증 뒤에서 받는다.
router.use('/donations', publicDonationRoutes);

// 연동 계정 티어는 비로그인 공개 — 전적 검색이 공개 클랜에선 비로그인으로 보이기 때문이다.
router.use('/riot-link', riotLinkRoutes);

// --- 아래 API 부터는 모두 세션 검증 ---
router.use(verifyAuth);

router.use('/tournament', tournamentRoutes);

// Example routes with Zod validation
router.use('/examples', exampleRouter);

// Guild routes with CRUD operations
router.use('/guilds', guildRouter);

// Replay routes
router.use('/replays', replayRouter);

// Guild Meber routes
router.use('/guildMember', guildMemberRoutes);

// match
router.use('/matches', matchParticipantRoutes);

router.use('/statistics', statisticsRoutes);

router.use('/h2h', h2hRoutes);

// 클랜 내 대회 (스크림/예선/본선 묶음)
router.use('/competitions', competitionRoutes);

// 챔피언 목록 (대회 신청의 champions id 선택용)
router.use('/champions', championRoutes);

router.use('/admin/posts', adminPostRoutes);

router.use('/admin/uploads', adminUploadRoutes);

router.use('/donations', donationRoutes);

router.use('/admin/donations', adminDonationRoutes);

router.use('/me', meRoutes);

router.use('/admin/riot-links', adminRiotLinkRoutes);

router.use('/recruits', recruitRoutes);

router.use('/recruit-schedules', recruitScheduleRoutes);

// Test routes for error logging (개발 환경에서만)
if (process.env.NODE_ENV === 'development') {
  router.use('/test', testRouter);
}

export default router;
