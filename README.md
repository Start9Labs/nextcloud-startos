<p align="center">
  <img src="icon.svg" alt="Nextcloud Logo" width="21%">
</p>

# Nextcloud on StartOS

> Everything not listed in this document should behave the same as upstream
> Nextcloud. If a feature, setting, or behavior is not mentioned here, the
> upstream documentation is accurate and fully applicable — see the
> Documentation section of `instructions.md` for links.

[Nextcloud](https://github.com/nextcloud/docker) is a self-hosted file sync, sharing, and collaboration platform. This package bundles the PostgreSQL and Valkey it needs, runs Nextcloud's version upgrades inside StartOS's snapshot so a failed one rolls back, and can surface another StartOS service's files as a folder in Nextcloud Files.

- **Upstream repo:** <https://github.com/nextcloud/docker>
- **Wrapper repo:** <https://github.com/Start9Labs/nextcloud-startos>

---

## Table of Contents

- [Image and Container Runtime](#image-and-container-runtime)
- [Volume and Data Layout](#volume-and-data-layout)
- [File Models](#file-models)
- [Dependencies](#dependencies)
- [Network Access and Interfaces](#network-access-and-interfaces)
- [Installation and First-Run Flow](#installation-and-first-run-flow)
- [Actions](#actions)
- [Tasks](#tasks)
- [Health Checks](#health-checks)
- [Backups and Restore](#backups-and-restore)
- [Limitations and Differences](#limitations-and-differences)
- [Quick Reference for AI Consumers](#quick-reference-for-ai-consumers)

---

## Image and Container Runtime

Three images: PostgreSQL and Valkey upstream and unmodified, and Nextcloud's own Apache image with `ffmpeg` added for the media-handling apps, the PHP `soap` extension added for Exchange Connector (<https://github.com/Start9Labs/nextcloud-startos/issues/188>), Apache's connection timeouts raised for the StartOS reverse proxy (see Network Access and Interfaces), and PHP's OPcache JIT turned off (`startos-opcache-jit.ini`): the upstream image enables it, and on aarch64 it segfaults every Apache worker after an app install or update replaces files the JIT has compiled, so the site answers 502 until the service restarts — <https://github.com/nextcloud/docker/issues/2576>.

| Property      | Value                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------ |
| Images        | Built from `nextcloud.Dockerfile` (`FROM nextcloud:*-apache`), `postgres`, `valkey/valkey` |
| Architectures | x86_64, aarch64                                                                            |

| Subcontainer                     | Runs                                                                 |
| -------------------------------- | -------------------------------------------------------------------- |
| `nextcloud-sub`                  | The web daemon, `/cron.sh` and the `occ` oneshots; they share mounts |
| `postgres-sub`                   | The private database                                                 |
| `valkey`                         | The memcache, locking, and distributed cache backend                 |
| `coturn-secret-read`             | Temporary; reads Coturn's shared secret through its own mount        |
| `nextcloud-talk-hpb-secret-read` | Temporary; reads the High-Performance Backend's secrets the same way |

**Run `occ` from the host with `start-cli package attach nextcloud -n nextcloud-sub -u www-data -- php occ <command>`.** It is invoked through `php`, and it runs only as `www-data`.

Eight oneshots run alongside them, in order: `chown` hands any file in the data directory not already owned by `www-data` to it; `pg-recover` clears a stranded `postmaster.pid`; `finish-upgrade` completes a Nextcloud upgrade an interrupted start left half-done; `long-running-tasks` runs whatever `occ` work has been queued; `external-storage` reconciles the mounts; `talk` reconciles Nextcloud Talk's STUN, TURN and signaling settings; `office-suite` reconciles the office connector; `shared-volume-permission-repair` runs a queued **Fix Shared Volume Permissions** once `external-storage` exits.

**The three reconciles wait for `finish-upgrade` and `long-running-tasks` to exit**, because either can hold Nextcloud in maintenance mode, where `occ` refuses their commands and a half-applied change would stay that way until the next start. A setting changed during post-update maintenance or a queued Repair therefore applies once that work finishes, which on a large instance can be hours.

**`finish-upgrade` runs after the web daemon is ready, not before it**, which is what makes it safe. In the normal case the upgrade has already happened during init and this is a no-op; when it does have work to do, Apache is up serving the maintenance page while `occ upgrade` runs, exactly as a manual recovery would. It fails open — nothing it does can prevent the service from serving.

Apache also carries a generated `startos-office.conf`, written into the container's filesystem on every start; the four proxy modules it needs are enabled in the image, and so is `AllowEncodedSlashes NoDecode` on the default virtual host, which a virtual host does not inherit from server-level config. It puts the chosen document server on Nextcloud's own origin — `/browser`, `/cool` and `/hosting` for Collabora, `/ds-vpath` for ONLYOFFICE — which is what lets the editor work on every address Nextcloud is reachable at rather than one. The file is empty when no office suite is selected.

For Collabora it also rewrites the WOPI discovery response, stripping the absolute origin out of every `urlsrc` so the editor loads same-origin — Nextcloud otherwise copies Collabora's own absolute address into the editor frame verbatim, pinning it to one address. Tracked upstream as nextcloud/richdocuments#6019; if that lands, the rewrite can go.

## Volume and Data Layout

Three volumes.

| Volume      | Mount Point           | Purpose                                                                      |
| ----------- | --------------------- | ---------------------------------------------------------------------------- |
| `nextcloud` | `/var/www/html`       | The whole Nextcloud tree: user files, `config/`, apps, and the deployed code |
| `db`        | `/var/lib/postgresql` | The PostgreSQL data directory                                                |
| `main`      | — (host side)         | `store.json`; never mounted into a container                                 |

An external-storage source's volume is mounted into the Nextcloud container as well — NextExplorer's lands at `/mnt/nextexplorer` and FileBrowser Quantum's at `/mnt/filebrowser`, outside the `nextcloud` volume. NextExplorer's volume root is a list of locations rather than one tree, so it gets one `files_external` entry per location and none for the root: `Files` as `/NextExplorer`, and every other top-level directory as `/NextExplorer (<location>)` — its File Browser import lands in a location of its own, as can a service pointed at one, and its Add Location action adds more. The root is never exposed, because it also holds every account's private `_users` tree, hidden directories are skipped as they are in NextExplorer's own Locations list, and a directory `www-data` cannot open yet — one another service has just created under its own uid — is left out until it can. **Only a location that exists gets an entry, `Files` included**: NextExplorer creates it on its first start, and the dependency asks only that NextExplorer be installed, so one that has never run surfaces no `/NextExplorer` folder rather than a broken one. **That mount uses `idmap`** to remap the source's on-disk uid to `www-data`, so Nextcloud simply owns the tree: it reads, writes, and moves files with no permission machinery, and the files it creates land back on disk under the source's own uid so the source can still manage them.

**Every shared volume granted to Nextcloud in StartOS is mounted at `/mnt/volumes/<volume name>`**, read-only or writable as granted, and gets a `files_external` entry of its own (see External Storage under Actions). Granting, revoking, renaming a volume or changing its access restarts the service. A volume that is offline when Nextcloud starts is skipped rather than failing the start: its folder stays in Files and Nextcloud reports it unavailable until a start finds the volume online. A local or attached-drive volume keeps its files' on-disk owners: what Nextcloud creates there is owned by `www-data`, and a file another service created is readable or writable by Nextcloud only if its mode allows it; **Fix Shared Volume Permissions** widens on-disk modes without changing StartOS grants. A network-share (CIFS) volume presents files as `nobody`, mode `0666`. The server still enforces the share credentials' permissions; the repair does not apply to these volumes.

## File Models

Two models, and only one of them is upstream's.

| File                | Volume      | Format | Modelled                | Written by                            |
| ------------------- | ----------- | ------ | ----------------------- | ------------------------------------- |
| `config/config.php` | `nextcloud` | PHP    | Yes — `FileHelper.raw`  | Every start, and the Configure action |
| `store.json`        | `main`      | JSON   | Yes — `FileHelper.json` | Install, and several actions          |

`config.php` is PHP, not a config format any parser handles, so the model carries a **PEG grammar** (`php.pegjs`) to read it and a serializer to write it back. **A key outside the shape survives**: every level of the shape is a `z.looseObject`, so `instanceid`, `passwordsalt`, `secret` and anything a Nextcloud app or an admin adds are read, kept and written back. A key the shape models keeps its value too, unless the shape rejects it or pins it to a literal — the enforced list below. A value written in a form the grammar does not model is left exactly as it was found, so a setting the package cannot interpret can never stop it from starting.

**Enforced** — re-asserted whenever the package writes: the database connection (type, name, host, port, user, table prefix), the Valkey memcache trio and its connection, `datadirectory`, `trusted_proxies` (the service bridge's subnet), `filelocking.enabled`, `check_for_working_wellknown_setup`, `overwriteprotocol` (held unset, so a value set by hand is removed), and the four in the table below.

**Derived** — `trusted_domains`, rebuilt from the Web UI binding's hostnames, the StartOS bridge name `startos.internal`, and the [office callback host](#office-suite). The configuration rebuilds when those hostnames or the office callback change, not when unrelated address metadata changes.

**Defaulted** — `overwrite.cli.url` keeps whatever it is set to, but a missing or blank value is replaced with `http://localhost`, the value Nextcloud's own installer writes. Nextcloud's Teams app takes its local instance name from it and fails the personal settings page without one.

**Seeded once** — `dbpassword`, written by Nextcloud's own installer during install; it is also the credential the backup's dump authenticates with.

**Yours** — the five settings the Configure action owns: default locale, default phone region, how long deleted files are kept, the maintenance-window start hour, and whether new accounts get skeleton files.

Four settings depart from what upstream would do:

| Key                                | Here                                 | Why                                                                                                                           |
| ---------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `updatechecker`                    | `false`                              | Nextcloud's own updater is not the update path here — StartOS ships the new image                                             |
| `updater.server.url`               | a reserved never-resolving address   | `occ update:check` is the one path `updatechecker` does not gate, and it would otherwise reach Nextcloud's real update server |
| `integrity.check.disabled`         | `true`                               | The image adds `ffmpeg` and the package rewrites `config.php`, so the signature check would fail on a correct install         |
| `default_certificates_bundle_path` | `/etc/ssl/certs/ca-certificates.crt` | Nextcloud's shipped CA bundle changes only with a Nextcloud release; the system store is current with every image build       |

`store.json` is StartOS state that has no place in `config.php`: the install-time admin password (held only until it is shown once), the queue of long-running `occ` tasks, the external-storage selection and the users each shared volume is available to, the Talk call mode, and the office-suite choice — each of the last two alongside a signature of what was last applied for it, which is how a reconcile knows what to clear before it writes.

## Dependencies

None are required. All are optional and exist only while they are selected.

| Dependency           | Kind      | Health checks    | Required                                                                                              |
| -------------------- | --------- | ---------------- | ----------------------------------------------------------------------------------------------------- |
| `nextexplorer`       | `exists`  | —                | Only while chosen in the External Storage action                                                      |
| `filebrowser`        | `exists`  | —                | Only while chosen in the External Storage action                                                      |
| `coturn`             | `running` | **none**         | Only while Talk Calls is Relay through Coturn in the Configure action                                 |
| `nextcloud-talk-hpb` | `running` | `signaling`      | Only while Talk Calls is High-performance backend in the Configure action                             |
| `collabora-online`   | `running` | `cool`           | Only while chosen in the Office Suite action                                                          |
| `onlyoffice-docs`    | `running` | `documentserver` | Only while chosen in the Office Suite action; published to the Community Registry, not the Start9 one |

The External Storage action offers only the sources whose backing service is actually installed, so an uninstalled one never appears in the form.

**Coturn declares no health check, deliberately.** Coturn's own `TURN Server` check fails until you attach a public domain to it, and naming it here would leave Nextcloud showing a permanently unmet dependency even though Talk works fine without a relay. Coturn's own check already says what is missing.

**The High-Performance Backend names only its `signaling` check**, for the same reason: its TURN Relay Address check is disabled until its relay has a public domain, and calls still work on the LAN without one. Coturn and the HPB are never required together; Talk Calls picks one.

The shared secret is read through a throwaway container that mounts Coturn's `public` volume read-only — so a missing or broken Coturn can never take Nextcloud's own daemons down, and nothing else of Coturn's is in view. The HPB's TURN and signaling secrets, and ONLYOFFICE's JWT secret, are read the same way, from each one's `public` volume.

**The office backends are mutually exclusive**, and only the chosen one is declared. Unlike Coturn they do name a health check: Nextcloud can hand a document to a document server that is up, and cannot to one that is starting.

## Network Access and Interfaces

Two interfaces, both on the same binding and port. WebDAV is the same server under a different path, offered separately so the desktop and mobile sync clients have an address to copy.

| Interface | Id       | Type | Port | Path               | Description                    |
| --------- | -------- | ---- | ---- | ------------------ | ------------------------------ |
| Web UI    | `ui`     | ui   | 80   | `/`                | The web interface of Nextcloud |
| WebDAV    | `webdav` | api  | 80   | `/remote.php/dav/` | Addresses for WebDAV syncing   |

Neither is masked. Nextcloud checks request hosts against its [generated `trusted_domains` list](#file-models).

**Other services on the server reach Nextcloud at `http://startos.internal:<assigned port>`**, the plaintext bridge address of the same binding. The port is assigned per server; [Show Internal Address](#show-internal-address) reads it. To diagnose a caller that gets `400` with `Trusted domain error`, check that `occ config:system:get trusted_domains` lists `startos.internal`. The bridge also has an `https://` address, but its certificate is signed by the server's own root CA, which a caller must trust first.

**Legacy binding retirement:** updates retire container-port 443 and 8080 bindings left on `main` by the StartOS 0.3.5 package, leaving port 80, its assigned external ports, and the host's domains intact. If either legacy binding existed, `reattachUiOnions` in `store.json` stays pending until Tor is installed at `0.4.9.13:1` or newer. Init reattaches unused `nextcloud/main/*` onions to the Web UI on 80 without SSL, retaining their hostnames; addresses already served by a `main` binding are skipped. It clears the flag after every attachment succeeds, or preserves it for a later init after failure. Tor is optional: its absence defers reattachment without failing the Nextcloud update.

**Apache's connection timeouts are raised above every hop in front of it** — `KeepAliveTimeout 75` and `RequestReadTimeout header=90`, via `startos-proxy-keepalive.conf` baked into the image. The StartOS reverse proxy pins each client connection to a single backend connection (it never re-dials) and holds idle client connections for up to 60 seconds, and sync clients poll every 30; Debian's stock timeouts (5 s keep-alive, 20–40 s request-read) closed the backend leg first, which desktop clients experienced as periodic "Network error" disconnect/reconnect flaps, with paired `" -" 408 0` entries from the bridge gateway (`10.0.3.1`) in the service log at each flap. Details in the start-os issue: <https://github.com/Start9Labs/start-technologies/issues/3731>. If those symptoms return, first check the snippet is still enabled: `start-cli package attach nextcloud -n nextcloud-sub -- ls /etc/apache2/conf-enabled/`.

**The request scheme is per-request, derived from the proxy's `X-Forwarded-Proto`.** TLS terminates at the StartOS reverse proxy, which strips any client-supplied `X-Forwarded-Proto`/`X-Forwarded-For` on TLS bindings and injects its own; Apache always sees plain http. Nextcloud honors the header because the proxy connects from the container bridge, which `trusted_proxies` (`10.0.3.0/24`) covers, so PHP-generated URLs come out `https` on TLS addresses and `http` on plain ones (an onion binding) — which is why `overwriteprotocol` is deliberately kept unset. The image's `mod_remoteip` is disabled (`APACHE_DISABLE_REWRITE_IP=1`) so `REMOTE_ADDR` always is the proxy's IP and that trust can never break. The one place PHP can't help is Apache's own `.htaccess` redirects — `/.well-known/carddav`, `/.well-known/caldav`, and the WebDAV-client redirect on `/` — which absolutize from Apache's scheme; `startos-dav-redirects.conf`, baked into the image, issues those with the forwarded scheme instead, and Nextcloud has no PHP fallback for them (its well-known controller serves only `webfinger`/`nodeinfo`). Details: <https://github.com/Start9Labs/nextcloud-startos/issues/137>. To diagnose, `curl -sk -o /dev/null -w '%{http_code} %{redirect_url}' https://<address>/.well-known/carddav` must redirect to an `https://` URL; an `http://` target means the conf is missing or the header chain is broken.

## Installation and First-Run Flow

Install is not a matter of writing a config and starting: the package brings the whole stack up under `runUntilSuccess`, lets Nextcloud's own installer run to completion against the bundled database, and tears it down again. The admin account is created as `admin` with a generated password, and the PostgreSQL password is generated at the same time.

A `critical` task then asks you to reveal the admin password. **The action that does so is available only while the service is stopped, and it clears the password from the store once shown** — so save it when it is offered. If it is lost afterwards, Reset Admin Password is the way back in.

**Updates run during init, inside StartOS's snapshot.** When the bundled Nextcloud release is newer than the installed one, the package runs the image's own upgrade to completion before the service ever starts; a failure or a thirty-minute timeout fails init and StartOS rolls the whole update back. Skipping more than one major version is refused before the version graph runs, with a clear error rather than a failure mid-run, because Nextcloud only supports one major at a time. The refusal also sets a data version an earlier failed attempt left ahead of the installed Nextcloud back to that Nextcloud's release, so the intermediate release it names installs from the version list.

**Every update also queues post-update maintenance**: `occ db:add-missing-indices`, then `occ maintenance:repair --include-expensive`, run as a queued task once the service is up. Nextcloud leaves both out of `occ upgrade` because they can take a long time on a large instance, and its administration settings warn about missing indices and mimetype migrations until they run. Only a failure posts a notification; it names the Repair action, which runs the same two commands. **`maintenance:repair` holds Nextcloud in maintenance mode for its whole run**: the web check stays green while every page and DAV request answers 503. It also runs every enabled app's post-migration repair steps, so one that hangs — Recognize's dependency installer downloads with no time limit — holds maintenance mode indefinitely. There is deliberately no timeout, since the expensive steps can take hours on a large instance; the health check shows the current step and how long it has been silent, and Disable Maintenance Mode brings Nextcloud back while the step carries on. Whenever the repair exits, the task turns maintenance mode off.

## Actions

Thirteen actions in three groups, plus one hidden.

### Configure

The five general settings — default locale, default phone region, how long deleted files are kept, the maintenance-window start hour, and whether new accounts are seeded with skeleton files — plus how Talk calls connect.

- **What it changes:** the first five are keys in `config.php`. **Talk Calls** is `talkCalls` in `store.json` — `direct`, `coturn` or `hpb`; through it the package's Coturn or HPB dependency, Apache's signaling proxy, and Nextcloud Talk's own STUN, TURN and signaling settings, which the `talk` oneshot reconciles on the next start.
- **Cost:** seconds, then a restart.
- **Repeat safety:** idempotent; the form is pre-filled.

**Delete Files in Trash** sets `trashbin_retention_obligation`. Nextcloud's default (`auto`) keeps a deleted file for at least 30 days and then removes it only as disk space is needed, so on a server with room to spare the trash grows without bound; the presets write `auto, <days>` to cap it, or `disabled` to keep everything. Only the maximum is offered — Nextcloud's `D1, D2` form also sets a guaranteed floor, which would hold files past the cap the user chose.

**Coturn is advertised only once it has a public domain.** With Relay through Coturn chosen but Coturn lacking one, no relay is configured and the Talk Calls health check names the missing public domain — Talk falls back to direct connections, which is what it would do anyway.

**High-performance backend points Talk at three things:** the HPB's TURN relay, as `turn:` and `turns:` entries on its public domain or, without one, a `turn:` entry on each of the server's private IPv4 addresses; a STUN entry on the plain listener; and the signaling server at `https://<host>/standalone-signaling/`, where `<host>` is the first of the Web UI's HTTPS addresses in this order: a public domain, a private domain, its `.local` name, a LAN IPv4. Apache proxies that path to the HPB's bridge-only signaling port (`startos-talk.conf`, written before the web daemon starts). Talk hands the URL to every browser and also calls it itself, so a host name is mapped to the StartOS bridge in the container's `/etc/hosts` and the signaling entry is added without `--verify`: the call never leaves the server. Nothing is applied until the HPB is installed and has published its secrets.

Either mode does nothing until the Talk app itself is installed from the Nextcloud app store **and enabled** — `occ` exposes an app's command namespace only while it is enabled, and a major Nextcloud upgrade disables any app without a compatible release. Until then the oneshot logs that it is waiting and the Talk Calls health check names the missing app. Restart Nextcloud after installing or re-enabling Talk to retry the setup.

**Only the entries this package added are ever touched.** The `talk` oneshot records what it applied and deletes exactly that before writing the new set, so Talk's default `stun.nextcloud.com:443` and anything an admin added by hand survive. Pending signaling URLs are recorded before writes so an interrupted reconcile can retry without claiming an admin's entry. Removing the default STUN server is a deliberate choice left to the admin — see Limitations.

**Talk has one secret shared by all signaling servers.** An admin-configured signaling entry therefore blocks HPB setup before any Talk settings are changed; the Talk Calls health check and service logs explain the conflict. Remove that entry in Nextcloud's Talk administration settings and restart Nextcloud to use the packaged HPB, or leave Talk Calls on Direct only to manage signaling manually.

### External Storage

Surfaces files from another StartOS service or a shared volume through Nextcloud's built-in External Storage app. The user picker lists Nextcloud usernames, not display names.

- **What it changes:** the selection in `store.json`; through it the package's dependency, the container mount, and Nextcloud's own `files_external` entries, which the `external-storage` oneshot reconciles on the next start.
- **Cost:** seconds, then a restart.
- **Repeat safety:** idempotent — the oneshot compares a signature of the desired state against the applied one and does nothing when they match.
- **Availability: only while the service is running**, since the per-source user picker reads the live Nextcloud user list.
- **Per-source scoping.** Each source is off, available to all users, or restricted to a chosen set, and every location of a source follows that one choice. An entry is created already restricted, never open first and narrowed afterwards. Clearing a source deletes its `files_external` entries; it does not delete any files.
- **Nextcloud's scoping is the only access control on the mounted files.** NextExplorer runs with per-account location access (`USER_VOLUMES`), but that list is NextExplorer's own and does not reach Nextcloud: every Nextcloud user the action selects sees every location, whichever NextExplorer accounts can see it.
- **Locations are read when the service starts, not while it runs.** A location that appears later — the File Browser import, a service given a location of its own, one made with NextExplorer's Add Location action — shows up in Files after the next restart; the `external-storage` oneshot runs one `find` per start and touches Nextcloud only when the set of locations has changed. A location that has gone loses its entry at that same point. **A renamed location is a new folder to Nextcloud**, which keys a local storage by its directory: favourites, tags and shares made under the old name do not follow it, whereas an entry deleted and created again on the same directory gets all of them back. What a re-created entry does lose is its own settings — a folder name or the sharing option an admin set on it — so a volume that cannot be read leaves every location's entry as it is, and the next start tries again.
- **A location's entry is matched by the directory it points at, not by its name**, so a folder renamed in Nextcloud's own External storage settings is kept rather than duplicated.
- **Subfolder entries.** The action stores each source-relative path, Files mount point and user list in `externalStorageSubfolders`. For NextExplorer the path starts with a location; a subfolder on a missing location waits for it. At start, the package creates any missing directories as `www-data`, mapped to the source's uid. It opens each subfolder through a writable idmapped view with symlink traversal disabled, then pins that directory at a private mount point under `/mnt/nextcloud-subfolders/<source>`. Nextcloud uses those mount points instead of resolving links under the source itself. If the view or a pin cannot be set up, only that subfolder is unavailable: its folder shows as unavailable in Files, the service logs say why, Nextcloud and the source's own folders keep running, and the next start tries again. If a directory cannot be pinned, only its subfolder entry is unavailable. The source's original Files entries still expose the whole tree to their users.
- **The package manages only the subfolder entries it creates.** A `start9_subfolder_dir` mount option identifies the entry, even if its Files folder is renamed. On start, Nextcloud's tagged entries are reconciled with the action's folder names and users. An untagged entry is not adopted or removed. If a Files folder name is already used by an untagged entry, the service logs report the conflict; choose a different name in the action.

**Shared volumes need no selection: the grant is the switch.** The entry's _Read only_ option follows the grant. `sharedVolumeUsers` retains user choices by volume id across revocation. The action leaves omitted choices unchanged. `sharedVolumeFolders` remembers package-assigned folder names so a retry does not take them for custom names.

- **Nextcloud identifies the volume by its id, not its name.** Each Local entry uses `/mnt/nextcloud-shared-volumes/<volume id>` as its data directory. That path links to the StartOS mount only while it is available. Nextcloud keys the file index by the Local data directory, so a rename keeps its file ids and a different volume reusing a name does not inherit them. A rename updates only the default Files folder name. The package chooses a distinct folder when that name conflicts with another external mount or a registered source's default.
- **Revoking removes the entry without touching the files.** An offline volume is still granted and retains its entry.
- **Read/write is real write access.** Every Nextcloud user the volume is available to can create, change, move and delete its files, and those changes happen on the volume itself, for every other service that uses it.

### Office Suite

Selects the document server that opens office files — Collabora Online, ONLYOFFICE Docs, or none. Collabora is labelled recommended in the form and is the right answer for most installs; the trade-off is set out in `instructions.md` under **Which one to choose**, and rests on a measured round-trip rather than a marketing claim: both engines preserve text, tables, images, links, footnotes and fields exactly, but LibreOffice rewrites style-inherited formatting as direct formatting on each run, where ONLYOFFICE returns the file byte-identical in structure.

- **When to run it:** after installing one of the two services, and again to switch or to turn editing off.
- **What it changes:** `officeSuite` in `store.json`. Through it: the package's dependency on that service, Nextcloud's own bridge IP in `trusted_domains`, the generated Apache proxy that serves the editor from Nextcloud's own origin, and — on the next start, via the `office-suite` oneshot — the connector app's own settings.
- **Cost:** seconds, then a restart.
- **Repeat safety:** idempotent; the form is pre-filled with the current choice.

**Only one connector app may be enabled.** `richdocuments` drops the Microsoft formats out of its default-open capability whenever it finds `onlyoffice` or `officeonline` enabled, and the other app does not pick them up unless it is configured too — so Word, Excel and PowerPoint files open in neither and download instead, with nothing in Nextcloud saying why. The `office-connectors` health check fails while that is the case and names the app to disable.

**Switching deletes the settings written for the previous backend and disables its connector**, so a connector is never left pointed at a service that has since been uninstalled, and the two are never enabled at once — which is the state that stops Word, Excel and PowerPoint opening in either.

**It installs and enables the connector app on a change of selection.** The `office-suite` oneshot runs `occ app:install` for **Nextcloud Office (Collabora)** or **ONLYOFFICE** when that app is absent, and `occ app:enable` when it is present but switched off. Because it sits behind the signature check it fires only when the selection changes, never on an ordinary start — so an app the user later removes or disables stays that way, and the health check reports it rather than the package silently putting it back. Neither command overrides Nextcloud's own compatibility check, so an app with no release for the running major version is refused rather than force-enabled.

**The reconcile waits for the document server to report healthy before it touches anything.** The `office-suite` oneshot watches the chosen service's status and blocks until its own health check passes — `cool` for Collabora, `documentserver` for ONLYOFFICE. That check fetches the same endpoint this package depends on, so passing it means the work below can succeed rather than merely that something is listening. It matters most for `richdocuments:activate-config`, which refreshes the cached discovery document by fetching it: a fetch that fails partway leaves the app holding a WOPI url with no discovery behind it, and every document then opens to a spinner that never resolves.

The wait is a subscription, not a poll. It runs no commands, cannot fail, and releases the moment the service becomes ready — a few tens of seconds into an ordinary start, or whenever the user installs the service if they selected it first. A bridge address is not a usable readiness signal here: the port is bound, and the address therefore resolves, well before `coolwsd` accepts its first connection.

**A step that fails past that gate is retried, not reported.** The oneshot throws, so the SDK re-invokes it on a widening backoff capped at thirty seconds, and every attempt passes through the gate first — a document server that has gone away parks the retry rather than spinning it. The command's output is in the service log on each attempt, and the Office Connector check reads _Setting up …_ until an attempt succeeds. Nothing else is needed to recover: an app installed by hand, or an app store that comes back, is picked up by the next attempt.

**The callback address and its `trusted_domains` entry come from one value.** The document server fetches and saves files at Nextcloud's own bridge address: the numeric `lxcbr0` IPv4 row of the Web UI binding, on its assigned plaintext port (`--callback-url` for Collabora, `StorageUrl` for ONLYOFFICE). That IP is added to `trusted_domains`. Without it, Nextcloud answers every callback with `Trusted domain error`, and the editor opens but fails to load the document. Older Collabora packages allowlist the numeric WOPI endpoint, not `startos.internal`. To diagnose, compare `occ config:app:get richdocuments wopi_callback_url` (or `onlyoffice StorageUrl`) with `occ config:system:get trusted_domains`: the callback's host must be in the list.

### Show Internal Address

Shows the address other services on this server, such as n8n, use to reach Nextcloud: the WebDAV address (`http://startos.internal:<port>/remote.php/webdav`) and the bare server address.

- **When to run it:** when connecting another service, and again if that service can no longer connect after Nextcloud was reinstalled or its port was reassigned.
- **What it changes:** nothing. It reads the Web UI binding's plaintext bridge address at that moment.
- **Cost:** immediate, no restart. Available whether Nextcloud is running or stopped.

**Nextcloud builds absolute links from the host a request came in on**, so a link returned to a service that called the internal address, such as a new share link, starts with `http://startos.internal:<port>` and does not open in a browser. Replace that part with one of the Web UI's addresses before passing the link on.

### Maintenance — Reset Admin Password, Disable Maintenance Mode, Disable Non-default Apps, Scan Files, Fix Shared Volume Permissions, Repair

- **Reset Admin Password** generates a new password for a chosen admin account and shows it once. Only while running; the picker lists the usernames of current members of Nextcloud's `admin` group. It carries a warning, so StartOS asks for confirmation first — it replaces on invocation rather than revealing the current password, and signs that user out.
- **Disable Maintenance Mode** clears a stuck maintenance flag. Only while running. **Wait first** — brief maintenance mode after an update or a restart is normal, and Post-Update Maintenance and Repair hold it for their whole run. This is for when it has outlasted those, or when their health check has shown _no output_ for over an hour. It carries a warning, so StartOS asks for confirmation first: it ends maintenance mode even under an update that is still running.
- **Disable Non-default Apps** turns off every enabled app that Nextcloud does not ship, preserving the bundled set plus Calendar and Contacts. It is the recovery for an app that has made the UI return an Internal Server Error. Apps are disabled one at a time, and the result lists any that could not be — a fataling app is exactly what this action targets, so its own failure must not hide what did get disabled. Only while running, and **stable apps must be re-enabled individually afterwards.**
- **Scan Files** rebuilds the file-cache index, which is what makes files added outside Nextcloud — over WebDAV's back door, rsync, or an external-storage mount — appear with correct sizes and turn up in search.
- **Fix Shared Volume Permissions** queues `chmod -R a+rwX` and `occ files_external:scan` for one shared volume on the server or an attached drive. It addresses files and folders saved under another service's uid with restrictive modes (for example, File Browser's `0640`/`0750`), which can cause a 503 when opening a file or make a folder appear empty. The scan refreshes the file cache without relying on directory mtimes. The job checks the current read/write grant and its Nextcloud External Storage entry before changing modes. It does not retain the old modes, change StartOS grants, or run on network shares.
- **Repair** runs `occ db:add-missing-indices`, then Nextcloud's built-in repair routine including its expensive steps (`maintenance:repair --include-expensive`), against database inconsistencies, stale cache entries, broken shares, and the missing-indices and mimetype-migration warnings in administration settings.

### App Commands — Download Machine Learning Models for Recognize, Index Media for Memories, Setup Map for Memories

Three commands belonging to Nextcloud apps you install yourself. Each refuses up front if the app's files are not on the volume, so the error names the missing app rather than surfacing as an `occ` failure.

- **Download Machine Learning Models** fetches Recognize's models — up to fifteen minutes and 1–2 GB.
- **Index Media for Memories** forces a full media re-index. Memories already re-indexes every five minutes on its own, so this is for forcing the issue.
- **Setup Map for Memories** downloads roughly 2–3 GB of geometry data and re-indexes for reverse geotagging.

### Queued tasks, and what "restarts the service" means

Scan Files, Repair, Fix Shared Volume Permissions, and the three App Commands queue work and return immediately. Nextcloud restarts to pick up the jobs in the main container. The shared-volume repair runs after external storage is reconciled and is not replayed from a restored Nextcloud backup.

- **Cost:** minutes to hours, plus the restart. The work continues after the action returns.
- **Repeat safety:** invoking one while it is already queued or running is a no-op that says so. All of the underlying commands are idempotent, so an interrupted run simply resumes on the next start.
- **Where progress shows.** While one runs it has its own health check on the service's status page. When it finishes, that check disappears — so the durable signal is a **notification**, posted whether it succeeded or failed (post-update maintenance posts one only on failure). A failure notification carries the reason or the command's exit code and last sixty lines of output.

### Get Admin Credentials (hidden)

Not user-facing — it is surfaced by the install task alone. Available only while the service is stopped, it shows the generated admin username and password once and then clears the password from `store.json`.

## Tasks

One task, raised at install.

| Task                  | Severity   | Raised when | Cleared when    |
| --------------------- | ---------- | ----------- | --------------- |
| Get Admin Credentials | `critical` | At install  | The action runs |

`critical` because the password is shown exactly once and discarded; if the task is dismissed without running it, the only route to an admin account is Reset Admin Password.

## Health Checks

Four fixed checks, one while any shared volume is granted, and up to seven that appear only while a queued task is running.

| Check       | Displayed       | Method               | Grace |
| ----------- | --------------- | -------------------- | ----- |
| `postgres`  | Hidden          | `pg_isready`         | —     |
| `valkey`    | Hidden          | `valkey-cli ping`    | —     |
| `nextcloud` | "Web Interface" | Port 80 is listening | 5 min |
| `cron`      | Hidden          | Always healthy       | —     |

The database check reports `starting` until `pg_isready` succeeds; the cache check reports `failure` until `valkey-cli ping` returns `PONG`. Neither check is displayed.

**The five-minute grace on the web check is upgrade cover.** Restoring an older backup can still leave the image's entrypoint to run `occ upgrade` before it binds the port, with the UI legitimately down for the migration. Treating that window as "starting" is what stops the status page from inviting a restart mid-upgrade — which is the thing that corrupts it.

A web-interface failure after the grace period is Nextcloud itself: an app that fails to load, a `config.php` value it rejects, or a database it cannot reach. It names the cause in the service logs. A UI reporting "Update needed — use the command line updater" is the case `finish-upgrade` handles automatically on the next start.

The transient checks — Post-Update Maintenance, Recognize Model Download, Memories Indexing, Memories Map Setup, File Scan, Repair, Fix Shared Volume Permissions — exist only while their task is pending, and report `loading` with a progress message throughout. During `maintenance:repair` that message is _Maintenance mode: <current step>_. Once the running command has printed nothing for ten minutes, any of them appends _· no output for <time>_ — a silent step is not necessarily a hung one, but hours of silence usually is.

**Shared Volumes** (`shared-volumes`) — present while any shared volume is granted. It names the volumes that mounted and those that were offline when the service started, and fails while any was offline. It is decided at start and checked once; a volume that comes back online appears on the next start.

**Office Connector** (`office-connectors`) — present only while an office suite is selected, and stateless: each poll re-derives its result from `store.json`, the dependency's status and Nextcloud's enabled-app list, so every state heals on its own. Until the `office-suite` oneshot has applied the selection it reports `loading`: _Waiting for Collabora Online to be ready_ while the document server's own health check is not passing — the dependency entry on the service page already says why — and _Setting up Nextcloud Office (Collabora)…_ once it is, while the connector is installed and configured. Once applied, it reads the enabled-app list and fails in two distinct cases, each with its own instruction. Reading that list boots PHP, so a passing check polls every two minutes and a failing one every fifteen seconds; the loading states, which read nothing from Nextcloud, poll every five. The two-minute ceiling is also how long a connector someone has just switched off keeps reading as enabled.

**The selected suite's connector is not enabled.** It has been removed or switched off since the package set it up. The message says _Install_ or _Enable_ accordingly — telling someone to install what they already have is how a message stops being read — and names the other way out: selecting `None` in the Office Suite action. Without this the failure is silent: the document server runs, and nothing in Nextcloud opens in it.

**More than one office connector is enabled.** Everything is running and OpenDocument files still open; what breaks is Word, Excel and PowerPoint, silently. `richdocuments` demotes those formats the moment it sees a rival connector enabled, and the rival does not claim them unless it is configured too. The message names the app to disable.

Both clear on the next poll once the condition is resolved. It is a check rather than a task because a task can be dismissed while the breakage remains.

**Talk Calls** (`talk-calls`) — present only while Talk Calls is Coturn or High-performance backend. It reports, in order:

- **What the chosen mode is missing**, as a failure, before anything is applied: the service is not installed or has not published its secret; Coturn has no public domain; the HPB's relay has no address; Nextcloud has no HTTPS address for the signaling URL.
- **Why the `talk` oneshot stopped**, as a failure: the Talk app is not enabled, a hand-added signaling server blocks HPB setup, or an `occ` call failed. The last clears only on a restart, since that is when the oneshot retries.
- **Waiting**, as `loading`, while the oneshot has not run yet: _Waiting for maintenance to finish_ while a queued task is pending, otherwise _Applying Talk settings…_.
- **Success** once the settings are applied, or already were.

The outcome is held for the life of the daemon chain, so a Talk app disabled after the settings were applied is not noticed until the next start. Each start checks that Talk is enabled even when the stored settings already match. Installing or re-enabling Talk after a failure also needs a restart.

## Backups and Restore

Mixed, and each half is scoped deliberately.

- **`db` is dumped, not copied.** `Backups.withPgDump` takes a logical dump, authenticating with the `dbpassword` read out of `config.php`.
- **`main` is copied wholesale** — `store.json`.
- **Three subpaths of `nextcloud` are synced**: `data/` (user files and app data, except the root-level log files `nextcloud.log` and `nextcloud.log.1` and the contents of the preview cache, `appdata_<instanceid>/preview/`), `config/` (`config.php`), and `custom_apps/` (apps you installed). The rest of the volume — Nextcloud's own code and its built-in `apps/` — is not, because it comes from the image.
- **External-storage sources are deliberately excluded.** Their files live on the source service's volume, mounted in from outside the synced paths, and that service backs up its own data. Only the mount's configuration and its filecache index travel in the dump, which is enough for the mount to re-link itself on restore.
- **Shared volumes are excluded too.** Each is a StartOS backup item of its own, and the backup runs with shared mounts disabled. A volume restored from a backup is a new volume, with a new id and no grants: give Nextcloud access to it again, and it appears as a new folder.

**Restore is complete** for everything Nextcloud owns — files, accounts, shares, and installed apps all return. The local thumbnail cache does not: restore init clears metadata for the previews omitted from the local data volume, and Nextcloud regenerates those thumbnails on demand. It leaves object-store preview metadata untouched. If the restored server publishes different addresses, `trusted_domains` is rebuilt from the live ones on the first start rather than carried over.

## Limitations and Differences

The package supports local primary storage, not primary object storage. Nextcloud's External Storage mounts are separate from primary storage.

1. **The package re-asserts the settings it enforces in `config.php`.** A hand edit to one of the enforced keys listed above is overwritten — or, for `overwriteprotocol`, removed — the next time the package writes the file. Every other key, modelled or not, keeps whatever you set as long as the shape accepts it.
2. **Nextcloud's in-app updater is disabled and its update server is unreachable by design.** Updates arrive as new StartOS package versions, and they run during init inside a snapshot so a failed one rolls back. `occ update:check` consequently reports nothing available, whatever upstream has released.
3. **Skipping a major version is refused.** Nextcloud upgrades one major at a time, and the package fails the update before anything changes rather than mid-run.
4. **The code-integrity check is disabled**, because the image adds `ffmpeg` and the package rewrites `config.php`.
5. **PostgreSQL and Valkey are private sidecars.** Neither can be shared with another service or replaced with an external instance.
6. **The admin password is shown once and then discarded.** Reset Admin Password is the only recovery.
7. **The long-running actions restart the service** to run their work, and continue after the action returns.
8. **External storage is limited to registered sources** — NextExplorer and FileBrowser Quantum — while that service is installed, and to the shared volumes granted to Nextcloud. **Nextcloud's own data directory stays on the `nextcloud` volume**: it cannot be moved onto a shared volume.
9. **Talk's default `stun.nextcloud.com:443` is left in place** when Talk calls use Coturn or the HPB. The relay's own STUN entry is added alongside it rather than replacing it, since removing an entry the package did not add is the admin's call; delete it in Talk's admin settings to keep reflexive discovery entirely on your own server.
10. **Talk calls use Coturn, the HPB, or neither.** There is no field for an external TURN or signaling server — configure one directly in Talk's admin settings instead, and leave Talk Calls on Direct only.
11. **No riscv64 build.** x86_64 and aarch64 only.
12. **A single request is capped at 1 GiB.** Apache's `LimitRequestBody` is the upstream image's `APACHE_BODY_LIMIT` default (1073741824), which the package doesn't set, so a one-request WebDAV `PUT` above it gets `413` and `PHP_UPLOAD_LIMIT` (`20480M`) never binds. Chunked uploads — the web uploader and the desktop and mobile clients, 100 MiB chunks by default (`max_chunk_size`) — have no per-file cap but free disk space.

---

## Quick Reference for AI Consumers

```yaml
package_id: nextcloud
image: ./nextcloud.Dockerfile # FROM nextcloud:*-apache, plus ffmpeg and php-soap; also postgres and valkey/valkey
architectures:
  - x86_64
  - aarch64
subcontainers:
  - nextcloud-sub # web daemon, /cron.sh and occ oneshots; the one to attach to
  - postgres-sub # private database
  - valkey # memcache, locking, distributed cache
  - coturn-secret-read # temporary; reads Coturn's shared secret
  - nextcloud-talk-hpb-secret-read # temporary; reads the HPB's secrets
volumes:
  nextcloud: /var/www/html
  db: /var/lib/postgresql (in postgres-sub)
  main: host side (store.json)
shared_volumes: /mnt/volumes/<volume name> # every grant, read-only or writable as granted; a files_external entry each
file_models:
  - /var/www/html/config/config.php
  - store.json
startos_managed_env_vars:
  - POSTGRES_DB
  - POSTGRES_USER
  - POSTGRES_HOST
  - POSTGRES_PASSWORD # install and the bundled database only
  - PGDATA
  - PHP_MEMORY_LIMIT
  - PHP_UPLOAD_LIMIT
  - NEXTCLOUD_ADMIN_USER # install only
  - NEXTCLOUD_ADMIN_PASSWORD # install only
  - NEXTCLOUD_UPDATE # the init-time upgrade run only
dependencies:
  - nextexplorer # optional, exists; only while selected as an external-storage source
  - filebrowser # optional, exists; only while selected as an external-storage source
  - coturn # optional, running, no health checks; only while Talk Calls is Relay through Coturn
  - nextcloud-talk-hpb # optional, running, health check `signaling`; only while Talk Calls is High-performance backend
  - collabora-online # optional, running, health check `cool`; only while selected as the office suite
  - onlyoffice-docs # optional, running, health check `documentserver`; only while selected as the office suite; Community Registry
interfaces:
  ui: { type: ui, port: 80 }
  webdav: { type: api, port: 80 } # same binding, path /remote.php/dav/
actions:
  - set-config
  - external-storage # only-running
  - set-office-suite
  - internal-address # read-only; shows the startos.internal address
  - reset-admin # only-running
  - disable-maintenance # only-running
  - disable-unstable-apps # only-running
  - scan-files # queued; restarts the service
  - shared-volume-permissions # queued; only-running; writable local or attached drive
  - repair # queued; restarts the service
  - download-models # queued; requires the Recognize app
  - index-memories # queued; requires the Memories app
  - index-places # queued; requires the Memories app
  - get-admin-credentials # hidden, only-stopped; shown once then discarded
tasks:
  - { action: get-admin-credentials, severity: critical }
health_checks:
  - postgres # hidden
  - valkey # hidden
  - nextcloud # displayed "Web Interface"
  - cron # hidden
  - shared-volumes # only while a shared volume is granted
  - office-connectors # only while an office suite is selected
  - talk-calls # only while Talk Calls is Coturn or High-performance backend
  - post-update # only while that task is pending; queued on every update
  - recognize-models # only while that task is pending
  - memories-indexing # only while that task is pending
  - memories-map-setup # only while that task is pending
  - scan-files # only while that task is pending
  - repair # only while that task is pending
  - shared-volume-permissions # only while that task is pending
```
