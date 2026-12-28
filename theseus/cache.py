"""Thread-safe mtime-validated caches for immutable runs, trial measurements, and health checks."""

import threading
import time
from collections import OrderedDict
from pathlib import Path


def stat_stamp(path: Path) -> tuple[int, int] | None:
    try:
        st = path.stat()
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return None


class BoundedCache:
    def __init__(self, maxsize: int = 2048):
        self._maxsize = maxsize
        self._data: OrderedDict = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key):
        with self._lock:
            val = self._data.get(key)
            if val is not None:
                self._data.move_to_end(key)
            return val

    def set(self, key, value):
        with self._lock:
            self._data[key] = value
            self._data.move_to_end(key)
            while len(self._data) > self._maxsize:
                self._data.popitem(last=False)
        return value

    def clear(self):
        with self._lock:
            self._data.clear()


class TTLCache:
    def __init__(self, ttl: float = 8.0):
        self._ttl = ttl
        self._lock = threading.Lock()
        self._value = None
        self._expires = 0.0

    def get(self):
        with self._lock:
            if self._value is not None and time.monotonic() < self._expires:
                return self._value
            return None

    def set(self, value):
        with self._lock:
            self._value = value
            self._expires = time.monotonic() + self._ttl
        return value

    def invalidate(self):
        with self._lock:
            self._value = None
            self._expires = 0.0


SUMMARY_CACHE = BoundedCache(maxsize=512)
MEASURE_CACHE = BoundedCache(maxsize=8192)
HEALTH_CACHE = TTLCache(ttl=8.0)
