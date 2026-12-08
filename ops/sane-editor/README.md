# Sane Editing Desk on EliteServer

`sane-editor@.service` packages the hosted editor as a systemd system service. The `live` instance expects a root-owned release at `/srv/sane-editor/live`, an owner-only environment file at `/etc/sane-editor/live.env`, and a systemd-managed state directory exposed inside the service at `/var/lib/sane-editor-live`. The release contains the review app, its lockfile-installed production dependencies, and the catalog and assets required by that release. Keep manuscript copies and editor sessions in the private state, outside the release tree.

Put the approved `SANE_ACCESS_ISSUER`, `SANE_ACCESS_AUDIENCE`, `SANE_EDITOR_ORIGIN`, `SANE_AUTHOR_EMAIL`, and `SANE_EDITOR_EMAILS` in the environment file. The template sets hosted mode, the private state path and port 4173. The app binds IPv4 loopback. The instance uses its own systemd-allocated user and a read-only application filesystem, with the managed state directory writable by that instance.

## Test before cutover

For an unprivileged rehearsal on EliteServer, make an owner-only directory using `mktemp -d /var/tmp/sane-editor-wave3.XXXXXXXX`. Put `fixture.cjs`, `rehearse.sh`, and `sane-editor@.service` at its top level and unpack the reviewed release's `review-app/` into its `app/` subdirectory. Run `bash "$rehearsal/rehearse.sh"` with the temporary directory assigned to `rehearsal`.

The rehearsal runs an isolated user service on loopback port 18763. It creates synthetic chapters and signed test assertions, checks signed-out access, saves and verifies edits through the editor API, restarts, restores a private backup, and rolls back to the later snapshot. The script removes the temporary unit and stops its listener. The operator can remove the rehearsal directory after reviewing its output.

Run `systemd-analyze verify sane-editor@.service` before the authorized system-manager check. A user-service rehearsal validates application lifecycle and private storage modes. Validate the dedicated `DynamicUser` runtime and system sandbox with a separate synthetic system instance before enabling the live service. From this directory on EliteServer, an operator with system-manager privileges can run:

```bash
sudo /usr/bin/bash ./check-system-identity.sh /absolute/path/to/reviewed/review-app
```

The supplied app path needs its lockfile-installed production dependencies. The check copies only application code and dependencies to an isolated root-owned release. It starts a temporary system unit with empty synthetic state and fake Access configuration, verifies identity, confinement, state modes and signed-out denial, then removes the instance without enabling it.

## Restore and rollback

Stop the writer before copying state. Back up the entire private state directory with ownership and file modes intact, including `chapter-state/` and the recovery key. Rehearse restore in an isolated instance. Check both copies and saved decisions through the editor API before putting any restored state into service. Retain the prior release and matching state backup until post-cutover verification succeeds. For rollback, stop the writer, restore the prior release and its matching state snapshot, restart and check the same API and loopback listener.
