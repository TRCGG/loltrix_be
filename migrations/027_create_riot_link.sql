-- 디스코드 회원 ↔ 라이엇 계정 연동. 행이 있으면 프로필 아이콘 인증을 마친 연동이다(미인증 상태는 두지 않는다).
-- api_puuid는 Riot API가 API 키(프로젝트)마다 다르게 암호화해 주는 값이라 리플의 puuid(riot_account.puuid)와 다르고,
-- 키를 바꾸면 값도 바뀐다. 우리 계정(riot_account)과는 라이엇 ID로 찾은 player_code로 잇는다.
-- player_code는 리플 기록이 없거나 이름을 바꾼 뒤 리플이 없으면 비어 있다가 나중에 채워지고, 대회 신청 계정으로
-- 쓰므로 한번 채우면 다른 계정으로 다시 연동하기 전까지 바꾸지 않는다. 기록 하나는 연동 하나에만 붙는다.
CREATE TABLE IF NOT EXISTS riot_link (
  discord_member_id  VARCHAR(64)   PRIMARY KEY,
  api_puuid          VARCHAR(128)  NOT NULL UNIQUE,
  player_code        VARCHAR(64),
  riot_name          VARCHAR(128)  NOT NULL,
  riot_name_tag      VARCHAR(128)  NOT NULL,
  main_position      VARCHAR(8)    NOT NULL,
  sub_positions      VARCHAR(8)[]  NOT NULL DEFAULT '{}',
  verified_date      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  -- 솔로랭크 티어는 인증 때와 매일 한 번 Riot API로 갱신한다. rank_update_date가 비어 있으면 아직 못 가져왔다.
  -- peak_*는 도전과제 "사다리 오르기"로 얻은 역대 최고 티어라 LP가 없고 2022년 5월 이후 기록만 반영된다.
  solo_tier          VARCHAR(16),
  solo_division      VARCHAR(4),
  solo_lp            INTEGER,
  peak_tier          VARCHAR(16),
  peak_achieved_date TIMESTAMPTZ,
  rank_update_date   TIMESTAMPTZ,
  -- 인증 확인 때는 지정 아이콘으로 바뀌어 있어, 인증 시작 때 아이콘을 넣고 매일 한 번 갱신한다.
  profile_icon_id    INTEGER,
  update_date        TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_riot_link_player_code ON riot_link (player_code);

-- 아이콘 인증 대기. 회원당 하나이며 새로 시작하면 덮어쓴다.
CREATE TABLE IF NOT EXISTS riot_link_challenge (
  discord_member_id  VARCHAR(64)   PRIMARY KEY,
  api_puuid          VARCHAR(128)  NOT NULL,
  riot_name          VARCHAR(128)  NOT NULL,
  riot_name_tag      VARCHAR(128)  NOT NULL,
  main_position      VARCHAR(8)    NOT NULL,
  sub_positions      VARCHAR(8)[]  NOT NULL DEFAULT '{}',
  icon_id            INTEGER       NOT NULL,
  -- 지정 아이콘으로 바꾸기 전 프로필 아이콘. 연동되면 riot_link.profile_icon_id로 옮긴다.
  profile_icon_id    INTEGER,
  expires_date       TIMESTAMPTZ   NOT NULL,
  -- 백그라운드 확인은 한 번에 일부만 보므로, 오래 확인 안 된 것부터 골라 대기가 많아도 모두 돌아가며 확인받게 한다.
  last_checked_date  TIMESTAMPTZ,
  create_date        TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

-- 같은 계정에 걸린 인증들이 같은 아이콘을 받으면, 진짜 주인이 아이콘을 바꿀 때 다른 사람의 인증까지 성공한다.
CREATE UNIQUE INDEX IF NOT EXISTS uq_riot_link_challenge_api_puuid_icon ON riot_link_challenge (api_puuid, icon_id);

-- 잡은 서버가 켜질 때 한 번 읽으므로 값을 바꾸면 재시작해야 반영된다. 행이 없거나 값이 잘못되면 코드 기본값으로 돈다.
INSERT INTO system_config (key, value, description) VALUES
  ('RIOT_LINK_POLL_CRON', '30 * * * * *', '롤 계정 연동: 아이콘 인증 대기를 확인하는 주기(node-cron, 초 단위 6자리 가능). 서버 재시작 시 반영'),
  ('RIOT_RANK_REFRESH_CRON', '0 8 * * *', '롤 계정 연동: 연동 계정 솔랭 티어를 갱신하는 주기(Asia/Seoul). 서버 재시작 시 반영')
ON CONFLICT (key) DO NOTHING;
