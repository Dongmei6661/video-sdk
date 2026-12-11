# Local host compatibility · 2026-12-11

Windows, Node 24, SDK baseline b725cba. The 51 baseline tests pass.

The earlier Apache-2.0 Video Studio local package 0.2.1 shares the v1 document
and Remotion 4.0.532. Its workspace store uses a single SQLite database, cloud
bindings and project records. Its worker bundles the Ambassador extension.
Its authoring approval selects generation jobs and checks the target segment
before applying a result. This differs from reviewing successive whole timeline
snapshots. Those services cannot be dropped into this checkout unchanged.

Reuse the SDK's local revision checks, graph diff, asset hashes, host ports and
composition. Use per-folder transactional state, local-only media streaming,
a fixed renderer entry and optimistic whole-draft submissions. Keep cloud,
model providers and third-party executable extensions outside this host.
Existing browser examples retain their own IndexedDB scope and v1 archive limits.
The old service was inspected statically. Compatibility is tested at the public
archive and editor boundaries.
