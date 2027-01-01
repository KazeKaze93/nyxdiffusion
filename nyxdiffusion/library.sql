-- The library's records: one row a picture (a film, a sound, a mesh), in the order of making
-- (seq). `body` is the whole record as JSON and is what is read back; the columns beside it
-- repeat what is looked things up by, for indexes and for readers that want only those.
-- Two programs write it, each holding library.db.lock while it does: the engine
-- (nyxdiffusion/library.py) and the app's server (app/server, library.rs), which takes the
-- schema from this file. user_version 2.
--
-- Each write bumps `counter` once and sets `rev` of the rows it writes to the new value; a row
-- deleted is listed in `removed` with that value. A reader that has seen everything up to some
-- rev reads only what came after (WHERE rev > ...), not the whole library again.
-- `records_text` is the words of each record (prompt, a line break, negative), kept by the
-- triggers (a body that is not JSON has no words), for the library's search: trigram, so any piece of three letters or more is found.
-- Writers upsert (INSERT ... ON CONFLICT DO UPDATE), never INSERT OR REPLACE: a replace would
-- change the row's rowid, which records_text goes by, without the delete trigger firing.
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
    body     TEXT NOT NULL,
    rev      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS records_seq ON records (seq);
CREATE INDEX IF NOT EXISTS records_sheet ON records (sheet);
CREATE INDEX IF NOT EXISTS records_parent ON records (parent);
CREATE INDEX IF NOT EXISTS records_rev ON records (rev);
-- What the user deleted into the bin, which is looked through for what was put back (`come_back` in
-- app/server, whose question has these very words). Not every row that is gone: of a library long
-- in use those are half, drafts deleted by themselves. Versions before 0.2.1 keep it and do not ask it.
CREATE INDEX IF NOT EXISTS records_binned ON records (seq) WHERE gone = 1 AND body LIKE '%"binned"%';

CREATE TABLE IF NOT EXISTS counter (one INTEGER PRIMARY KEY CHECK (one = 1), rev INTEGER NOT NULL);
INSERT OR IGNORE INTO counter (one, rev) VALUES (1, 0);
CREATE TABLE IF NOT EXISTS removed (id TEXT PRIMARY KEY, rev INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS removed_rev ON removed (rev);

CREATE VIRTUAL TABLE IF NOT EXISTS records_text USING fts5 (words, tokenize = 'trigram');
CREATE TRIGGER IF NOT EXISTS records_added AFTER INSERT ON records BEGIN
    INSERT INTO records_text (rowid, words) VALUES (new.rowid,
        CASE WHEN json_valid(new.body) THEN coalesce(json_extract(new.body, '$.params.prompt'), '') || char(10) || coalesce(json_extract(new.body, '$.params.negative'), '') ELSE '' END);
END;
CREATE TRIGGER IF NOT EXISTS records_changed AFTER UPDATE OF body ON records BEGIN
    UPDATE records_text SET words = CASE WHEN json_valid(new.body) THEN coalesce(json_extract(new.body, '$.params.prompt'), '') || char(10) || coalesce(json_extract(new.body, '$.params.negative'), '') ELSE '' END
        WHERE rowid = new.rowid AND words IS NOT CASE WHEN json_valid(new.body) THEN coalesce(json_extract(new.body, '$.params.prompt'), '') || char(10) || coalesce(json_extract(new.body, '$.params.negative'), '') ELSE '' END;
END;
CREATE TRIGGER IF NOT EXISTS records_deleted AFTER DELETE ON records BEGIN
    DELETE FROM records_text WHERE rowid = old.rowid;
    INSERT OR REPLACE INTO removed (id, rev) VALUES (old.id, (SELECT rev FROM counter));
END;
