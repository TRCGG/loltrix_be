-- 게임모집. 정기 내전은 삭제해도 이미 올린 글이 schedule_id로 가리키므로 소프트 삭제한다.
-- last_post_date는 마지막으로 글을 올린 회차의 시작일(KST)이다. 시작 시각을 바꿔도 같은 날 회차가
-- 두 번 올라오지 않고, 올린 글을 지워도 그 회차가 다시 올라오지 않게 하는 기준이다.
CREATE TABLE IF NOT EXISTS recruit_schedule (
  id              SERIAL        PRIMARY KEY,
  guild_id        VARCHAR(128)  NOT NULL,
  title           VARCHAR(30)   NOT NULL,
  position_mode   VARCHAR(8)    NOT NULL,
  series          VARCHAR(8)    NOT NULL,
  ban_pick        VARCHAR(10)   NOT NULL,
  days            VARCHAR(3)[]  NOT NULL,
  start_time      VARCHAR(5)    NOT NULL,
  min_tier        VARCHAR(16),
  max_tier        VARCHAR(16),
  min_games       SMALLINT      NOT NULL DEFAULT 0,
  prize_giver     VARCHAR(20),
  prize_item      VARCHAR(30),
  is_active       BOOLEAN       NOT NULL DEFAULT TRUE,
  last_post_date  DATE,
  created_by      VARCHAR(64)   NOT NULL,
  create_date     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  update_date     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  is_deleted      BOOLEAN       NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_recruit_schedule_guild ON recruit_schedule (guild_id) WHERE is_deleted = FALSE;

-- team_count·wait_open은 한 번 늘거나 열리면 되돌리지 않는다. 팀원이 모두 취소해도 그 팀 번호는 남고,
-- 1팀이 한 번 다 찬 뒤에는 빈자리가 생겨도 대기 칸이 열린 채로 둔다.
-- confirm_date(확정)도 1팀이 처음 다 찬 시각이라 취소로 빈자리가 생겨도 되돌리지 않는다.
-- custom_size는 내전 인원(10·20·40)이다. 20·40명은 처음부터 5인 팀을 team_count만큼 두고 대기 칸이 없다.
-- end_match_id는 모집을 종료시킨 리플(custom_match)이다. 리플로 종료하면 close_date를 그 리플이 올라온 시각으로 당긴다.
CREATE TABLE IF NOT EXISTS recruit (
  id              SERIAL        PRIMARY KEY,
  guild_id        VARCHAR(128)  NOT NULL,
  schedule_id     INTEGER       REFERENCES recruit_schedule (id),
  title           VARCHAR(30)   NOT NULL,
  recruit_type    VARCHAR(8)    NOT NULL,
  position_mode   VARCHAR(8),
  series          VARCHAR(8),
  ban_pick        VARCHAR(10),
  aram_size       SMALLINT,
  custom_size     SMALLINT,
  start_mode      VARCHAR(8)    NOT NULL,
  start_date      TIMESTAMPTZ,
  close_date      TIMESTAMPTZ   NOT NULL,
  min_tier        VARCHAR(16),
  max_tier        VARCHAR(16),
  min_games       SMALLINT      NOT NULL DEFAULT 0,
  prize_giver     VARCHAR(20),
  prize_item      VARCHAR(30),
  team_count      SMALLINT      NOT NULL DEFAULT 1,
  wait_open       BOOLEAN       NOT NULL DEFAULT FALSE,
  entry_seq       INTEGER       NOT NULL DEFAULT 0,
  confirm_date    TIMESTAMPTZ,
  end_match_id    VARCHAR(255),
  created_by      VARCHAR(64)   NOT NULL,
  create_date     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  update_date     TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recruit_guild_close ON recruit (guild_id, close_date);
CREATE UNIQUE INDEX IF NOT EXISTS uq_recruit_end_match ON recruit (end_match_id) WHERE end_match_id IS NOT NULL;

-- team_no가 NULL이면 대기 칸이다. 취소해도 행을 지우지 않고 cancel_date를 채운다.
-- cancelled_by는 운영진이 남의 신청을 취소했을 때만 채운다.
CREATE TABLE IF NOT EXISTS recruit_entry (
  id              SERIAL        PRIMARY KEY,
  recruit_id      INTEGER       NOT NULL REFERENCES recruit (id) ON DELETE CASCADE,
  member_id       VARCHAR(64)   NOT NULL,
  lane            VARCHAR(4),
  team_no         SMALLINT,
  seq             INTEGER       NOT NULL,
  apply_date      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  cancel_date     TIMESTAMPTZ,
  cancel_reason   VARCHAR(50),
  cancelled_by    VARCHAR(64)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_recruit_entry_active_member
  ON recruit_entry (recruit_id, member_id) WHERE cancel_date IS NULL;
CREATE INDEX IF NOT EXISTS idx_recruit_entry_active_member
  ON recruit_entry (member_id) WHERE cancel_date IS NULL;

-- 모집 참가 로그. actor_member_id가 NULL이면 서버가 한 일(대기 승격·팀 확정·모집 확정·대진 추첨·리플로 난 경기 결과·종료·정기 내전 게시)이다.
-- 마감은 close_date로 정해지므로 저장하지 않고 조회할 때 붙인다.
CREATE TABLE IF NOT EXISTS recruit_log (
  id                SERIAL        PRIMARY KEY,
  recruit_id        INTEGER       NOT NULL REFERENCES recruit (id) ON DELETE CASCADE,
  event_type        VARCHAR(16)   NOT NULL,
  actor_member_id   VARCHAR(64),
  target_member_id  VARCHAR(64),
  detail            JSONB,
  create_date       TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recruit_log_recruit ON recruit_log (recruit_id, id);

-- 20·40명 내전의 대진표. 추첨 때 모든 칸을 만들고, team_a·team_b는 1판만 채운다(그 뒤 칸 팀은 앞 칸 결과로 정해진다).
-- decided_by가 NULL인데 결과가 있으면 리플(custom_match_id)로 정해진 것이다.
-- skip_match_ids는 진행자가 리플 결과를 고치거나 비운 칸에서 다시 쓰지 않을 리플이다.
CREATE TABLE IF NOT EXISTS recruit_match (
  recruit_id        INTEGER       NOT NULL REFERENCES recruit (id) ON DELETE CASCADE,
  match_key         VARCHAR(16)   NOT NULL,
  team_a            SMALLINT,
  team_b            SMALLINT,
  winner_team       SMALLINT,
  custom_match_id   VARCHAR(255),
  skip_match_ids    VARCHAR(255)[] NOT NULL DEFAULT '{}',
  decided_by        VARCHAR(64),
  decide_date       TIMESTAMPTZ,
  PRIMARY KEY (recruit_id, match_key)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_recruit_match_custom
  ON recruit_match (custom_match_id) WHERE custom_match_id IS NOT NULL;
