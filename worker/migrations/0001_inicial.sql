-- Comentários dos posts
CREATE TABLE comments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  page_id     TEXT    NOT NULL,          -- ex.: /posts/estoria-de-natal
  page_url    TEXT,
  page_title  TEXT,
  parent_id   INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  author      TEXT    NOT NULL,
  email       TEXT,                      -- nunca é exibido publicamente
  content     TEXT    NOT NULL,
  is_admin    INTEGER NOT NULL DEFAULT 0, -- resposta do dono do blog
  approved    INTEGER NOT NULL DEFAULT 0, -- 0 = aguardando moderação
  ip          TEXT,
  country     TEXT,
  user_agent  TEXT,
  created_at  INTEGER NOT NULL           -- epoch em milissegundos
);
CREATE INDEX idx_comments_page    ON comments (page_id, approved, created_at);
CREATE INDEX idx_comments_status  ON comments (approved, created_at);
CREATE INDEX idx_comments_ip      ON comments (ip, created_at);

-- Acessos às páginas
CREATE TABLE visits (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          INTEGER NOT NULL,          -- epoch em milissegundos (UTC)
  path        TEXT    NOT NULL,
  title       TEXT,
  referrer    TEXT,                      -- página externa de origem
  ref_host    TEXT,                      -- domínio da origem (agrupamento)
  ip          TEXT,
  country     TEXT,                      -- código ISO, ex.: BR
  region      TEXT,
  city        TEXT,
  as_org      TEXT,                      -- provedor de internet
  user_agent  TEXT,
  browser     TEXT,
  os          TEXT,
  device      TEXT,
  lang        TEXT,
  screen      TEXT,
  duration    INTEGER,                   -- segundos na página
  token       TEXT                       -- autoriza o envio da duração
);
CREATE INDEX idx_visits_ts   ON visits (ts);
CREATE INDEX idx_visits_path ON visits (path, ts);
CREATE INDEX idx_visits_ip   ON visits (ip, ts);
