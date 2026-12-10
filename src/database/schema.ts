import {
  pgTable,
  text,
  varchar,
  jsonb,
  char,
  timestamp,
  boolean,
  integer,
  uuid,
  unique,
  bigserial,
  smallint,
  numeric,
  index,
  uniqueIndex,
  serial,
  date,
  primaryKey,
} from 'drizzle-orm/pg-core';
import { sql, relations } from 'drizzle-orm';
import type { RecruitLogType } from '../types/recruit.js';

export const guild = pgTable('guild', {
  id: varchar('id', { length: 128 }).primaryKey(),
  name: varchar('name', { length: 128 }).notNull(),
  languageCode: varchar('language_code', { length: 10 }).notNull().default('ko'),
  allowAllUploads: boolean('allow_all_uploads').notNull().default(false),
  isPublic: boolean('is_public').notNull().default(false),
  createDate: timestamp('create_date').notNull().defaultNow(),
  updateDate: timestamp('update_date')
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
  isDeleted: boolean('is_deleted').notNull().default(false),
});

export const message = pgTable('message', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  key: varchar('key', { length: 255 }).notNull(),
  value: text('value').notNull(),
  languageCode: varchar('language_code', { length: 10 }).notNull(),
  createDate: timestamp('create_date').notNull().defaultNow(),
  updateDate: timestamp('update_date')
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
  isDeleted: boolean('is_deleted').notNull().default(false),
});

/**
 * 대회: 클랜 안에서 여는 이벤트 단위(멸망전 1회 등). 스크림(2)·예선(3)·본선(4) 경기가 어느 대회 것인지 잇는다.
 * 모집중은 길드에 여러 개 둘 수 있고, 길드당 IN_PROGRESS는 하나 —
 * 리플 태깅 시 대회명 없이 진행중 한 건으로 자동 해석하기 위한 전제.
 */
export const competition = pgTable(
  'competition',
  {
    id: serial('id').primaryKey(),
    guildId: varchar('guild_id', { length: 128 }).notNull(),
    name: varchar('name', { length: 64 }).notNull(),
    season: varchar('season', { length: 32 }).notNull(),
    status: varchar('status', { length: 16 }).notNull().default('RECRUITING'), // RECRUITING / IN_PROGRESS / CLOSED
    // false면 신청이 들어오는 즉시 APPROVED로 저장된다 (승인 단계를 건너뛰는 대회)
    approvalRequired: boolean('approval_required').notNull().default(true),
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
    closeDate: timestamp('close_date', { withTimezone: true }),
  },
  (t) => [
    unique('uq_competition_guild_name').on(t.guildId, t.name),
    uniqueIndex('uq_competition_guild_in_progress')
      .on(t.guildId)
      .where(sql`${t.status} = 'IN_PROGRESS'`),
  ],
);

export type Competition = typeof competition.$inferSelect;
export type InsertCompetition = typeof competition.$inferInsert;

export const replay = pgTable('replay', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  replayCode: varchar('replay_code', { length: 255 }).notNull().unique(),
  fileName: varchar('file_name', { length: 128 }).notNull(),
  fileUrl: varchar('file_url', { length: 255 }).notNull(),
  rawData: jsonb('raw_data').notNull(),
  hashData: varchar('hash_data', { length: 128 }).notNull(),
  gameType: char('game_type', { length: 1 }).notNull().default('1'), // 1=일반내전/2=스크림/3=예선/4=본선
  // 원천 값. custom_match·mmr_participant_metric의 competition_id는 저장 시 여기서 복제된다.
  competitionId: integer('competition_id').references(() => competition.id),
  season: varchar('season', { length: 32 }).notNull(),
  patchVersion: varchar('patch_version', { length: 32 }),
  createUser: varchar('create_user', { length: 255 }).notNull(),
  guildId: varchar('guild_id', { length: 128 })
    .notNull()
    .references(() => guild.id),
  createDate: timestamp('create_date').notNull().defaultNow(),
  updateDate: timestamp('update_date').notNull().defaultNow(),
  isDeleted: boolean('is_deleted').notNull().default(false),
}, (t) => [
  // 동시 업로드가 사전 중복검사를 나란히 통과하는 것을 DB에서 막는다
  uniqueIndex('uq_replay_hash_guild_active')
    .on(t.hashData, t.guildId)
    .where(sql`${t.isDeleted} = false`),
  index('idx_replay_competition')
    .on(t.competitionId)
    .where(sql`${t.competitionId} IS NOT NULL`),
  index('idx_replay_guild_created_active')
    .on(t.guildId, t.createDate.desc())
    .where(sql`${t.isDeleted} = false`),
]);

export type Guild = typeof guild.$inferSelect;
export type InsertGuild = typeof guild.$inferInsert;

export type Message = typeof message.$inferSelect;

export const errorLog = pgTable('error_log', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  errorCode: varchar('error_code', { length: 50 }).notNull().unique(),
  error: jsonb('error').notNull(),
  request: jsonb('request'),
  userAgent: varchar('user_agent', { length: 512 }),
  ipAddress: varchar('ip_address', { length: 45 }),
  userId: varchar('user_id', { length: 255 }),
  severity: varchar('severity', { length: 20 }).notNull().default('error'),
  status: integer('status').notNull().default(500),
  createDate: timestamp('create_date').notNull().defaultNow(),
  isDeleted: boolean('is_deleted').notNull().default(false),
});

export type Replay = typeof replay.$inferSelect;

export type ErrorLog = typeof errorLog.$inferSelect;
export type InsertErrorLog = typeof errorLog.$inferInsert;

export const riotAccount = pgTable('riot_account', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  puuid: varchar('puuid', { length: 128 }).notNull().unique(),
  playerCode: varchar('player_code', { length: 64 })
    .notNull()
    .unique()
    .default(sql`'PLR_' || lpad(nextval('player_code_seq')::text, 6, '0')`),
  riotName: varchar('riot_name', { length: 128 }).notNull(),
  riotNameTag: varchar('riot_name_tag', { length: 128 }).notNull(),
  createDate: timestamp('create_date').notNull().defaultNow(),
  updateDate: timestamp('update_date')
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
  isDeleted: boolean('is_deleted').notNull().default(false),
});

export type RiotAccount = typeof riotAccount.$inferSelect;
export type InsertRiotAccount = typeof riotAccount.$inferInsert;

/**
 * Discord 회원 기본 정보
 */
export const discordMember = pgTable('discord_member', {
  id: text('id').primaryKey(), // discord_id
  displayName: text('display_name'),
  avatarUrl: text('avatar_url'),
  createDate: timestamp('create_date', { withTimezone: true }).defaultNow(),
  updateDate: timestamp('update_date', { withTimezone: true }).defaultNow(),
  isDeleted: boolean('is_deleted').notNull().default(false),
});

export type DiscordMember = typeof discordMember.$inferSelect;
export type InsertDiscordMember = typeof discordMember.$inferInsert;

/**
 * Discord OAuth 토큰 정보
 * discord_member 테이블의 id를 참조합니다.
 */
export const discordToken = pgTable('discord_token', {
  id: text('id')
    .primaryKey()
    .references(() => discordMember.id),
  accessToken: text('access_token').notNull(),
  acExpiresDate: timestamp('ac_expires_date', { withTimezone: true }).notNull(),
  refreshToken: text('refresh_token').notNull(),
  reExpiresDate: timestamp('re_expires_date', { withTimezone: true }).notNull(),
  scope: text('scope').notNull(),
  tokenType: text('token_type').notNull(),
  rotatedDate: timestamp('rotated_date', { withTimezone: true }),
  revokedDate: timestamp('revoked_date', { withTimezone: true }),
  createDate: timestamp('create_date', { withTimezone: true }).defaultNow(),
});

export type DiscordToken = typeof discordToken.$inferSelect;
export type InsertDiscordToken = typeof discordToken.$inferInsert;

/**
 * 인증 세션 정보
 * discord_member 테이블의 id를 참조합니다.
 */
export const authSession = pgTable(
  'auth_session',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    discordMemberId: text('discord_member_id').notNull(),
    sessionUid: uuid('session_uid').defaultRandom().notNull(),
    userAgent: text('user_agent'),
    ipAddr: text('ip_addr'),
    deviceName: text('device_name'),
    isActive: boolean('is_active').default(true),
    expiresDate: timestamp('expires_date', { withTimezone: true }).notNull(),
    createDate: timestamp('create_date', { withTimezone: true }).defaultNow(),
    updateDate: timestamp('update_date', { withTimezone: true }).defaultNow(),
  },
  (t) => [index('idx_auth_session_uid').on(t.sessionUid)],
);

export type AuthSession = typeof authSession.$inferSelect;
export type InsertAuthSession = typeof authSession.$inferInsert;
export const customMatch = pgTable(
  'custom_match',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    gameType: char('game_type', { length: 1 }).notNull().default('1'), // 1=일반내전/2=스크림/3=예선/4=본선
    competitionId: integer('competition_id').references(() => competition.id),
    guildId: varchar('guild_id', { length: 128 }).notNull(),
    season: varchar('season', { length: 32 }).notNull(),
    createDate: timestamp('create_date').notNull().defaultNow(),
    updateDate: timestamp('update_date')
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    isDeleted: boolean('is_deleted').notNull().default(false),
  },
  (t) => [
    index('idx_custom_match_competition')
      .on(t.competitionId)
      .where(sql`${t.competitionId} IS NOT NULL`),
  ],
);

export type CustomMatch = typeof customMatch.$inferSelect;
export type InsertCustomMatch = typeof customMatch.$inferInsert;

/**
 * 대회 개인 신청. 승인은 로스터 등록의 전제가 아니다 — 운영진이 로스터에 직접 넣을 수 있고,
 * 팀에서 빼도 신청 상태는 그대로다.
 */
export const competitionApplication = pgTable(
  'competition_application',
  {
    id: serial('id').primaryKey(),
    competitionId: integer('competition_id')
      .notNull()
      .references(() => competition.id, { onDelete: 'cascade' }),
    playerCode: varchar('player_code', { length: 64 })
      .notNull()
      .references(() => riotAccount.playerCode),
    appliedByMemberId: varchar('applied_by_member_id', { length: 64 }).notNull(),
    mainPosition: varchar('main_position', { length: 8 }).notNull(), // TOP/JUG/MID/ADC/SUP
    subPositions: varchar('sub_positions', { length: 8 }).array().notNull().default([]),
    /** champion.id 최대 3개 */
    champions: varchar('champions', { length: 16 }).array().notNull().default([]),
    availableTime: varchar('available_time', { length: 128 }),
    captainAvailable: boolean('captain_available').notNull().default(false),
    practiceLevel: varchar('practice_level', { length: 16 }).notNull(), // NONE/RARE/MODERATE/OFTEN/ACTIVE
    comment: varchar('comment', { length: 100 }),
    status: varchar('status', { length: 16 }).notNull().default('PENDING'), // PENDING / APPROVED / REJECTED
    decidedByMemberId: varchar('decided_by_member_id', { length: 64 }),
    decidedDate: timestamp('decided_date', { withTimezone: true }),
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
    updateDate: timestamp('update_date', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [unique('uq_competition_application').on(t.competitionId, t.playerCode)],
);

export type CompetitionApplication = typeof competitionApplication.$inferSelect;
export type InsertCompetitionApplication = typeof competitionApplication.$inferInsert;

export const competitionTeam = pgTable(
  'competition_team',
  {
    id: serial('id').primaryKey(),
    competitionId: integer('competition_id')
      .notNull()
      .references(() => competition.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 64 }).notNull(),
    captainPlayerCode: varchar('captain_player_code', { length: 64 }).references(
      () => riotAccount.playerCode,
    ),
    isWinner: boolean('is_winner').notNull().default(false),
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_competition_team_name').on(t.competitionId, t.name),
    uniqueIndex('uq_competition_team_winner')
      .on(t.competitionId)
      .where(sql`${t.isWinner} = true`),
  ],
);

export type CompetitionTeam = typeof competitionTeam.$inferSelect;
export type InsertCompetitionTeam = typeof competitionTeam.$inferInsert;

/** competitionId는 teamId로 유도 가능하지만, "한 대회에서 한 팀만"을 유니크로 걸려면 컬럼이 필요하다. */
export const competitionTeamMember = pgTable(
  'competition_team_member',
  {
    id: serial('id').primaryKey(),
    competitionId: integer('competition_id')
      .notNull()
      .references(() => competition.id, { onDelete: 'cascade' }),
    teamId: integer('team_id')
      .notNull()
      .references(() => competitionTeam.id, { onDelete: 'cascade' }),
    playerCode: varchar('player_code', { length: 64 })
      .notNull()
      .references(() => riotAccount.playerCode),
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_competition_team_member_player').on(t.competitionId, t.playerCode),
    index('idx_competition_team_member_team').on(t.teamId),
  ],
);

export type CompetitionTeamMember = typeof competitionTeamMember.$inferSelect;
export type InsertCompetitionTeamMember = typeof competitionTeamMember.$inferInsert;

/**
 * 경기의 팀 귀속. 로스터에서 역산하지 않고 명시 저장한다 — 교체·용병 시점과 경기 시점이
 * 어긋나도 전적이 흔들리지 않게. teamId NULL은 용병전이며 팀 전적에서 빠진다.
 */
export const competitionMatchTeam = pgTable(
  'competition_match_team',
  {
    id: serial('id').primaryKey(),
    customMatchId: varchar('custom_match_id', { length: 255 })
      .notNull()
      .references(() => customMatch.id, { onDelete: 'cascade' }),
    gameTeam: varchar('game_team', { length: 8 }).notNull(), // blue / red
    teamId: integer('team_id').references(() => competitionTeam.id, { onDelete: 'cascade' }),
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_competition_match_team').on(t.customMatchId, t.gameTeam),
    index('idx_competition_match_team_team')
      .on(t.teamId)
      .where(sql`${t.teamId} IS NOT NULL`),
  ],
);

export type CompetitionMatchTeam = typeof competitionMatchTeam.$inferSelect;
export type InsertCompetitionMatchTeam = typeof competitionMatchTeam.$inferInsert;

export const champion = pgTable('champion', {
  id: varchar('id', { length: 16 }).primaryKey(),
  champName: varchar('champ_name', { length: 128 }).notNull(),
  champNameEng: varchar('champ_name_eng', { length: 128 }).notNull(),
  riotKey: integer('riot_key'),
  createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
  updateDate: timestamp('update_date', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  isDeleted: boolean('is_deleted').notNull().default(false),
});

export const matchParticipant = pgTable('match_participant', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  customMatchId: varchar('custom_match_id', { length: 255 })
    .notNull()
    .references(() => customMatch.id),
  playerCode: varchar('player_code', { length: 64 })
    .notNull()
    .references(() => riotAccount.playerCode),
  championId: varchar('champion_id', { length: 16 })
    .notNull()
    .references(() => champion.id),
  gameTeam: varchar('game_team', { length: 8 }).notNull(),
  gameResult: varchar('game_result', { length: 8 }).notNull(),
  position: varchar('position', { length: 16 }).notNull(),
  kill: integer('kill').notNull(),
  death: integer('death').notNull(),
  assist: integer('assist').notNull(),
  gold: integer('gold').notNull(),
  ccing: integer('ccing').notNull(),
  exp: integer('exp').notNull(),
  timePlayed: integer('time_played').notNull(),
  totalDamageChampions: integer('total_damage_champions').notNull(),
  totalDamageDealtToBuildings: integer('total_damage_dealt_to_buildings').notNull(),
  totalDamageTaken: integer('total_damage_taken').notNull(),
  visionScore: integer('vision_score').notNull(),
  visionBought: integer('vision_bought').notNull(),
  pentaKills: integer('penta_kills'),
  level: integer('level').notNull(),
  item0: integer('item0').notNull(),
  item1: integer('item1').notNull(),
  item2: integer('item2').notNull(),
  item3: integer('item3').notNull(),
  item4: integer('item4').notNull(),
  item5: integer('item5').notNull(),
  item6: integer('item6').notNull(),
  summonerSpell1: integer('summoner_spell_1'),
  summonerSpell2: integer('summoner_spell_2'),
  perk0: integer('perk0'),
  perk1: integer('perk1'),
  perk2: integer('perk2'),
  perk3: integer('perk3'),
  perk4: integer('perk4'),
  perk5: integer('perk5'),
  keyStoneId: integer('key_stone_id').notNull(),
  perkSubStyle: integer('perk_sub_style').notNull(),
  minionsKilled: integer('minions_killed'),
  neutralMinionsKilled: integer('neutral_minions_killed'),
  neutralMinionsKilledYourJungle: integer('neutral_minions_killed_your_jungle'),
  neutralMinionsKilledEnemyJungle: integer('neutral_minions_killed_enemy_jungle'),
  createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
  updateDate: timestamp('update_date', { withTimezone: true })
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
  isDeleted: boolean('is_deleted').notNull().default(false),
}, (t) => [
  index('idx_match_participant_custom_match').on(t.customMatchId),
  // 선수 필터가 subAccountLink의 COALESCE(main_account, player_code)면 이 인덱스를 못 탄다
  index('idx_match_participant_active_player_match')
    .on(t.playerCode, t.customMatchId)
    .where(sql`${t.isDeleted} = false`),
]);

export type MatchParticipant = typeof matchParticipant.$inferSelect;
export type InsertMatchParticipant = typeof matchParticipant.$inferInsert;

export const guildMember = pgTable('guild_member', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  status: char('status', { length: 1 }).notNull().default('1'), // 1 가입 2 탈퇴
  account: varchar('account', { length: 64 })
    .notNull()
    .references(() => riotAccount.playerCode), // RiotAccount playerCode
  mainAccount: varchar('main_account', { length: 64 }),
  isMain: boolean('is_main').notNull().default(true),
  guildId: varchar('guild_id', { length: 128 }).notNull(),
  createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
  updateDate: timestamp('update_date', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  isDeleted: boolean('is_deleted').notNull().default(false),
}, (t) => [
  // 리플 저장의 select-then-insert가 동시 업로드에서 서로를 못 보므로,
  // 중복 등록의 최종 방어선은 이 유니크 인덱스다 (insertGuildMember의 ON CONFLICT target).
  uniqueIndex('uq_guild_member_guild_account').on(t.guildId, t.account),
]);

export type GuildMember = typeof guildMember.$inferSelect;
export type InsertGuildMember = typeof guildMember.$inferInsert;

export const summonerSpell = pgTable('summoner_spell', {
  id: integer('id').primaryKey(),
  key: varchar('key', { length: 64 }).notNull(),
  name: varchar('name', { length: 64 }).notNull(),
  createDate: timestamp('create_date').notNull().defaultNow(),
  updateDate: timestamp('update_date')
    .defaultNow()
    .$onUpdate(() => new Date()),
  isDeleted: boolean('is_deleted').notNull().default(false),
});

export type SummonerSpell = typeof summonerSpell.$inferSelect;

export const perks = pgTable('perks', {
  id: integer('id').primaryKey(),
  key: varchar('key', { length: 64 }).notNull(),
  icon: varchar('icon', { length: 255 }).notNull(),
  name: varchar('name', { length: 64 }).notNull(),
  createDate: timestamp('create_date').notNull().defaultNow(),
  updateDate: timestamp('update_date')
    .defaultNow()
    .$onUpdate(() => new Date()),
  isDeleted: boolean('is_deleted').notNull().default(false),
});

export type Perks = typeof perks.$inferSelect;

// --- relations 정의 ---
export const guildMemberRelations = relations(guildMember, ({ one }) => ({
  // guildMember.account 컬럼이 riotAccount.playerCode 컬럼을 참조
  riotAccount: one(riotAccount, {
    fields: [guildMember.account],
    references: [riotAccount.playerCode],
  }),
}));

export const riotAccountRelations = relations(riotAccount, ({ many }) => ({
  // 하나의 RiotAccount는 여러 GuildMember에 속할 수 있음
  guildMembers: many(guildMember),
}));

export const competitionRelations = relations(competition, ({ many }) => ({
  applications: many(competitionApplication),
  teams: many(competitionTeam),
}));

export const competitionApplicationRelations = relations(competitionApplication, ({ one }) => ({
  competition: one(competition, {
    fields: [competitionApplication.competitionId],
    references: [competition.id],
  }),
  riotAccount: one(riotAccount, {
    fields: [competitionApplication.playerCode],
    references: [riotAccount.playerCode],
  }),
}));

export const competitionTeamRelations = relations(competitionTeam, ({ one, many }) => ({
  competition: one(competition, {
    fields: [competitionTeam.competitionId],
    references: [competition.id],
  }),
  members: many(competitionTeamMember),
  matches: many(competitionMatchTeam),
}));

export const competitionTeamMemberRelations = relations(competitionTeamMember, ({ one }) => ({
  team: one(competitionTeam, {
    fields: [competitionTeamMember.teamId],
    references: [competitionTeam.id],
  }),
  riotAccount: one(riotAccount, {
    fields: [competitionTeamMember.playerCode],
    references: [riotAccount.playerCode],
  }),
}));

export const competitionMatchTeamRelations = relations(competitionMatchTeam, ({ one }) => ({
  customMatch: one(customMatch, {
    fields: [competitionMatchTeam.customMatchId],
    references: [customMatch.id],
  }),
  team: one(competitionTeam, {
    fields: [competitionMatchTeam.teamId],
    references: [competitionTeam.id],
  }),
}));

/**
 * 멤버 권한 테이블
 * - adminNormal, adminSuper는 guild_id가 null (전역 권한)
 * - 나머지는 guild_id 필수 (길드 스코프 권한)
 */
export const discordMemberRole = pgTable(
  'discord_member_role',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memberId: text('member_id')
      .notNull()
      .references(() => discordMember.id),
    role: varchar('role', { length: 32 }).notNull(),
    guildId: varchar('guild_id', { length: 128 }),
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
    updateDate: timestamp('update_date', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    isDeleted: boolean('is_deleted').notNull().default(false),
  },
  (table) => [
    unique('uq_member_guild').on(table.memberId, table.guildId),
    // 멤버 관리 목록 API: WHERE guild_id + ORDER BY update_date (uq_member_guild는 member_id 선행이라 못 씀)
    index('idx_dmr_guild_updated').on(table.guildId, table.updateDate),
  ],
);

export type DiscordMemberRole = typeof discordMemberRole.$inferSelect;
export type InsertDiscordMemberRole = typeof discordMemberRole.$inferInsert;

/**
 * 길드별 Discord 별명 테이블
 * - Discord↔Riot 매핑이 없어 웹 멤버 관리 화면에서 멤버를 guild 별명으로 식별하기 위한 저장소.
 * - (member, guild) 당 1행. 로그인/길드 조회 시점에 enrichWithNick으로 받은 nick을 upsert.
 * - 표시명 = nickname ?? discord_member.display_name ?? member_id.
 */
export const discordGuildMember = pgTable(
  'discord_guild_member',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memberId: text('member_id')
      .notNull()
      .references(() => discordMember.id),
    guildId: varchar('guild_id', { length: 128 }).notNull(),
    nickname: text('nickname'),
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
    updateDate: timestamp('update_date', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    isDeleted: boolean('is_deleted').notNull().default(false),
  },
  (table) => [unique('uq_discord_guild_member').on(table.memberId, table.guildId)],
);

export type DiscordGuildMember = typeof discordGuildMember.$inferSelect;
export type InsertDiscordGuildMember = typeof discordGuildMember.$inferInsert;

/** guild_audit_log 타입별 페이로드 (event_type에 따라 하나가 들어감) */
export type GuildAuditLogDetail =
  // eventType 'roleChange' — source 생략 시 웹 수동 부여/회수
  | { fromRole: string; toRole: string; source?: 'discordPermission' }
  | { gameId: string; source: 'web' | 'bot' } // eventType 'replayDelete'
  // eventType 'competitionOpen' | 'competitionClose' — 대회가 나중에 하드 삭제돼도 읽히도록 name 포함
  | { competitionId: number; name: string; source: 'web' | 'bot' }
  // eventType 'competitionDelete' — 동반 삭제된 경기의 id는 대회 참조가 끊겨 여기에만 남는다
  | {
      competitionId: number;
      name: string;
      deletedMatchIds: string[];
      deletedMatchCount: number;
      source: 'web' | 'bot';
    }
  // eventType 'competitionStatusChange' — 종료(CLOSED)로 가는 전이만 'competitionClose'로 남는다
  | { competitionId: number; name: string; from: string; to: string; source: 'web' | 'bot' }
  // eventType 'competitionUpdate'
  | {
      competitionId: number;
      name: string;
      changes: {
        name?: { from: string; to: string };
        approvalRequired?: { from: boolean; to: boolean };
      };
      source: 'web' | 'bot';
    }
  // eventType 'applicationDecide'
  | {
      competitionId: number;
      applicationId: number;
      playerCode: string;
      status: 'APPROVED' | 'REJECTED' | 'PENDING';
      source: 'web' | 'bot';
    }
  // eventType 'matchTeamAssign' — 정정 이력을 읽으려면 바꾸기 전 귀속도 있어야 한다
  | {
      competitionId: number;
      customMatchId: string;
      blueTeamId: number | null;
      redTeamId: number | null;
      prevBlueTeamId: number | null;
      prevRedTeamId: number | null;
      source: 'web' | 'bot';
    }
  // eventType 'matchGameTypeChange' — 경기 하나당 한 줄
  | {
      competitionId: number;
      customMatchId: string;
      from: string;
      to: string;
      source: 'web' | 'bot';
    };

/**
 * 길드 관리 행위 통합 감사 로그 (append-only)
 * - "누가 무엇을 언제 했는지" = 이벤트 이력. 상태 테이블(discord_member_role, custom_match 등)은
 *   마지막 값만 남아 행위자·이력이 유실되므로 별도 로그 테이블로 분리 (TRC-221 결정 #2).
 * - 로그 종류마다 테이블을 늘리지 않고 통합: 공통 컬럼 + 타입별 페이로드는 detail(jsonb).
 *   (기존 discord_member_role_log는 마이그레이션 010에서 이 테이블로 흡수됨)
 * - INSERT 전용. update/soft-delete 없음.
 */
export const guildAuditLog = pgTable(
  'guild_audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guildId: varchar('guild_id', { length: 128 }).notNull(),
    eventType: varchar('event_type', { length: 32 }).notNull(), // 'roleChange' | 'replayDelete' | 'competitionOpen' | 'competitionClose' | 'competitionStatusChange' | 'competitionUpdate' | 'competitionDelete' | 'applicationDecide' | 'matchTeamAssign' | 'matchGameTypeChange'
    actorMemberId: text('actor_member_id').notNull(), // 행위자 Discord id (미상이면 'bot')
    targetMemberId: text('target_member_id'), // 대상 멤버 (roleChange), 없으면 NULL
    detail: jsonb('detail').$type<GuildAuditLogDetail>().notNull(),
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_gal_guild_created').on(table.guildId, table.createDate),
    index('idx_gal_guild_target_created').on(table.guildId, table.targetMemberId, table.createDate),
  ],
);

export type GuildAuditLog = typeof guildAuditLog.$inferSelect;
export type InsertGuildAuditLog = typeof guildAuditLog.$inferInsert;

export const systemConfig = pgTable('system_config', {
  key: varchar('key', { length: 128 }).primaryKey(),
  value: text('value').notNull(),
  description: text('description'),
  updateDate: timestamp('update_date', { withTimezone: true }).notNull().defaultNow(),
});

export type SystemConfig = typeof systemConfig.$inferSelect;
export type InsertSystemConfig = typeof systemConfig.$inferInsert;

/**
 * MMR / 상대전적 지표 테이블
 * 한 row = 한 경기의 한 참가자(player-game). 정상 경기 = 10 row.
 * 원천 = replay.raw_data(JSONB 배열). 값은 변환값 저장(game_team blue/red, position enum, game_result 1/0).
 * 자연키 = (custom_match_id, puuid). raw 49 + 파생 14 + 파이프라인.
 */
// raw 지표: nullable INTEGER (키 누락·구포맷 대응)
const metricRaw = (name: string) => integer(name);

export const mmrParticipantMetric = pgTable(
  'mmr_participant_metric',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    // 식별 / 메타
    customMatchId: varchar('custom_match_id', { length: 255 }).notNull(), // = replay.replay_code
    puuid: varchar('puuid', { length: 128 }).notNull(),
    // 실제 계정 식별자 (병합 없음 — TRC-243 A안. match_participant.player_code와 동일 규칙).
    // 자연키는 puuid라 nullable 유지. 본계정 단위 식별은 조회 시 subAccountLink 헬퍼로 해석.
    playerCode: varchar('player_code', { length: 64 }),
    guildId: varchar('guild_id', { length: 128 }).notNull(),
    season: varchar('season', { length: 32 }).notNull(),
    // 1=일반내전/2=스크림/3=예선/4=본선. custom_match 값 복제 — H2H·MMR 조회가 custom_match 조인 없이 유형을 거르기 위함
    gameType: char('game_type', { length: 1 }).notNull().default('1'),
    championId: varchar('champion_id', { length: 16 }), // SKIN→champion.id (실패 시 NULL)
    gameTeam: varchar('game_team', { length: 8 }).notNull(), // blue/red
    position: varchar('position', { length: 8 }).notNull(), // TOP/JUG/MID/ADC/SUP
    gameResult: smallint('game_result').notNull(), // 1/0
    playedDate: timestamp('played_date', { withTimezone: true }).notNull(), // 업로드 시각
    // raw 49 (nullable)
    kills: metricRaw('kills'),
    deaths: metricRaw('deaths'),
    assists: metricRaw('assists'),
    doubleKills: metricRaw('double_kills'),
    tripleKills: metricRaw('triple_kills'),
    quadraKills: metricRaw('quadra_kills'),
    pentaKills: metricRaw('penta_kills'),
    killingSprees: metricRaw('killing_sprees'),
    largestKillingSpree: metricRaw('largest_killing_spree'),
    goldEarned: metricRaw('gold_earned'),
    ccTime: metricRaw('cc_time'),
    gameDuration: metricRaw('game_duration'),
    damageToChampions: metricRaw('damage_to_champions'),
    damageTaken: metricRaw('damage_taken'),
    damageSelfMitigated: metricRaw('damage_self_mitigated'),
    visionScore: metricRaw('vision_score'),
    wardsPlaced: metricRaw('wards_placed'),
    wardsKilled: metricRaw('wards_killed'),
    detectorWardsPlaced: metricRaw('detector_wards_placed'),
    controlWardsBought: metricRaw('control_wards_bought'),
    minionsKilled: metricRaw('minions_killed'),
    neutralMinionsKilled: metricRaw('neutral_minions_killed'),
    timeSpentDead: metricRaw('time_spent_dead'),
    longestTimeLiving: metricRaw('longest_time_living'),
    damageToTurrets: metricRaw('damage_to_turrets'),
    damageToObjectives: metricRaw('damage_to_objectives'),
    dragonKills: metricRaw('dragon_kills'),
    baronKills: metricRaw('baron_kills'),
    heraldKills: metricRaw('herald_kills'),
    hordeKills: metricRaw('horde_kills'),
    lastTakedownTime: metricRaw('last_takedown_time'),
    turretsKilled: metricRaw('turrets_killed'),
    turretTakedowns: metricRaw('turret_takedowns'),
    level: metricRaw('level'),
    exp: metricRaw('exp'),
    turretPlatesDestroyed: metricRaw('turret_plates_destroyed'),
    takedownsUnderTurret: metricRaw('takedowns_under_turret'),
    takedownsBefore15Min: metricRaw('takedowns_before_15min'),
    jungleCsOwn: metricRaw('jungle_cs_own'),
    jungleCsEnemy: metricRaw('jungle_cs_enemy'),
    damageToEpicMonsters: metricRaw('damage_to_epic_monsters'),
    objectivesStolen: metricRaw('objectives_stolen'),
    barracksKilled: metricRaw('barracks_killed'),
    healOnTeammates: metricRaw('heal_on_teammates'),
    shieldOnTeammates: metricRaw('shield_on_teammates'),
    enemyMissingPings: metricRaw('enemy_missing_pings'),
    retreatPings: metricRaw('retreat_pings'),
    onMyWayPings: metricRaw('on_my_way_pings'),
    commandPings: metricRaw('command_pings'),
    // 파생 14 (nullable NUMERIC) — Drizzle numeric은 string 추론
    goldPerMin: numeric('gold_per_min'),
    dpm: numeric('dpm'),
    damageTakenPerMin: numeric('damage_taken_per_min'),
    ccTimePerMin: numeric('cc_time_per_min'),
    expPerMin: numeric('exp_per_min'),
    damageToTurretsPerMin: numeric('damage_to_turrets_per_min'),
    csPerMin: numeric('cs_per_min'),
    wardsPlacedPerMin: numeric('wards_placed_per_min'),
    wardsKilledPerMin: numeric('wards_killed_per_min'),
    kda: numeric('kda'),
    damageTakenPerDeath: numeric('damage_taken_per_death'),
    damageDealtPerDeath: numeric('damage_dealt_per_death'),
    deadTimePct: numeric('dead_time_pct'),
    laneGoldDiff: numeric('lane_gold_diff'),
    // 파이프라인
    isMmrEligible: boolean('is_mmr_eligible').notNull().default(true),
    isDeleted: boolean('is_deleted').notNull().default(false),
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
    updateDate: timestamp('update_date', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    unique('uq_mmr_participant_metric_match_puuid').on(t.customMatchId, t.puuid),
    index('idx_mpm_guild_season_played').on(t.guildId, t.season, t.playedDate),
    index('idx_mpm_custom_match').on(t.customMatchId),
    index('idx_mpm_puuid_season').on(t.puuid, t.season),
    index('idx_mpm_guild_player').on(t.guildId, t.playerCode),
  ],
);

export type MmrParticipantMetric = typeof mmrParticipantMetric.$inferSelect;
export type InsertMmrParticipantMetric = typeof mmrParticipantMetric.$inferInsert;

/**
 * 토너먼트 프로바이더 (Riot Tournament API provider 등록 결과).
 * dev 키 24h 만료 → 재등록 필요. 보통 활성 1행이지만 재등록 이력이 쌓일 수 있어 serial PK 유지.
 * provider_id는 Riot이 발급한 id.
 */
export const tournamentProvider = pgTable('tournament_provider', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  providerId: integer('provider_id').notNull(), // Riot provider id
  region: varchar('region', { length: 8 }).notNull(), // KR
  callbackUrl: varchar('callback_url', { length: 512 }).notNull(),
  createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
  updateDate: timestamp('update_date', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  isDeleted: boolean('is_deleted').notNull().default(false),
});

export type TournamentProvider = typeof tournamentProvider.$inferSelect;
export type InsertTournamentProvider = typeof tournamentProvider.$inferInsert;

/**
 * 토너먼트 (Riot Tournament API tournament 등록 결과). provider 하위.
 * tournament_id는 Riot이 발급한 id.
 */
export const tournament = pgTable('tournament', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  tournamentId: integer('tournament_id').notNull(), // Riot tournament id
  providerId: integer('provider_id').notNull(), // Riot provider id
  name: varchar('name', { length: 128 }).notNull(),
  createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
  updateDate: timestamp('update_date', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  isDeleted: boolean('is_deleted').notNull().default(false),
});

export type Tournament = typeof tournament.$inferSelect;
export type InsertTournament = typeof tournament.$inferInsert;

/**
 * 토너먼트 코드. Riot Tournament API로 선발급한 코드 1개 = 1행.
 * status: PENDING(발급됨/미사용) → COMPLETED(경기 완료·적재됨) / INVALID(무효).
 * custom_match_id는 콜백/폴링으로 경기가 적재될 때 채워짐(발급 시점엔 NULL).
 * metadata는 코드에 임베드한 자체 메타(길드·경기 설정 등).
 * game_type은 발급 시 지정한 경기 유형(1=일반내전/2=스크림/3=예선/4=본선) — MVP raw-only에선 코드에만 기록,
 * 추후 raw→정규화 승격 시 custom_match.game_type으로 전파.
 */
export const tournamentCode = pgTable(
  'tournament_code',
  {
    code: varchar('code', { length: 128 }).primaryKey(),
    tournamentId: integer('tournament_id').notNull(),
    guildId: varchar('guild_id', { length: 128 }).notNull(),
    gameType: char('game_type', { length: 1 }).notNull().default('1'), // 1=일반내전/2=스크림/3=예선/4=본선
    customMatchId: varchar('custom_match_id', { length: 255 }), // 사용 후 match-v5 matchId 기록 (raw-only라 custom_match 행은 없음)
    metadata: jsonb('metadata'),
    status: varchar('status', { length: 16 }).notNull().default('PENDING'),
    issuedDate: timestamp('issued_date', { withTimezone: true }).notNull().defaultNow(), // 발급 시각
    usedDate: timestamp('used_date', { withTimezone: true }), // 사용(경기 완료) 시각
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
    updateDate: timestamp('update_date', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    isDeleted: boolean('is_deleted').notNull().default(false),
  },
  (t) => [
    // 폴백 폴링: PENDING 코드를 issued_date 기준으로 조회.
    index('idx_tournament_code_status_issued').on(t.status, t.issuedDate),
    // 길드별 코드 조회.
    index('idx_tournament_code_guild').on(t.guildId),
    // 적재된 경기 → 코드 역조회.
    index('idx_tournament_code_custom_match').on(t.customMatchId),
  ],
);

export type TournamentCode = typeof tournamentCode.$inferSelect;
export type InsertTournamentCode = typeof tournamentCode.$inferInsert;

/**
 * 밴픽 밴 정보. Match-V5 info.teams[].bans[] → 1밴 = 1행.
 * champion_id는 champion.id(varchar) 관례를 따름 — 밴 없음(-1)이면 NULL(FK 미설정).
 * team=blue/red, ban_order=pickTurn.
 * ⚠️ MVP raw-only 결정(2026-07-15)으로 미사용 — 쓰기·읽기 경로 없음.
 *    dev DB에만 기존 테이블이 남아 있고, 운영 DB엔 미생성(011에서 제외).
 *    추후 raw→정규화 승격 시 마이그레이션과 함께 사용 재개.
 */
export const matchBan = pgTable(
  'match_ban',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    customMatchId: varchar('custom_match_id', { length: 255 })
      .notNull()
      .references(() => customMatch.id),
    team: varchar('team', { length: 8 }).notNull(), // blue/red
    championId: varchar('champion_id', { length: 16 }), // champion.id, 밴 없음이면 NULL
    banOrder: integer('ban_order').notNull(), // pickTurn
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
    updateDate: timestamp('update_date', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    isDeleted: boolean('is_deleted').notNull().default(false),
  },
  (t) => [
    index('idx_match_ban_custom_match').on(t.customMatchId),
    unique('uq_match_ban_match_team_order').on(t.customMatchId, t.team, t.banOrder),
  ],
);

export type MatchBan = typeof matchBan.$inferSelect;
export type InsertMatchBan = typeof matchBan.$inferInsert;

/**
 * Match-V5 원본 보존 (replay.raw_data 패턴).
 * MVP raw-only 결정(2026-07-15): 토너먼트코드 적재는 이 테이블에만 저장한다.
 * 정규화(custom_match/match_participant/metric/match_ban)는 하지 않고,
 * 필요한 지표는 나중에 raw에서 backfill로 정규화 테이블에 승격한다.
 * 따라서 custom_match FK 없이 match-v5 matchId를 직접 키로 쓰는 독립 테이블.
 * timeline_json은 별도 API 호출이라 실패 시 NULL 허용(적재를 막지 않음, 추후 backfill 가능).
 * source: 적재 출처 구분 — 현재 TOURNAMENT(대회), 추후 일반내전 등 확장 대비.
 */
export const matchV5Raw = pgTable(
  'match_v5_raw',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    matchId: varchar('match_id', { length: 255 })
      .notNull()
      .unique('uq_match_v5_raw_match'), // match-v5 matchId (예: KR_123...) — 멱등 키
    guildId: varchar('guild_id', { length: 128 })
      .notNull()
      .references(() => guild.id),
    source: varchar('source', { length: 16 }).notNull().default('TOURNAMENT'),
    matchJson: jsonb('match_json').notNull(), // match-v5 응답 원본 전체
    timelineJson: jsonb('timeline_json'), // match-v5 timeline 원본(조회 실패 시 NULL)
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
    updateDate: timestamp('update_date', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    isDeleted: boolean('is_deleted').notNull().default(false),
  },
  (t) => [index('idx_match_v5_raw_guild').on(t.guildId)],
);

export type MatchV5Raw = typeof matchV5Raw.$inferSelect;
export type InsertMatchV5Raw = typeof matchV5Raw.$inferInsert;

export const post = pgTable('post', {
  id: serial('id').primaryKey(),
  category: varchar('category', { length: 16 }).notNull(),
  title: varchar('title', { length: 200 }).notNull(),
  content: text('content').notNull(),
  isPublished: boolean('is_published').notNull().default(false),
  publishDate: timestamp('publish_date', { withTimezone: true }),
  sortOrder: integer('sort_order'),
  authorId: varchar('author_id', { length: 64 }).notNull(),
  createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
  updateDate: timestamp('update_date', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  isDeleted: boolean('is_deleted').notNull().default(false),
});

export type Post = typeof post.$inferSelect;
export type InsertPost = typeof post.$inferInsert;

// ── MMR ──
// mmr_match_results · mmr_user_summary · mmr_baselines는 gmok_mmr 레포의 마이그레이션이 관리한다.
// 여기 정의는 백엔드가 읽고 쓰기 위한 것이라 이 레포 migrations에서 만들거나 바꾸지 않는다.
const mmrNumber = (name: string) => numeric(name, { mode: 'number' });

export const mmrMatchResult = pgTable(
  'mmr_match_results',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    guildId: varchar('guild_id', { length: 128 }).notNull(),
    season: varchar('season', { length: 64 }).notNull(),
    replayCode: varchar('replay_code', { length: 128 }).notNull(),
    playerCode: varchar('player_code', { length: 64 }),
    championId: varchar('champion_id', { length: 16 }),
    team: varchar('team', { length: 8 }),
    position: varchar('position', { length: 16 }).notNull(),
    // 타임존 없는 컬럼에 UTC 벽시계 시각으로 저장한다(gmok_mmr 전체 계산과 같은 규칙).
    playedAt: timestamp('played_at', { withTimezone: false }),
    gameResult: integer('game_result').notNull(),
    kills: integer('kills'),
    deaths: integer('deaths'),
    assists: integer('assists'),
    gold: integer('gold'),
    ccTime: integer('cc_time'),
    gameDuration: mmrNumber('game_duration'),
    damageToChampions: integer('damage_to_champions'),
    damageTaken: integer('damage_taken'),
    visionScore: integer('vision_score'),
    visionBought: integer('vision_bought'),
    pentaKills: integer('penta_kills'),
    goldPerMin: mmrNumber('gold_per_min'),
    dpm: mmrNumber('dpm'),
    damageTakenPerMin: mmrNumber('damage_taken_per_min'),
    ccTimePerMin: mmrNumber('cc_time_per_min'),
    kda: mmrNumber('kda'),
    damageTakenPerDeath: mmrNumber('damage_taken_per_death'),
    damageDealtPerDeath: mmrNumber('damage_dealt_per_death'),
    rawGameImpact: mmrNumber('raw_game_impact'),
    gameImpact: mmrNumber('game_impact'),
    gameImpactWinlossNorm: mmrNumber('game_impact_winloss_norm'),
    gameNPersonContribution: mmrNumber('game_n_person_contribution'),
    gameImpactVsOpponent: mmrNumber('game_impact_vs_opponent'),
    preGamePosMmr: integer('pre_game_pos_mmr'),
    expectedScore: mmrNumber('expected_score'),
    actualScore: mmrNumber('actual_score'),
    relativeFactor: mmrNumber('relative_factor'),
    personalFactor: mmrNumber('personal_factor'),
    finalFactor: mmrNumber('final_factor'),
    mmrChange: integer('mmr_change'),
    posCumulativeMmr: integer('pos_cumulative_mmr'),
    totalMmr: integer('total_mmr'),
    baselineSeason: varchar('baseline_season', { length: 64 }),
    baselineVersion: varchar('baseline_version', { length: 64 }),
    calculatedAt: timestamp('calculated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_mmr_match_results_game_player').on(t.guildId, t.replayCode, t.playerCode),
  ],
);

export const mmrUserSummary = pgTable(
  'mmr_user_summary',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    guildId: varchar('guild_id', { length: 128 }).notNull(),
    season: varchar('season', { length: 64 }).notNull(),
    playerCode: varchar('player_code', { length: 64 }).notNull(),
    totalMmr: mmrNumber('total_mmr'),
    totalGames: integer('total_games'),
    overallWinrate: mmrNumber('overall_winrate'),
    topMmr: mmrNumber('top_mmr'),
    topWinrate: mmrNumber('top_winrate'),
    topGames: integer('top_games'),
    jugMmr: mmrNumber('jug_mmr'),
    jugWinrate: mmrNumber('jug_winrate'),
    jugGames: integer('jug_games'),
    midMmr: mmrNumber('mid_mmr'),
    midWinrate: mmrNumber('mid_winrate'),
    midGames: integer('mid_games'),
    adcMmr: mmrNumber('adc_mmr'),
    adcWinrate: mmrNumber('adc_winrate'),
    adcGames: integer('adc_games'),
    supMmr: mmrNumber('sup_mmr'),
    supWinrate: mmrNumber('sup_winrate'),
    supGames: integer('sup_games'),
    positionReport: jsonb('position_report').notNull().default({}),
    calculatedAt: timestamp('calculated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_mmr_user_summary_guild_player_season').on(t.guildId, t.playerCode, t.season),
  ],
);

export const mmrBaselines = pgTable('mmr_baselines', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  season: varchar('season', { length: 64 }).notNull(),
  baselineVersion: varchar('baseline_version', { length: 64 }).notNull(),
  isActive: boolean('is_active').notNull().default(false),
  mmrBaseline: jsonb('mmr_baseline').notNull(),
  gameImpactBaseline: jsonb('game_impact_baseline').notNull(),
  metadata: jsonb('metadata').notNull().default({}),
  matchCount: integer('match_count'),
  playerGameRowCount: integer('player_game_row_count'),
  calculatedAt: timestamp('calculated_at', { withTimezone: true }),
  savedAt: timestamp('saved_at', { withTimezone: true }).notNull().defaultNow(),
});

/** MMR 일일 배치 실행 기록. 마지막 done 행의 cutoff_to가 다음 구간의 시작이다. */
export const mmrBatchRun = pgTable(
  'mmr_batch_run',
  {
    id: serial('id').primaryKey(),
    cutoffFrom: timestamp('cutoff_from', { withTimezone: true }).notNull(),
    cutoffTo: timestamp('cutoff_to', { withTimezone: true }).notNull(),
    status: varchar('status', { length: 16 }).notNull(), // running / done / aborted / seed
    guildSeasons: integer('guild_seasons').notNull().default(0),
    processedMatches: integer('processed_matches').notNull().default(0),
    skippedMatches: jsonb('skipped_matches').notNull().default([]),
    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [index('idx_mmr_batch_run_status_cutoff').on(t.status, t.cutoffTo)],
);

export type MmrBatchRun = typeof mmrBatchRun.$inferSelect;

export const donation = pgTable(
  'donation',
  {
    id: serial('id').primaryKey(),
    discordMemberId: varchar('discord_member_id', { length: 64 }).notNull(),
    amount: integer('amount').notNull(),
    message: varchar('message', { length: 100 }),
    depositorName: varchar('depositor_name', { length: 20 }).notNull(),
    displayName: varchar('display_name', { length: 20 }),
    isAnonymous: boolean('is_anonymous').notNull(),
    status: varchar('status', { length: 16 }).notNull().default('pending'),
    processedBy: varchar('processed_by', { length: 64 }),
    processedDate: timestamp('processed_date', { withTimezone: true }),
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_donation_status_create_date').on(t.status, t.createDate),
    index('idx_donation_member_status').on(t.discordMemberId, t.status),
  ],
);

export type Donation = typeof donation.$inferSelect;

export const riotLink = pgTable('riot_link', {
  discordMemberId: varchar('discord_member_id', { length: 64 }).primaryKey(),
  apiPuuid: varchar('api_puuid', { length: 128 }).notNull().unique(),
  riotName: varchar('riot_name', { length: 128 }).notNull(),
  riotNameTag: varchar('riot_name_tag', { length: 128 }).notNull(),
  mainPosition: varchar('main_position', { length: 8 }).notNull(),
  subPositions: varchar('sub_positions', { length: 8 }).array().notNull().default([]),
  verifiedDate: timestamp('verified_date', { withTimezone: true }).notNull().defaultNow(),
  soloTier: varchar('solo_tier', { length: 16 }),
  soloDivision: varchar('solo_division', { length: 4 }),
  soloLp: integer('solo_lp'),
  peakTier: varchar('peak_tier', { length: 16 }),
  peakAchievedDate: timestamp('peak_achieved_date', { withTimezone: true }),
  rankUpdateDate: timestamp('rank_update_date', { withTimezone: true }),
  profileIconId: integer('profile_icon_id'),
  updateDate: timestamp('update_date', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export type RiotLink = typeof riotLink.$inferSelect;

export const riotLinkChallenge = pgTable(
  'riot_link_challenge',
  {
    discordMemberId: varchar('discord_member_id', { length: 64 }).primaryKey(),
    apiPuuid: varchar('api_puuid', { length: 128 }).notNull(),
    riotName: varchar('riot_name', { length: 128 }).notNull(),
    riotNameTag: varchar('riot_name_tag', { length: 128 }).notNull(),
    mainPosition: varchar('main_position', { length: 8 }).notNull(),
    subPositions: varchar('sub_positions', { length: 8 }).array().notNull().default([]),
    iconId: integer('icon_id').notNull(),
    profileIconId: integer('profile_icon_id'),
    expiresDate: timestamp('expires_date', { withTimezone: true }).notNull(),
    lastCheckedDate: timestamp('last_checked_date', { withTimezone: true }),
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('uq_riot_link_challenge_api_puuid_icon').on(t.apiPuuid, t.iconId)],
);

export type RiotLinkChallenge = typeof riotLinkChallenge.$inferSelect;

export const riotPuuidMap = pgTable('riot_puuid_map', {
  puuid: varchar('puuid', { length: 128 }).primaryKey(),
  apiPuuid: varchar('api_puuid', { length: 128 }).notNull().unique(),
  createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
  updateDate: timestamp('update_date', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const recruitSchedule = pgTable(
  'recruit_schedule',
  {
    id: serial('id').primaryKey(),
    guildId: varchar('guild_id', { length: 128 }).notNull(),
    title: varchar('title', { length: 30 }).notNull(),
    positionMode: varchar('position_mode', { length: 8 }).notNull(),
    series: varchar('series', { length: 8 }).notNull(),
    banPick: varchar('ban_pick', { length: 10 }).notNull(),
    days: varchar('days', { length: 3 }).array().notNull(),
    startTime: varchar('start_time', { length: 5 }).notNull(),
    minTier: varchar('min_tier', { length: 16 }),
    maxTier: varchar('max_tier', { length: 16 }),
    minGames: smallint('min_games').notNull().default(0),
    prizeGiver: varchar('prize_giver', { length: 20 }),
    prizeItem: varchar('prize_item', { length: 30 }),
    isActive: boolean('is_active').notNull().default(true),
    lastPostDate: date('last_post_date', { mode: 'string' }),
    createdBy: varchar('created_by', { length: 64 }).notNull(),
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
    updateDate: timestamp('update_date', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    isDeleted: boolean('is_deleted').notNull().default(false),
  },
  (t) => [index('idx_recruit_schedule_guild').on(t.guildId).where(sql`${t.isDeleted} = false`)],
);

export type RecruitSchedule = typeof recruitSchedule.$inferSelect;

export const recruit = pgTable(
  'recruit',
  {
    id: serial('id').primaryKey(),
    guildId: varchar('guild_id', { length: 128 }).notNull(),
    scheduleId: integer('schedule_id').references(() => recruitSchedule.id),
    title: varchar('title', { length: 30 }).notNull(),
    recruitType: varchar('recruit_type', { length: 8 }).notNull(),
    positionMode: varchar('position_mode', { length: 8 }),
    series: varchar('series', { length: 8 }),
    banPick: varchar('ban_pick', { length: 10 }),
    aramSize: smallint('aram_size'),
    customSize: smallint('custom_size'),
    startMode: varchar('start_mode', { length: 8 }).notNull(),
    startDate: timestamp('start_date', { withTimezone: true }),
    closeDate: timestamp('close_date', { withTimezone: true }).notNull(),
    minTier: varchar('min_tier', { length: 16 }),
    maxTier: varchar('max_tier', { length: 16 }),
    minGames: smallint('min_games').notNull().default(0),
    prizeGiver: varchar('prize_giver', { length: 20 }),
    prizeItem: varchar('prize_item', { length: 30 }),
    teamCount: smallint('team_count').notNull().default(1),
    waitOpen: boolean('wait_open').notNull().default(false),
    entrySeq: integer('entry_seq').notNull().default(0),
    confirmDate: timestamp('confirm_date', { withTimezone: true }),
    endMatchId: varchar('end_match_id', { length: 255 }),
    createdBy: varchar('created_by', { length: 64 }).notNull(),
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
    updateDate: timestamp('update_date', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index('idx_recruit_guild_close').on(t.guildId, t.closeDate),
    uniqueIndex('uq_recruit_end_match')
      .on(t.endMatchId)
      .where(sql`${t.endMatchId} IS NOT NULL`),
  ],
);

export type Recruit = typeof recruit.$inferSelect;

export const recruitEntry = pgTable(
  'recruit_entry',
  {
    id: serial('id').primaryKey(),
    recruitId: integer('recruit_id')
      .notNull()
      .references(() => recruit.id, { onDelete: 'cascade' }),
    memberId: varchar('member_id', { length: 64 }).notNull(),
    lane: varchar('lane', { length: 4 }),
    teamNo: smallint('team_no'),
    seq: integer('seq').notNull(),
    applyDate: timestamp('apply_date', { withTimezone: true }).notNull().defaultNow(),
    cancelDate: timestamp('cancel_date', { withTimezone: true }),
    cancelReason: varchar('cancel_reason', { length: 50 }),
    cancelledBy: varchar('cancelled_by', { length: 64 }),
  },
  (t) => [
    uniqueIndex('uq_recruit_entry_active_member')
      .on(t.recruitId, t.memberId)
      .where(sql`${t.cancelDate} IS NULL`),
    index('idx_recruit_entry_active_member')
      .on(t.memberId)
      .where(sql`${t.cancelDate} IS NULL`),
  ],
);

export type RecruitEntry = typeof recruitEntry.$inferSelect;

export const recruitLog = pgTable(
  'recruit_log',
  {
    id: serial('id').primaryKey(),
    recruitId: integer('recruit_id')
      .notNull()
      .references(() => recruit.id, { onDelete: 'cascade' }),
    eventType: varchar('event_type', { length: 16 }).$type<RecruitLogType>().notNull(),
    actorMemberId: varchar('actor_member_id', { length: 64 }),
    targetMemberId: varchar('target_member_id', { length: 64 }),
    detail: jsonb('detail').$type<Record<string, unknown>>(),
    createDate: timestamp('create_date', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_recruit_log_recruit').on(t.recruitId, t.id)],
);

export type InsertRecruitLog = typeof recruitLog.$inferInsert;

export const recruitMatch = pgTable(
  'recruit_match',
  {
    recruitId: integer('recruit_id')
      .notNull()
      .references(() => recruit.id, { onDelete: 'cascade' }),
    matchKey: varchar('match_key', { length: 16 }).notNull(),
    teamA: smallint('team_a'),
    teamB: smallint('team_b'),
    winnerTeam: smallint('winner_team'),
    customMatchId: varchar('custom_match_id', { length: 255 }),
    skipMatchIds: varchar('skip_match_ids', { length: 255 }).array().notNull().default([]),
    decidedBy: varchar('decided_by', { length: 64 }),
    decideDate: timestamp('decide_date', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.recruitId, t.matchKey] }),
    uniqueIndex('uq_recruit_match_custom')
      .on(t.customMatchId)
      .where(sql`${t.customMatchId} IS NOT NULL`),
  ],
);

export type RecruitMatch = typeof recruitMatch.$inferSelect;
