"""A tiny demo job queue used only to test agents."""

import time


class Queue:
    def __init__(self):
        self.jobs = []

    def push(self, job):
        self.jobs.append(job)

    def pop(self):
        return self.jobs.pop(0) if self.jobs else None


def retry_job(queue, job, attempts=3, delay=0.0):
    """Run job(); on an exception, try again up to `attempts` times, then put it back on the queue."""
    for attempt in range(attempts):
        try:
            return job()
        except Exception:
            if attempt + 1 < attempts:
                time.sleep(delay * (2 ** attempt))
    queue.push(job)
    return None
