-- 후원. 송금완료는 본인 신고라 pending으로 들어오고, 관리자가 입금 내역과 대조해 confirmed/rejected로 바꾼다.
-- 공개 랭킹·최근 리스트는 confirmed만 읽는다. depositor_name은 대조용이라 공개 응답에 절대 싣지 않는다.
CREATE TABLE IF NOT EXISTS donation (
  id                 SERIAL        PRIMARY KEY,
  discord_member_id  VARCHAR(64)   NOT NULL,
  amount             INTEGER       NOT NULL CHECK (amount > 0),
  message            VARCHAR(100),
  depositor_name     VARCHAR(20)   NOT NULL,
  display_name       VARCHAR(20),
  is_anonymous       BOOLEAN       NOT NULL,
  status             VARCHAR(16)   NOT NULL DEFAULT 'pending',
  processed_by       VARCHAR(64),
  processed_date     TIMESTAMPTZ,
  create_date        TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_donation_status_create_date ON donation (status, create_date);
CREATE INDEX IF NOT EXISTS idx_donation_member_status ON donation (discord_member_id, status);
