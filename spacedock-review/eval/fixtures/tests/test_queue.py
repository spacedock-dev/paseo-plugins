import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from jobqueue import Queue, retry_job  # noqa: E402  (the demo src/jobqueue.py)


class QueueTest(unittest.TestCase):
    def test_push_pop(self):
        q = Queue()
        q.push(1)
        self.assertEqual(q.pop(), 1)
        self.assertIsNone(q.pop())

    def test_retry_requeues(self):
        q = Queue()

        def fail():
            raise RuntimeError("no")

        self.assertIsNone(retry_job(q, fail))
        self.assertEqual(q.jobs, [fail])


if __name__ == "__main__":
    unittest.main()
