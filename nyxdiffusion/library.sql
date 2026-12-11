-- The library's records: one row a picture (a film, a sound, a mesh), in the order of making
-- (seq). `body` is the whole record as JSON and is what is read back; the columns beside it
-- repeat what is looked things up by, for indexes and for readers that want only those.
-- Written by nyxdiffusion/library.py; any other reader (the app's server) takes it as it is here.
CREATE TABLE IF NOT EXISTS records (
    id       TEXT PRIMARY KEY,
    seq      INTEGER NOT NULL,
    sheet    TEXT NOT NULL DEFAULT '',
    created  REAL NOT NULL DEFAULT 0,
    kind     TEXT NOT NULL DEFAULT 'draft',
    parent   TEXT NOT NULL DEFAULT '',
    medium   TEXT NOT NULL DEFAULT 'picture',
    picked   INTEGER NOT NULL DEFAULT 0,
    rejected INTEGER NOT NULL DEFAULT 0,
    station  TEXT NOT NULL DEFAULT 'pick',
    gone     INTEGER NOT NULL DEFAULT 0,
    body     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS records_seq ON records (seq);
CREATE INDEX IF NOT EXISTS records_sheet ON records (sheet);
CREATE INDEX IF NOT EXISTS records_parent ON records (parent);
