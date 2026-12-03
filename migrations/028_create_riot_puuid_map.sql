-- 리플의 puuid(riot_account.puuid)와 Riot API puuid(riot_link.api_puuid)의 대응. 둘을 바꿔 주는 Riot API가 없어
-- 리플을 저장한 뒤 그 리플의 라이엇 ID로 Riot API를 조회해 채운다. 이름은 조회 시점에만 맞으므로 저장하지 않는다.
-- api_puuid는 API 키마다 다르게 암호화되므로 키를 바꾸면 이 표를 다시 채워야 한다.
CREATE TABLE IF NOT EXISTS riot_puuid_map (
  puuid        VARCHAR(128)  PRIMARY KEY,
  api_puuid    VARCHAR(128)  NOT NULL UNIQUE,
  create_date  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  update_date  TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
