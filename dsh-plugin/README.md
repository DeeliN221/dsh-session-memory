# dsh-session-memory

Native DeepSeek Harness bundle for the local SQLite session memory fork.

The bundle makes the plugin visible in the DSH plugin center. The executable
recall boundary is installed at /data/dsh/bin/sessions and the DSH skills are
installed under /data/dsh/skills/sessions. The host turn hook can invoke:

    /data/dsh/bin/sessions recall-hook

This package intentionally has no client UI and no remote service. It is the
native DSH registration layer for the local CLI, skills, and future turn hook.
