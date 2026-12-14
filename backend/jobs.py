"""Small persistent queue for one VPS. Jobs are leased and replay-safe."""

from __future__ import annotations

import asyncio
import json
import time
import uuid

from .db import connect
from .settings import get_settings
from .sync import TelegramPaused, TelegramUnavailable, utcnow

ACTIVE = ("queued", "running", "retry")


def public_job(row):
    if row is None:
        return None
    job = dict(row)
    for name in ("payload", "progress"):
        try:
            job[name] = json.loads(job.get(name) or "{}")
        except (ValueError, TypeError):
            job[name] = {}
    return job


def queue_job(kind, chat_id=None, payload=None, settings=None, reject_existing=False):
    settings = settings or get_settings()
    if kind not in {"sync", "analyze"}:
        raise ValueError("Tipo di attività non valido.")
    payload = dict(payload or {})
    chat_id = str(chat_id) if chat_id is not None else None
    with connect(settings) as conn:
        conn.execute("BEGIN IMMEDIATE")
        active = [public_job(row) for row in conn.execute(
            "SELECT * FROM jobs WHERE kind=? AND status IN ('queued','running','retry') ORDER BY created_at", (kind,))]
        if kind == "sync":
            wanted = [chat_id] if chat_id else [row["id"] for row in conn.execute("SELECT id FROM chats WHERE archived=0 ORDER BY id")]
            covered = set()
            for job in active:
                covered.update([job["chat_id"]] if job["chat_id"] else job["payload"].get("chat_ids", []))
            remaining = [target for target in wanted if target not in covered]
            if not remaining:
                if active:
                    return next((job for job in active if chat_id and
                                 (job["chat_id"] == chat_id or chat_id in job["payload"].get("chat_ids", []))), active[0])
                raise ValueError("Non ci sono conversazioni da aggiornare.")
            payload["chat_ids"] = remaining
        elif kind == "analyze" and not chat_id and payload.get("all_pending"):
            from .sentiment import PROMPT_VERSION
            if any(not job["chat_id"] for job in active):
                raise ValueError("Il completamento delle analisi è già in coda o in corso.")
            # Freeze the selection so retries cannot pick up new moments.
            selected = {}
            rows = conn.execute("""
                SELECT m.chat_id, m.id FROM moments m JOIN chats c ON c.id=m.chat_id
                WHERE c.archived=0 AND (m.analysis IS NULL OR m.model IS NOT ?
                    OR json_extract(m.analysis,'$.prompt_version') IS NOT ?)
                AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.kind='analyze'
                    AND j.status IN ('queued','running','retry') AND j.chat_id=m.chat_id)
                ORDER BY m.start DESC, m.id DESC LIMIT ?
            """, (settings.openai_model, PROMPT_VERSION, max(0, min(settings.analysis_limit, 1000))))
            for row in rows:
                selected.setdefault(row["chat_id"], []).append(row["id"])
            if not selected:
                raise ValueError("Nessun momento da analizzare fuori dalla coda.")
            payload = {"moments": selected, "limit": sum(map(len, selected.values()))}
        else:
            if not chat_id:
                raise ValueError("Seleziona una conversazione da analizzare.")
            for job in active:
                if job["chat_id"] == chat_id or chat_id in job["payload"].get("moments", {}):
                    if reject_existing:
                        raise ValueError("È già presente un’analisi in corso o in coda per questa conversazione.")
                    return job
        if chat_id and not conn.execute("SELECT id FROM chats WHERE id=? AND archived=0", (chat_id,)).fetchone():
            raise ValueError("Conversazione non trovata.")
        job_id, now = uuid.uuid4().hex, utcnow()
        conn.execute(
            "INSERT INTO jobs(id,kind,chat_id,status,progress,payload,created_at,updated_at,attempts,run_after) "
            "VALUES(?,?,?,'queued','{}',?,?,?,0,0)",
            (job_id, kind, chat_id, json.dumps(payload), now, now),
        )
        return public_job(conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone())


def list_jobs(settings=None, limit=50):
    with connect(settings) as conn:
        jobs = [public_job(row) for row in conn.execute("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?", (limit,))]
    for job in jobs:
        job["payload"].pop("moments", None)
    return jobs


def claim_job(settings=None):
    now = time.time()
    with connect(settings) as conn:
        conn.execute("BEGIN IMMEDIATE")
        # A crashed third attempt must become visibly failed rather than stay 'running' forever.
        conn.execute("UPDATE jobs SET status='failed',error=?,lease_until=NULL,updated_at=? "
                     "WHERE status='running' AND lease_until<? AND attempts>=3",
                     ("Attività interrotta dopo più tentativi. Puoi avviarla di nuovo.", utcnow(), now))
        row = conn.execute(
            "SELECT * FROM jobs WHERE attempts<3 AND ((status IN ('queued','retry') AND run_after<=?) "
            "OR (status='running' AND lease_until<?)) ORDER BY created_at LIMIT 1", (now, now),
        ).fetchone()
        if row is None:
            return None
        conn.execute("UPDATE jobs SET status='running',attempts=attempts+1,lease_until=?,updated_at=?,error=NULL WHERE id=?",
                     (now + 90, utcnow(), row["id"]))
        return public_job(conn.execute("SELECT * FROM jobs WHERE id=?", (row["id"],)).fetchone())


def update_progress(job_id, progress, settings=None):
    with connect(settings) as conn:
        conn.execute("UPDATE jobs SET progress=?,updated_at=?,lease_until=? WHERE id=? AND status='running'",
                     (json.dumps(progress, ensure_ascii=False), utcnow(), time.time() + 90, job_id))


async def _heartbeat(job_id, settings):
    while True:
        await asyncio.sleep(15)
        with connect(settings) as conn:
            conn.execute("UPDATE jobs SET lease_until=?,updated_at=? WHERE id=? AND status='running'",
                         (time.time() + 90, utcnow(), job_id))


async def _execute_sync(job, service, settings, state, progress):
    from .reports import warm_report

    ids = [job["chat_id"]] if job["chat_id"] else job["payload"].get("chat_ids", [])
    # Older queued jobs could include removed chats.
    with connect(settings) as conn:
        active = {r[0] for r in conn.execute("SELECT id FROM chats WHERE archived=0")}
    ids = [cid for cid in ids if cid in active]
    synced = set(state.get("synced", []))
    prepared = set(state.get("prepared", []))
    errors = dict(state.get("chat_errors", {}))
    progress({"chat_total": len(ids), "saved": state.get("saved", 0)})

    # Download all histories before spending time building full-range reports.
    for index, chat_id in enumerate(ids, 1):
        if chat_id in synced:
            continue
        base = state["saved"]
        errors.pop(chat_id, None)
        progress({"stage": "connecting", "chat_index": index, "chat_id": chat_id, "chat_errors": errors})

        def chat_progress(values):
            values = dict(values)
            if "saved" in values:
                values["saved"] += base
            if values.get("stage") == "complete":
                values["stage"] = "import"
            progress(values)

        try:
            result = await service.sync_chat(chat_id, progress=chat_progress)
        except TelegramPaused:
            raise
        except Exception as error:
            # One inaccessible chat must not prevent the rest from syncing.
            if isinstance(error, TelegramUnavailable):
                reason = str(error)
            elif isinstance(error, TimeoutError):
                reason = "Telegram non ha risposto in tempo."
            elif state["stage"] == "moments":
                reason = "Errore durante la ricostruzione dei momenti."
            else:
                reason = "Impossibile aggiornare la chat da Telegram."
            errors[chat_id] = reason
            progress({"chat_errors": errors})
            continue
        synced.add(chat_id)
        progress({"synced": sorted(synced), "saved": base + result["saved"] if result else state["saved"]})

    for chat_id in ids:
        if chat_id not in synced or chat_id in prepared:
            continue
        progress({"stage": "statistics", "chat_id": chat_id})
        try:
            await asyncio.to_thread(warm_report, chat_id, settings)
        except Exception:
            errors[chat_id] = "Messaggi salvati. Preparazione delle statistiche non riuscita."
        else:
            errors.pop(chat_id, None)
            prepared.add(chat_id)
        progress({"prepared": sorted(prepared), "chat_errors": errors})

    if errors:
        progress({"stage": "partial", "chat_id": None})
        raise TelegramUnavailable(next(iter(errors.values())) if len(ids) == 1 else
                                  f"{len(errors)} di {len(ids)} chat da riprovare.")
    progress({"stage": "complete", "chat_index": len(ids), "chat_id": job["chat_id"]})


async def execute_job(job, service, settings=None):
    settings = settings or get_settings()
    state = dict(job.get("progress") or {})
    def progress(values):
        state.update(values)
        update_progress(job["id"], state, settings)
    if job["kind"] == "sync":
        await _execute_sync(job, service, settings, state, progress)
    elif job["kind"] == "analyze":
        from .sentiment import analyze_chat
        from .reports import warm_report
        limit = min(max(int(job["payload"].get("limit", 100)), 1), 1000)
        selection = job["payload"].get("moments")
        targets = selection or {job["chat_id"]: None}
        def analysis_progress(values):
            progress({**values, "total": limit} if selection else values)
        for index, (chat_id, ids) in enumerate(targets.items()):
            if index < state.get("chat_index", 0):
                continue
            result = await analyze_chat(chat_id, limit=limit, progress=analysis_progress,
                                        settings=settings, budget=state, moment_ids=ids)
            progress({**result, "stage": "statistics"})
            await asyncio.to_thread(warm_report, chat_id, settings)
            if result.get("request_limit_reached"):
                break
            if selection:
                progress({"chat_index": index + 1})
        if selection:
            progress({"total": limit, "remaining": limit - state.get("completed", 0)})
        progress({"stage": "request_limit" if state.get("request_limit_reached") else "complete"})


async def worker_loop(service, settings=None):
    """Run in the API lifespan. Never starts Telegram or OpenAI without a queued job."""
    settings = settings or get_settings()
    if settings.demo:
        return
    while True:
        job = claim_job(settings)
        if job is None:
            await asyncio.sleep(1)
            continue
        heartbeat = asyncio.create_task(_heartbeat(job["id"], settings))
        try:
            await execute_job(job, service, settings)
            with connect(settings) as conn:
                conn.execute("UPDATE jobs SET status='complete',lease_until=NULL,error=NULL,updated_at=? WHERE id=?",
                             (utcnow(), job["id"]))
        except asyncio.CancelledError:
            with connect(settings) as conn:
                conn.execute("UPDATE jobs SET status='queued',attempts=MAX(0,attempts-1),lease_until=NULL,updated_at=? WHERE id=?",
                             (utcnow(), job["id"]))
            raise
        except Exception as error:
            # Never persist raw provider exceptions: they may contain phone numbers, text or credentials.
            safe = str(error) if isinstance(error, TelegramUnavailable) else (
                "L'analisi non è riuscita. Controlla configurazione e disponibilità del servizio." if job["kind"] == "analyze"
                else "L'aggiornamento non è riuscito. Controlla il collegamento Telegram.")
            delay = 5 * 4 ** (job["attempts"] - 1)
            if isinstance(error, TelegramPaused):
                delay = max(delay, error.retry_after)
            with connect(settings) as conn:
                conn.execute("UPDATE jobs SET status=?,lease_until=NULL,error=?,run_after=?,updated_at=? WHERE id=?",
                             ("failed" if job["attempts"] >= 3 else "retry", safe,
                              time.time() + delay, utcnow(), job["id"]))
        finally:
            heartbeat.cancel()
            await asyncio.gather(heartbeat, return_exceptions=True)
