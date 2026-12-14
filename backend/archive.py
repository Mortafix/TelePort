"""Transactional counts for the chat list and administration views."""


def initialize_counts(db):
    # Backfill and install triggers in the same write transaction. A restart
    # after an interrupted migration will find either both tables or neither.
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='message_years'").fetchone():
        return
    db.execute("""CREATE TABLE message_years (
        chat_id TEXT NOT NULL, year TEXT NOT NULL, amount INTEGER NOT NULL,
        PRIMARY KEY (chat_id, year)) WITHOUT ROWID""")
    db.execute("""INSERT INTO message_years
        SELECT chat_id, substr(date,1,4), COUNT(*) FROM messages
        WHERE deleted=0 GROUP BY chat_id, substr(date,1,4)""")
    _install_triggers(db, "messages", "chat_id,date,deleted",
        remove="""
            UPDATE message_years SET amount=amount-1
            WHERE OLD.deleted=0 AND chat_id=OLD.chat_id AND year=substr(OLD.date,1,4);
            DELETE FROM message_years
            WHERE chat_id=OLD.chat_id AND year=substr(OLD.date,1,4) AND amount=0;
        """,
        add="""
            INSERT INTO message_years SELECT NEW.chat_id,substr(NEW.date,1,4),1 WHERE NEW.deleted=0
            ON CONFLICT(chat_id,year) DO UPDATE SET amount=amount+1;
        """)

    # Keep model and prompt separate so changing either needs no new backfill.
    db.execute("""CREATE TABLE moment_counts (
        chat_id TEXT NOT NULL, analyzed INTEGER NOT NULL, model TEXT NOT NULL,
        prompt TEXT NOT NULL, amount INTEGER NOT NULL,
        PRIMARY KEY (chat_id, analyzed, model, prompt)) WITHOUT ROWID""")
    db.execute("""INSERT INTO moment_counts
        SELECT chat_id, analysis IS NOT NULL, COALESCE(model,''),
               COALESCE(json_extract(analysis,'$.prompt_version'),''), COUNT(*)
        FROM moments GROUP BY 1,2,3,4""")
    _install_triggers(db, "moments", "chat_id,analysis,model",
        remove="""
            UPDATE moment_counts SET amount=amount-1 WHERE chat_id=OLD.chat_id
                AND analyzed=(OLD.analysis IS NOT NULL) AND model=COALESCE(OLD.model,'')
                AND prompt=COALESCE(json_extract(OLD.analysis,'$.prompt_version'),'');
            DELETE FROM moment_counts WHERE chat_id=OLD.chat_id AND amount=0;
        """,
        add="""
            INSERT INTO moment_counts VALUES(NEW.chat_id,NEW.analysis IS NOT NULL,
                COALESCE(NEW.model,''),COALESCE(json_extract(NEW.analysis,'$.prompt_version'),''),1)
            ON CONFLICT(chat_id,analyzed,model,prompt) DO UPDATE SET amount=amount+1;
        """)


def _install_triggers(db, table, columns, *, remove, add):
    for name, event, body in (("insert", "INSERT", add), ("delete", "DELETE", remove),
                              ("update", f"UPDATE OF {columns}", remove + add)):
        db.execute(f"CREATE TRIGGER {table}_counts_{name} AFTER {event} ON {table} BEGIN {body} END")


def analysis_progress(db, model):
    from .sentiment import PROMPT_VERSION
    return {row["chat_id"]: dict(row) for row in db.execute("""
        SELECT m.chat_id, SUM(m.amount) AS total,
            SUM(CASE WHEN m.model=? AND m.prompt=? THEN m.amount ELSE 0 END) AS completed
        FROM moment_counts m JOIN chats c ON c.id=m.chat_id
        WHERE c.archived=0 GROUP BY m.chat_id""", (model, PROMPT_VERSION))}


def overview(db, model):
    from .sentiment import PROMPT_VERSION
    result = dict(db.execute("""SELECT COUNT(*) AS conversations,
        COUNT(NULLIF(password_encrypted,'')) AS protected, MAX(last_sync) AS last_sync,
        MIN((SELECT MIN(date) FROM messages WHERE chat_id=c.id AND deleted=0)) AS first_message
        FROM chats c WHERE archived=0""").fetchone())
    result["messages"] = db.execute("""SELECT COALESCE(SUM(y.amount),0) FROM message_years y
        JOIN chats c ON c.id=y.chat_id WHERE c.archived=0""").fetchone()[0]
    result.update(db.execute("""SELECT COALESCE(SUM(m.amount),0) AS moments,
        COALESCE(SUM(m.analyzed*m.amount),0) AS analyzed,
        COALESCE(SUM(CASE WHEN m.model=? AND m.prompt=? THEN 0 ELSE m.amount END),0) AS pending
        FROM moment_counts m JOIN chats c ON c.id=m.chat_id WHERE c.archived=0""",
        (model, PROMPT_VERSION)).fetchone())
    result["active_jobs"] = db.execute("""SELECT COUNT(*) FROM jobs
        WHERE status IN ('queued','running','retry')""").fetchone()[0]
    return result
