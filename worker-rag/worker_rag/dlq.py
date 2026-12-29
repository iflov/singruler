"""List dead-lettered feedback jobs and put chosen ones back on the job stream.

python -m worker_rag.dlq                    list entries
python -m worker_rag.dlq ID [ID ...]        show what would be requeued
python -m worker_rag.dlq ID ... --execute   requeue them
"""
from __future__ import annotations

import argparse
import re
import sys

from redis import Redis

from .config import WorkerConfig, load_config

LIST_LIMIT = 100
DLQ_FIELDS = ("deliveryCount", "failedReason", "originalMessageId")
# An incomplete ID or "-"/"+" would make XRANGE match other entries.
ENTRY_ID = re.compile(r"[0-9]+-[0-9]+")
# A script, not MULTI: Redis runs the rest of a transaction after a failed command,
# so a failed XADD would still delete the entry. redis.call stops the script instead.
REQUEUE_SCRIPT = """
local entry = redis.call('XRANGE', KEYS[1], ARGV[1], ARGV[1])[1]
if not entry then return false end
local dropped = {}
for i = 2, #ARGV do dropped[ARGV[i]] = true end
local job = {}
for i = 1, #entry[2], 2 do
    if not dropped[entry[2][i]] then
        job[#job + 1] = entry[2][i]
        job[#job + 1] = entry[2][i + 1]
    end
end
local job_id = redis.call('XADD', KEYS[2], '*', unpack(job))
redis.call('XDEL', KEYS[1], ARGV[1])
return job_id
"""


def main() -> int:
    config = load_config()
    return run(sys.argv[1:], Redis.from_url(config.redis_url, decode_responses=True), config)


def run(argv: list[str], client: Redis, config: WorkerConfig) -> int:
    # Without allow_abbrev=False, --e would count as --execute.
    parser = argparse.ArgumentParser(prog="python -m worker_rag.dlq", allow_abbrev=False)
    parser.add_argument("ids", nargs="*", metavar="ID", type=_entry_id)
    parser.add_argument("--execute", action="store_true", help="requeue the given IDs")
    args = parser.parse_args(argv)

    if not args.ids:
        if args.execute:
            parser.error("--execute needs at least one ID")
        entries = client.xrange(config.dlq_stream, count=LIST_LIMIT)
        for entry_id, fields in entries:
            print(_describe(entry_id, fields))
        print(f"{config.dlq_stream}: {len(entries)} shown, {client.xlen(config.dlq_stream)} total")
        return 0

    missing = 0
    for entry_id in args.ids:
        if args.execute:
            job_id = requeue(client, config, entry_id)
            message = None if job_id is None else f"{entry_id} requeued as {job_id}"
        else:
            entries = client.xrange(config.dlq_stream, entry_id, entry_id)
            message = f"would requeue {_describe(*entries[0])}" if entries else None
        if message is None:
            missing += 1
        print(message or f"{entry_id} not found in {config.dlq_stream}", flush=True)
    return 1 if missing else 0


def requeue(client: Redis, config: WorkerConfig, entry_id: str) -> str | None:
    """Move one entry back to the job stream. Return the new job ID, or None if it is gone."""
    return client.eval(
        REQUEUE_SCRIPT, 2, config.dlq_stream, config.stream, entry_id, *DLQ_FIELDS
    )


def _entry_id(value: str) -> str:
    if not ENTRY_ID.fullmatch(value):
        raise argparse.ArgumentTypeError(f"{value!r} is not a complete stream ID (<ms>-<seq>)")
    return value


def _describe(entry_id: str, fields: dict[str, str]) -> str:
    # userId is left out on purpose: the listing may end up in a terminal log.
    names = ("failedReason", "deliveryCount", "type", "sessionId", "force", "originalMessageId")
    return " ".join([entry_id, *(f"{name}={fields[name]}" for name in names if name in fields)])


if __name__ == "__main__":
    sys.exit(main())
