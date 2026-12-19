from __future__ import annotations

import threading

# Re-entrant pipeline lock serializing feed ingestion, clustering, and alert dispatch across threads.
pipeline_lock = threading.RLock()
