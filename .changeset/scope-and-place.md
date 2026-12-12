---
"@linked.cm/mcp": minor
---

Hold every call to the connection's scope, and decide `call` in its own place (2026-12-12 review).

- The package now enforces `connection.scope` itself. When it is not empty, a call must name its `place`, and the place must be one of the scope's IRIs. Otherwise the call is `out-of-scope`, before the catalog loads. An empty scope still sets no limit. A host's `inScope` still runs after this and can narrow it further.
- The `call` tool now passes its top-level `place` to the scope, `grantsFor` and `within`. Before, it dropped it, so a host that required `place` refused every call. A `place` inside the callable's input no longer decides where the call works. `runCall` takes the place as an optional fifth argument.
- The connection's own grants always bind. Declarations with no layers, or without `mcp:ConnectionLayer`, no longer grant everything.
