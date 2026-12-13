"""One task, one delayed retry. Python 3, standard library only.

Run "python3 retry_exercise.py before" to see the missed case fail.
Run "python3 retry_exercise.py after" to see the same four checks pass.

This is a sequential, in-memory exercise. It models scheduling decisions
while a completion record is valid. It cannot test distributed atomicity.
"""

import sys
import unittest


def jobs_scheduled(events, version):
    """Count jobs queued by scans for a single task."""
    completed = False
    pending = False
    jobs = 0

    for event in events:
        if event == "complete":
            completed = True
            pending = False
        elif event == "new":
            completed = False
            pending = True
        elif event == "retry":
            if version == "before":
                # Bug: treat a delayed copy as a new request.
                completed = False
                pending = True
            elif not completed:
                pending = True
        elif event == "scan":
            if pending:
                jobs += 1
                pending = False
        else:
            raise ValueError(event)
    return jobs


class RetryExamples(unittest.TestCase):
    version = "after"

    def test_unfinished_work_can_recover(self):
        self.assertEqual(jobs_scheduled(["retry", "scan"], self.version), 1)

    def test_completion_cancels_a_pending_retry(self):
        events = ["retry", "complete", "scan"]
        self.assertEqual(jobs_scheduled(events, self.version), 0)

    def test_delayed_retry_does_not_reopen_completed_work(self):
        events = ["complete", "retry", "scan"]
        self.assertEqual(jobs_scheduled(events, self.version), 0)

    def test_new_work_is_still_allowed(self):
        events = ["complete", "new", "scan"]
        self.assertEqual(jobs_scheduled(events, self.version), 1)


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in ("before", "after"):
        sys.exit("Usage: python3 retry_exercise.py before|after")
    RetryExamples.version = sys.argv.pop()
    unittest.main(verbosity=2)
