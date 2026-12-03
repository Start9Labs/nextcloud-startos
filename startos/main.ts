import { manifest as filebrowserManifest } from 'filebrowser-quantum-startos/startos/manifest'
import { manifest as nextexplorerManifest } from 'nextexplorer-startos/startos/manifest'
import { T } from '@start9labs/start-sdk'
import {
  EXTERNAL_STORAGE_SOURCES,
  ExternalMountRow,
  ExternalStorageSource,
  LOCAL_STORAGE,
  SharedVolumeEntry,
  driveDataDir,
  driveMountPoint,
  driveOf,
  drivesOf,
  externalStorageMeta,
  isSharedVolumeMount,
  mountDataDir,
  sharedVolumePath,
} from './externalStorage'
import { configPhp } from './fileModels/config.php'
import {
  ACTION_IDS,
  ActionId,
  isPending,
  storeJson,
} from './fileModels/store.json'
import { i18n } from './i18n'
import { sdk } from './sdk'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import {
  appliedOfficeSuite,
  CONNECTOR_APP_TITLES,
  DS_VPATH,
  isOfficeSuite,
  officeMountpoint,
  OFFICE_CONNECTOR_APPS,
  officeSecretPath,
  officeSuiteMeta,
  OfficeSuite,
  OnlyofficeSettingKey,
  OO_JWT_HEADER,
  renderOfficeProxyConf,
} from './officeSuite'
import {
  coturnHostId,
  coturnId,
  coturnInterfaceId,
  coturnMountpoint,
  coturnSecretPath,
  getBaseDaemons,
  getNextcloudEnv,
  getNextcloudSub,
  getPostgresEnv,
  getPostgresSub,
  getValkeySub,
  hasNextcloudApp,
  hpbId,
  hpbMountpoint,
  hpbSignalingHostId,
  hpbSignalingPort,
  hpbSignalingSecretPath,
  hpbTurnHostId,
  hpbTurnInterfaceId,
  hpbTurnSecretPath,
  TALK_SIGNALING_PATH,
  readDependencySecret,
  readEnabledApps,
  nextcloudMount,
  TALK_APP,
  uiPort,
} from './utils'

// Nextcloud leaves both out of `occ upgrade` and nags in admin settings until they run.
const DEFERRED_UPGRADE_STEPS = [
  ['db:add-missing-indices', '--no-interaction'],
  ['maintenance:repair', '--include-expensive', '--no-interaction'],
]

// Run in order; the first failure ends the task.
const OCC_ARGS: Record<ActionId, string[][]> = {
  postUpdate: DEFERRED_UPGRADE_STEPS,
  downloadModels: [['recognize:download-models']],
  indexMemories: [['memories:index']],
  indexPlaces: [['memories:places-setup']],
  scanFiles: [['files:scan', '--all']],
  repair: DEFERRED_UPGRADE_STEPS,
}

// On failure a task's notification shows the last LOG_TAIL_LINES lines of its
// combined stdout/stderr ("View Details" body). The full output is always in
// the service logs; while the task runs we retain only this tail in memory, so
// a chatty command that prints thousands of progress lines never accumulates
// more than ~LOG_TAIL_LINES of them here.
const LOG_TAIL_LINES = 60

type TaskProgress = { command: string; step: string | null; lastOutput: number }
const taskProgress = new Map<ActionId, TaskProgress>()
const QUIET_NOTICE_MS = 10 * 60_000

// Notification copy posted to the StartOS notifications panel when a
// long-running task's oneshot exits — `ok` on a clean exit (code 0), `failed`
// otherwise; a null `ok` posts nothing on success. The per-task health check disappears on the next chain rebuild,
// so this panel entry is the user's only durable signal that the work finished
// (and, on failure, that it needs re-running). Title + one-line message; on
// failure the notification also carries the exit code (or terminating signal)
// and the output tail as a markdown `data` body (built by `logDetails`).
const TASK_NOTICE: Record<
  ActionId,
  {
    ok: { title: string; message: string } | null
    failed: { title: string; message: string }
  }
> = {
  postUpdate: {
    ok: null,
    failed: {
      title: i18n('Post-Update Maintenance Failed'),
      message: i18n(
        'Adding missing database indices or migrating file types after the update exited with an error — tap for the last log lines. Run the "Repair" action to retry.',
      ),
    },
  },
  downloadModels: {
    ok: {
      title: i18n('Recognize Models Downloaded'),
      message: i18n(
        'The Recognize app has finished downloading its machine learning models. Object and face recognition is now available.',
      ),
    },
    failed: {
      title: i18n('Recognize Model Download Failed'),
      message: i18n(
        'The Recognize model download exited with an error — tap for the last log lines. Re-run the "Download Machine Learning Models for Recognize" action to retry.',
      ),
    },
  },
  indexMemories: {
    ok: {
      title: i18n('Memories Indexing Complete'),
      message: i18n('The Memories app has finished re-indexing your media.'),
    },
    failed: {
      title: i18n('Memories Indexing Failed'),
      message: i18n(
        'The Memories media re-index exited with an error — tap for the last log lines. Re-run the "Index Media for Memories" action to retry.',
      ),
    },
  },
  indexPlaces: {
    ok: {
      title: i18n('Memories Map Setup Complete'),
      message: i18n(
        'Map data has finished downloading and your photos have been re-indexed for reverse geotagging in the Memories app.',
      ),
    },
    failed: {
      title: i18n('Memories Map Setup Failed'),
      message: i18n(
        'The Memories map setup exited with an error — tap for the last log lines. Re-run the "Setup Map for Memories" action to retry.',
      ),
    },
  },
  scanFiles: {
    ok: {
      title: i18n('Scan Complete'),
      message: i18n(
        'The file cache has been rebuilt. Externally synced files should now appear correctly in the Nextcloud UI.',
      ),
    },
    failed: {
      title: i18n('File Scan Failed'),
      message: i18n(
        'The file scan exited with an error — tap for the last log lines. Re-run the "Scan Files" action to retry.',
      ),
    },
  },
  repair: {
    ok: {
      title: i18n('Repair Complete'),
      message: i18n(
        'Nextcloud has been repaired. If you were experiencing file or sharing issues, they should now be resolved.',
      ),
    },
    failed: {
      title: i18n('Repair Failed'),
      message: i18n(
        'The repair routine exited with an error — tap for the last log lines. Re-run the "Repair" action to retry.',
      ),
    },
  },
}

export const main = sdk.setupMain(async ({ effects }) => {
  /**
   * ======================== Setup ========================
   */
  console.info(i18n('Starting Nextcloud...'))

  // The office backend: DESIRED read reactively, ACTUAL non-reactively — the
  // same split as external storage and Talk's relay below. Read here because
  // trusted_domains depends on it.
  const officeSuite = await storeJson
    .read((s) => (isOfficeSuite(s.officeSuite) ? s.officeSuite : null))
    .const(effects)

  // trusted_domains for config.php — the UI interface's hostnames. The mapper
  // reduces all the way to the deduped, sorted string array so the .const()
  // rebuilds the chain only when a hostname actually appears or disappears.
  // Mapping to the raw hostname-info objects instead subscribes to fields we
  // never use (assigned ports, ssl variants, an mDNS entry's gateway list) —
  // OS-side churn in those restarted the whole service in a loop.
  const trustedDomains = await sdk.host
    .getOwn(effects, 'main', (host) => {
      if (!host) return []
      const ui = Object.values(host.bindings)
        .flatMap((b) => Object.values(b.interfaces))
        .find((i) => i.id === 'ui')
      if (!ui) return []
      return [
        ...new Set(
          ui.addressInfo
            .filter({ exclude: { kind: ['link-local', 'bridge'] } })
            .format('hostname-info')
            .map((h) =>
              h.metadata.kind === 'ipv6' ? `[${h.hostname}]` : h.hostname,
            ),
        ),
      ].sort()
    })
    .const()

  // A document server fetches and saves files over the host bridge, so the
  // Host it sends has to be trusted or Nextcloud answers every request with
  // `Trusted domain error`. Nextcloud matches on the host alone, so the bare
  // bridge IP covers whatever port the binding was assigned.
  const osIp = officeSuite ? await sdk.getOsIp(effects) : null
  await configPhp.merge(effects, {
    trusted_domains: osIp
      ? [...new Set([...trustedDomains, osIp])].sort()
      : trustedDomains,
  })

  // Subscribe to `actions.pending` ONLY. The mapped value is the pending
  // timestamps object; runOcc's writes to `actions.completed` produce the same
  // mapped value, so the watcher's eq check dedups them and no chain rebuild
  // fires on task completion. Action invocations (which write `actions.pending`)
  // do change the mapped value and DO trigger a rebuild — that's how a newly
  // queued task gets picked up immediately.
  const pending =
    (await storeJson.read((s) => s.actions.pending).const(effects)) ?? {}
  // Snapshot completed timestamps non-reactively. The oneshot updates this
  // file as it finishes each task, but we don't want those writes to rebuild
  // the chain — re-reading inside the loop keeps our view current.
  const completed = (await storeJson.read().once())?.actions.completed ?? {}

  // External Storage: DESIRED sources read reactively (selecting/clearing the
  // `external-storage` action rebuilds the chain to mount/unmount the source),
  // CONFIGURED sources read non-reactively (the reconcile oneshot writes it; we
  // don't want that write to rebuild — same split as actions.pending vs
  // actions.completed above).
  const sources =
    (await storeJson.read((s) => s.externalStorages).const(effects)) ?? []
  const users =
    (await storeJson.read((s) => s.externalStorageUsers).const(effects)) ?? {}
  const configured =
    (await storeJson.read().once())?.externalStoragesConfigured ?? ''

  // Granting, revoking, renaming or changing a shared volume rebuilds the chain.
  const grants = await sdk.getSharedVolumes(effects).const()
  const volumeUsers =
    (await storeJson.read((s) => s.sharedVolumeUsers).const(effects)) ?? {}
  const volumes: SharedVolumeEntry[] = grants
    .map(({ id, name, readonly }) => ({
      id,
      name,
      readonly,
      users: [...new Set(volumeUsers[id] ?? [])].sort(),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  // Talk's relay and signaling: DESIRED read reactively (choosing a mode in the
  // Configure action rebuilds the chain and reconciles), ACTUAL read
  // non-reactively — same split as the two pairs above.
  const talkCalls =
    (await storeJson.read((s) => s.talkCalls).const(effects)) ?? 'direct'
  // A string names what the chosen mode is missing.
  const talkResolved =
    talkCalls === 'coturn'
      ? await resolveTalkTurn({
          packageId: coturnId,
          hostId: coturnHostId,
          interfaceId: coturnInterfaceId,
          mountpoint: coturnMountpoint,
          secretPath: coturnSecretPath,
          lan: false,
          missing: i18n(
            'Install and start ${service}, or choose another option under Talk Calls.',
            { service: 'Coturn' },
          ),
          noAddress: i18n(
            'Add a public domain to Coturn’s TURN/STUN interface.',
          ),
        }).then((relay) =>
          typeof relay === 'string' ? relay : { ...relay, signaling: null },
        )
      : talkCalls === 'hpb'
        ? await resolveTalkHpb()
        : null
  const talk = typeof talkResolved === 'string' ? null : talkResolved
  let talkOutcome: TalkOutcome | null = null

  // A relay's TURN endpoint plus its shared secret. Its `turn` interface
  // carries the plain `turn:` address (ssl:false) and the edge-terminated
  // `turns:` address (ssl:true) on one domain, each selected by its `ssl` flag.
  // Without a public domain, Coturn yields nothing and the HPB's relay falls
  // back to its private IPv4 addresses, since every HPB call goes through it.
  async function resolveTalkTurn(relay: {
    packageId: string
    hostId: string
    interfaceId: string
    mountpoint: string
    secretPath: string
    lan: boolean
    missing: string
    noAddress: string
  }): Promise<Omit<Talk, 'signaling'> | string> {
    const endpoint = await sdk.host
      .get(
        effects,
        { hostId: relay.hostId, packageId: relay.packageId },
        (host) => {
          const iface =
            host &&
            Object.values(host.bindings)
              .flatMap((b) => Object.values(b.interfaces))
              .find((i) => i.id === relay.interfaceId)
          if (!iface) return 'absent' as const
          const hostnames = iface.addressInfo
            .filter({ visibility: 'public', kind: 'domain' })
            .hostnames.filter((h) => h.port != null)
          const domain = hostnames[0]?.hostname
          if (domain) {
            const forDomain = hostnames.filter((h) => h.hostname === domain)
            const turnPort = forDomain.find((h) => !h.ssl)?.port
            const turnsPort = forDomain.find((h) => h.ssl)?.port
            return {
              hosts: turnPort ? [`${domain}:${turnPort}`] : [],
              turnsHost: turnsPort ? `${domain}:${turnsPort}` : null,
            }
          }
          const lan = relay.lan
            ? iface.addressInfo.nonLocal
                .filter({ visibility: 'private', kind: 'ipv4' })
                .hostnames.filter((h) => !h.ssl && h.port != null)
            : []
          return lan.length
            ? {
                hosts: lan.map((h) => `${h.hostname}:${h.port}`).sort(),
                turnsHost: null,
              }
            : null
        },
      )
      .const()
    if (endpoint === 'absent') return relay.missing
    if (!endpoint) return relay.noAddress

    const secret = await readDependencySecret(effects, {
      dependencyId: relay.packageId,
      volumeId: 'public',
      subpath: null,
      mountpoint: relay.mountpoint,
      path: relay.secretPath,
    })
    if (!secret) return relay.missing

    const { hosts, turnsHost } = endpoint
    return {
      secret,
      // Talk stores a bare `host:port` per entry, so the plain and TLS
      // endpoints — which sit on different ports — are two entries rather than
      // one carrying `turn,turns`. TURN over TLS runs on TCP only.
      turn: [
        ...hosts.map((server) => ({
          schemes: 'turn',
          server,
          protocols: 'udp,tcp',
        })),
        ...(turnsHost
          ? [{ schemes: 'turns', server: turnsHost, protocols: 'tcp' }]
          : []),
      ],
      // Reflexive discovery rides the plain listener; Talk's STUN entries carry
      // no scheme and no credentials.
      stun: hosts,
    }
  }

  // The HPB's relay, plus the signaling server on one of Nextcloud's own HTTPS
  // addresses: Talk hands that URL to every browser and calls it itself.
  async function resolveTalkHpb(): Promise<Talk | string> {
    const missing = i18n(
      'Install and start ${service}, or choose another option under Talk Calls.',
      { service: 'Nextcloud Talk HPB' },
    )
    const relay = await resolveTalkTurn({
      packageId: hpbId,
      hostId: hpbTurnHostId,
      interfaceId: hpbTurnInterfaceId,
      mountpoint: hpbMountpoint,
      secretPath: hpbTurnSecretPath,
      lan: true,
      missing,
      noAddress: i18n('Nextcloud Talk HPB has no address to relay calls on.'),
    })
    if (typeof relay === 'string') return relay
    const secret = await readDependencySecret(effects, {
      dependencyId: hpbId,
      volumeId: 'public',
      subpath: null,
      mountpoint: hpbMountpoint,
      path: hpbSignalingSecretPath,
    })
    // A public domain where there is one, so calls work beyond the LAN.
    const signalingHost = await sdk.host
      .getOwn(effects, 'main', (host) => {
        const ui =
          host &&
          Object.values(host.bindings)
            .flatMap((b) => Object.values(b.interfaces))
            .find((i) => i.id === 'ui')
        if (!ui) return null
        const https = ui.addressInfo.nonLocal.filter({
          predicate: (h) => h.ssl && h.port != null,
        })
        const pick =
          https.filter({ visibility: 'public', kind: 'domain' }).hostnames[0] ??
          https.filter({ kind: 'domain' }).hostnames[0] ??
          https.filter({ kind: 'mdns' }).hostnames[0] ??
          https.filter({ kind: 'ipv4' }).hostnames[0]
        return pick
          ? {
              host: pick.hostname,
              port: pick.port,
              ip: pick.metadata.kind === 'ipv4',
            }
          : null
      })
      .const()
    if (!secret) return missing
    if (!signalingHost)
      return i18n(
        'Nextcloud has no HTTPS address for Talk to reach the backend at.',
      )
    const { host, port, ip } = signalingHost
    return {
      ...relay,
      signaling: {
        host,
        ip,
        server: `https://${host}${port === 443 ? '' : `:${port}`}${TALK_SIGNALING_PATH}`,
        secret,
      },
    }
  }

  // Mount each selected source's volume into Nextcloud's container, read-write.
  // `idmap` remaps the source's on-disk uid to www-data (33) across the userns
  // boundary, so Nextcloud simply OWNS the mounted tree — it traverses, reads,
  // writes and MOVES files with no permission machinery, and files it creates
  // land back on disk as the source's uid so the source can manage them too.
  let mounts = nextcloudMount
  if (sources.includes('nextexplorer')) {
    mounts = mounts.mountDependency<typeof nextexplorerManifest>({
      dependencyId: 'nextexplorer',
      volumeId: 'data',
      subpath: null,
      mountpoint: externalStorageMeta.nextexplorer.mountpoint,
      readonly: false,
      idmap: [{ fromId: 1000, toId: 33 }],
    })
  }
  if (sources.includes('filebrowser')) {
    mounts = mounts.mountDependency<typeof filebrowserManifest>({
      dependencyId: 'filebrowser',
      volumeId: 'data',
      subpath: null,
      mountpoint: externalStorageMeta.filebrowser.mountpoint,
      readonly: false,
      // FileBrowser Quantum writes files as uid 1000 (`user`) → www-data (33). Files
      // other services drop into FB's volume under a different uid surface as
      // `nobody` until those services idmap their FB mount to 1000 as well.
      idmap: [{ fromId: 1000, toId: 33 }],
    })
  }
  const nextcloudSub = sdk.SubContainer.of(
    effects,
    { imageId: 'nextcloud' },
    mounts,
    'nextcloud-sub',
  )
  // An offline volume is skipped rather than failing the start. Nextcloud
  // reports its folder unavailable until a later start mounts it.
  const mountedVolumes: { name: string; mounted: boolean }[] = []
  for (const { id, name, readonly } of grants) {
    const outcome = await nextcloudSub.tryMountSharedVolume({
      id,
      mountpoint: sharedVolumePath(name),
      readonly,
    })
    mountedVolumes.push({ name, mounted: outcome.kind === 'mounted' })
  }
  const volumeNames = (mounted: boolean) =>
    mountedVolumes
      .filter((v) => v.mounted === mounted)
      .map((v) => v.name)
      .join(', ')
  const valkeySub = await getValkeySub(effects)
  const postgresEnv = getPostgresEnv()

  const officeConfigured =
    (await storeJson.read().once())?.officeConfigured ?? ''

  // Nextcloud's own bridge address, which is what the document server is told
  // to fetch and save documents through: plaintext, so neither side needs to
  // trust this server's certificate.
  const ownBridge = officeSuite
    ? await sdk.host
        .getBridgeAddress(effects, {
          hostId: 'main',
          internalPort: uiPort,
          ssl: false,
        })
        .const()
    : null

  const officeBackend = officeSuite
    ? await sdk.host
        .getBridgeAddress(effects, {
          hostId: officeSuiteMeta[officeSuite].hostId,
          packageId: officeSuiteMeta[officeSuite].packageId,
          internalPort: officeSuiteMeta[officeSuite].internalPort,
          ssl: false,
        })
        .const()
    : null

  // Apache reads its configuration once, at startup, so the proxy that puts the
  // editor on Nextcloud's own origin has to be written before the web daemon
  // starts rather than reconciled after it.
  await writeFile(
    `${await nextcloudSub.rootfs}/etc/apache2/conf-enabled/startos-office.conf`,
    officeSuite && officeBackend
      ? renderOfficeProxyConf(officeSuite, officeBackend)
      : '',
  )

  // Browsers and Talk itself reach the HPB's signaling server on Nextcloud's
  // own origin, proxied over the bridge.
  const signalingBackend =
    talkCalls === 'hpb'
      ? await sdk.host
          .getBridgeAddress(effects, {
            hostId: hpbSignalingHostId,
            packageId: hpbId,
            internalPort: hpbSignalingPort,
            ssl: false,
          })
          .const()
      : null
  await writeFile(
    `${await nextcloudSub.rootfs}/etc/apache2/conf-enabled/startos-talk.conf`,
    signalingBackend
      ? [
          `<Location "${TALK_SIGNALING_PATH}">`,
          `  ProxyPass "http://${signalingBackend}/" upgrade=websocket`,
          `  ProxyPassReverse "http://${signalingBackend}/"`,
          '</Location>',
          '',
        ].join('\n')
      : '',
  )
  // Talk calls the signaling server at its public URL; resolving that host to
  // the bridge keeps the call on this server.
  if (talk?.signaling && !talk.signaling.ip) {
    const hostsPath = `${await nextcloudSub.rootfs}/etc/hosts`
    const hosts = (await readFile(hostsPath, 'utf8'))
      .split('\n')
      .filter((l) => l && !l.endsWith('# startos-talk'))
    await writeFile(
      hostsPath,
      [
        ...hosts,
        `${await sdk.getOsIp(effects)} ${talk.signaling.host} # startos-talk`,
        '',
      ].join('\n'),
    )
  }

  // Build the live HealthCheckResult for a long-running-task health check.
  // Re-reads store.json each poll so the displayed state reflects in-flight
  // progress; the check itself is only attached when the chain-build snapshot
  // shows the task pending.
  const taskHealth = (id: ActionId, loadingMessage: string) => async () => {
    const s = await storeJson.read().once()
    const live = isPending(
      s?.actions.pending ?? {},
      s?.actions.completed ?? {},
      id,
    )
    if (live) {
      const p = taskProgress.get(id)
      const step = p?.step ?? '…'
      const message =
        p?.command === 'maintenance:repair'
          ? i18n('Maintenance mode: ${step}', {
              step: step.length > 40 ? `${step.slice(0, 39)}…` : step,
            })
          : loadingMessage
      const quiet = p ? Date.now() - p.lastOutput : 0
      if (quiet < QUIET_NOTICE_MS)
        return { result: 'loading' as const, message }
      const h = Math.floor(quiet / 3_600_000)
      const m = Math.floor(quiet / 60_000) % 60
      return {
        result: 'loading' as const,
        message: `${message} · ${i18n('no output for ${time}', {
          time: h ? `${h}h ${m}m` : `${m}m`,
        })}`,
      }
    }
    // pending cleared — task finished (success or failure). The check
    // disappears on the next chain rebuild; until then, show success briefly.
    return { result: 'success' as const, message: null }
  }

  /**
   * ======================== Daemons ========================
   */
  return (
    getBaseDaemons(
      effects,
      await getPostgresSub(effects),
      nextcloudSub,
      valkeySub,
      postgresEnv,
    )
      .addDaemon('nextcloud', {
        subcontainer: nextcloudSub,
        exec: {
          command: sdk.useEntrypoint(),
          env: getNextcloudEnv(postgresEnv),
        },
        ready: {
          display: i18n('Web Interface'),
          fn: () =>
            sdk.healthCheck.checkPortListening(effects, uiPort, {
              successMessage: i18n('The web interface is ready'),
              errorMessage: i18n('The web interface is not ready'),
            }),
          // A version upgrade normally runs during init now (see
          // bootstrapNextcloud), but restoring an older backup can still leave
          // the entrypoint to run `occ upgrade` before it binds the port, with
          // the UI legitimately down for the migration. Treat that window as
          // "starting", not "failed", so the status page doesn't bait a restart
          // mid-upgrade (which is what corrupts it). This is only display polish
          // — the `finish-upgrade` oneshot below is the real safety net.
          gracePeriod: 300_000,
        },
        requires: ['chown', 'postgres', 'valkey'],
      })
      .addDaemon('cron', {
        subcontainer: sdk.SubContainer.of(
          effects,
          { imageId: 'nextcloud' },
          mounts,
          'nextcloud-cron',
        ),
        exec: {
          command: ['/cron.sh'],
          env: getNextcloudEnv(postgresEnv),
        },
        ready: {
          display: null,
          fn: async () => ({ result: 'success', message: null }),
        },
        requires: ['nextcloud'],
      })
      .addOneshot('finish-upgrade', {
        subcontainer: nextcloudSub,
        exec: {
          fn: async (subc, abort) => {
            // Fallback safety net: auto-complete an upgrade the stock image's
            // entrypoint left unfinished. Version upgrades now run during init
            // (bootstrapNextcloud), snapshot-protected — but restoring an older
            // backup can still trigger an at-start upgrade, and this catches one
            // that gets interrupted.
            //
            // That entrypoint runs `occ upgrade` only when the deployed code is
            // behind the image — it never re-checks the version the DB has
            // acknowledged. So an upgrade interrupted after the file sync but
            // before the migration completed (e.g. the service was restarted
            // mid-upgrade) strands the instance permanently: the code is new, the
            // DB still records the old version, every later start skips the
            // upgrade, and the UI serves "Update needed — use the command line
            // updater".
            //
            // Running here, AFTER the web daemon is ready (requires:
            // ['nextcloud']), is what makes this safe:
            //   - in the normal case the entrypoint has already upgraded by the
            //     time the daemon is ready, so `needsDbUpgrade` is false and this
            //     is a no-op — the two upgrades can never overlap; and
            //   - `occ upgrade` then runs exactly as the manual recovery does,
            //     with apache up serving the maintenance page while it works.
            // `occ upgrade` is idempotent, so a redundant run is harmless.
            //
            // We fail OPEN: the whole body is wrapped so nothing thrown here can
            // reject the oneshot. A rejected oneshot fn never reaches
            // EXIT_SUCCESS, which would (a) block the `long-running-tasks`
            // oneshot gated on us from ever starting and (b) make the SDK
            // re-invoke this fn on a backoff — re-running `occ upgrade` in a
            // loop. The web daemon is independent and stays up regardless, so on
            // any error we just log/notify and leave the UI reachable (fixable
            // by hand).
            const notifyFailed = (data: string | null) =>
              sdk.notification
                .create(effects, {
                  level: 'error',
                  title: i18n('Update Could Not Be Completed'),
                  message: i18n(
                    'Nextcloud found an unfinished update but could not finish it automatically. The web interface is still reachable — check the service logs, or run the command-line updater ("occ upgrade").',
                  ),
                  data,
                })
                .catch(() => null)

            try {
              if (abort.aborted) return null

              const status = await subc
                .exec(['php', 'occ', 'status', '--output=json'], {
                  user: 'www-data',
                })
                .catch(() => null)
              const out = `${status?.stdout?.toString() ?? ''}\n${status?.stderr?.toString() ?? ''}`
              // Match both the JSON ("needsDbUpgrade":true) and human
              // (needsDbUpgrade: true) shapes, plus occ's "… require upgrade"
              // banner — so detection doesn't hinge on --output=json taking effect.
              if (
                !/needsDbUpgrade["']?\s*:\s*true/i.test(out) &&
                !/requires? upgrade/i.test(out)
              ) {
                return null
              }

              console.info(
                i18n('Completing an interrupted Nextcloud upgrade...'),
              )
              const result = await spawnOcc(subc, abort, [
                'upgrade',
                '--no-interaction',
              ])
              if (result == null) return null // aborted mid-upgrade; resumes next start

              if (result.code === 0) {
                // The upgrade toggles maintenance mode while it runs and normally
                // clears it; ensure it's off in case this run resumed one that was
                // interrupted with the flag already set.
                await subc
                  .exec(['php', 'occ', 'maintenance:mode', '--off'], {
                    user: 'www-data',
                  })
                  .catch(() => null)
                await sdk.notification
                  .create(effects, {
                    level: 'success',
                    title: i18n('Update Completed'),
                    message: i18n(
                      'An interrupted Nextcloud update was detected and finished automatically. The web interface is available again.',
                    ),
                    data: null,
                  })
                  .catch(() => null)
              } else {
                await notifyFailed(
                  logDetails(
                    i18n('Update Could Not Be Completed'),
                    result,
                    result.tail,
                  ),
                )
              }
              return null
            } catch (e) {
              // Only reached by a genuinely unexpected throw (the detection exec,
              // both notifications, and maintenance:mode are individually
              // guarded), e.g. spawnOcc failing to launch the child.
              console.error(
                'finish-upgrade: unexpected error; leaving the UI reachable',
                e,
              )
              await notifyFailed(null)
              return null
            }
          },
        },
        requires: ['nextcloud'],
      })
      .addOneshot('long-running-tasks', {
        subcontainer: nextcloudSub,
        exec: {
          fn: async (subc, abort) => {
            // Walk pending in declared order. Each successful runOcc writes a
            // `completed[id]` timestamp into store.json. Chain rebuild on
            // completion is suppressed by the mapped subscription — it's the
            // pending bag, not completed, that's watched.
            const localCompleted = { ...completed }
            for (const id of ACTION_IDS) {
              if (abort.aborted) break
              if (!isPending(pending, localCompleted, id)) continue
              const ts = await runOcc(subc, abort, effects, id)
              if (ts != null) localCompleted[id] = ts
            }
            return null
          },
        },
        // Behind finish-upgrade so a recovery migration never runs occ commands
        // concurrently with a task (which would hit maintenance mode).
        requires: ['nextcloud', 'finish-upgrade'],
      })
      // The three reconciles below run after finish-upgrade and the queued
      // tasks, either of which can hold maintenance mode, where occ refuses
      // their commands and a half-applied change waits for the next start.
      //
      // Reconcile Nextcloud's files_external entries to match the selected
      // sources: create/enable for newly selected sources, delete for cleared
      // ones, then record the actual state. Always present; a no-op when
      // desired == configured.
      .addOneshot('external-storage', {
        subcontainer: nextcloudSub,
        exec: {
          fn: async (subc, _abort) => {
            await reconcileExternalStorage(
              subc,
              _abort,
              effects,
              sources,
              users,
              volumes,
              configured,
            )
            return null
          },
        },
        requires: ['nextcloud', 'finish-upgrade', 'long-running-tasks'],
      })
      // Point Talk's STUN, TURN and signaling settings at Coturn or the HPB, or
      // clear what we previously set. Always present; a no-op when desired ==
      // configured.
      .addOneshot('talk', {
        subcontainer: nextcloudSub,
        exec: {
          fn: async (subc, abort) => {
            talkOutcome = await reconcileTalk(subc, abort, effects, talk)
            return null
          },
        },
        requires: ['nextcloud', 'finish-upgrade', 'long-running-tasks'],
      })
      // Point the office connector at the document server, or clear what we
      // previously set. Always present; a no-op when desired == configured.
      .addOneshot('office-suite', {
        subcontainer: nextcloudSub,
        exec: {
          fn: async (subc, abort) => {
            await reconcileOffice(subc, abort, effects, {
              suite: officeSuite,
              backend: officeBackend,
              ownBridge,
              configured: officeConfigured,
            })
            return null
          },
        },
        requires: ['nextcloud', 'finish-upgrade', 'long-running-tasks'],
      })
      .addHealthCheck('shared-volumes', () =>
        mountedVolumes.length
          ? {
              ready: {
                display: i18n('Shared Volumes'),
                // Decided when the volumes were mounted, so checked once.
                gracePeriod: 0,
                trigger: async function* () {
                  yield
                },
                fn: () => {
                  const offline = volumeNames(false)
                  const online = volumeNames(true)
                  const message = [
                    offline &&
                      i18n('Not available: ${names}', { names: offline }),
                    online && i18n('Available: ${names}', { names: online }),
                  ]
                    .filter(Boolean)
                    .join(' · ')
                  return {
                    result: offline
                      ? ('failure' as const)
                      : ('success' as const),
                    message,
                  }
                },
              },
              requires: [],
            }
          : null,
      )
      .addHealthCheck('talk-calls', () =>
        talkCalls === 'direct'
          ? null
          : {
              ready: {
                display: i18n('Talk Calls'),
                trigger: sdk.trigger.statusTrigger(60_000, {
                  starting: 2_000,
                  loading: 5_000,
                  failure: 15_000,
                }),
                fn: () => {
                  if (typeof talkResolved === 'string')
                    return { result: 'failure' as const, message: talkResolved }
                  switch (talkOutcome) {
                    case 'applied':
                      return {
                        result: 'success' as const,
                        message:
                          talkCalls === 'hpb'
                            ? i18n('Talk calls run through Nextcloud Talk HPB')
                            : i18n('Talk calls relay through Coturn'),
                      }
                    case 'talk-disabled':
                      return {
                        result: 'failure' as const,
                        message: i18n(
                          'Install and enable the Talk app in Nextcloud, then restart Nextcloud.',
                        ),
                      }
                    case 'blocked':
                      return {
                        result: 'failure' as const,
                        message: i18n(
                          'A signaling server added in Talk’s admin settings is in the way. Remove it there and restart Nextcloud, or choose Direct only.',
                        ),
                      }
                    case 'failed':
                      return {
                        result: 'failure' as const,
                        message: i18n(
                          'Talk’s settings could not be applied. Restart Nextcloud to retry; the service logs have details.',
                        ),
                      }
                    default:
                      return {
                        result: 'loading' as const,
                        message: ACTION_IDS.some((id) =>
                          isPending(pending, completed, id),
                        )
                          ? i18n('Waiting for maintenance to finish')
                          : i18n('Applying Talk settings...'),
                      }
                  }
                },
              },
              requires: ['nextcloud'] as const,
            },
      )
      // A second office connector left enabled silently breaks Word, Excel and
      // PowerPoint editing, and nothing in Nextcloud says so — hence a health
      // check rather than a task, which can be dismissed while still broken.
      .addHealthCheck('office-connectors', () =>
        officeSuite
          ? {
              ready: {
                display: i18n('Office Connector'),
                // Reading the app list boots PHP.
                trigger: sdk.trigger.statusTrigger(120_000, {
                  starting: 1_000,
                  loading: 5_000,
                  failure: 15_000,
                }),
                fn: async () => {
                  const {
                    connectorApp: keep,
                    title,
                    packageId,
                    healthCheckId,
                  } = officeSuiteMeta[officeSuite]
                  const app = CONNECTOR_APP_TITLES[keep]
                  const applied = appliedOfficeSuite(
                    (await storeJson.read().once())?.officeConfigured ?? '',
                  )
                  if (applied !== officeSuite) {
                    // A document server that is missing, stopped or unhealthy
                    // is the dependency's own report.
                    const ready =
                      (await sdk.getStatus(effects, { packageId }).once())
                        ?.health[healthCheckId]?.result === 'success'
                    return {
                      result: 'loading' as const,
                      message: ready
                        ? i18n('Setting up ${app}...', { app })
                        : i18n('Waiting for ${suite} to be ready', {
                            suite: title,
                          }),
                    }
                  }
                  const enabled = await readEnabledApps(nextcloudSub).catch(
                    () => null,
                  )
                  if (!enabled)
                    return {
                      result: 'starting' as const,
                      message: null,
                    }
                  // Applied, so the connector was removed or switched off
                  // since; the reconcile leaves that alone.
                  if (!(keep in enabled))
                    return {
                      result: 'failure' as const,
                      message: (await hasNextcloudApp(keep))
                        ? i18n(
                            'Enable ${app} in Nextcloud, or select “None” using the “Office Suite” action.',
                            { app },
                          )
                        : i18n(
                            'Install ${app} in Nextcloud, or select “None” using the “Office Suite” action.',
                            { app },
                          ),
                    }
                  const rivals = OFFICE_CONNECTOR_APPS.filter(
                    (a) => a !== keep && a in enabled,
                  )
                  if (rivals.length === 0)
                    return {
                      result: 'success' as const,
                      message: i18n('${app} is enabled', { app }),
                    }
                  return {
                    result: 'failure' as const,
                    message: i18n(
                      'Disable ${app} on Nextcloud’s Apps page. With two office apps enabled, Word, Excel and PowerPoint files open in neither.',
                      {
                        app: rivals
                          .map((a) => CONNECTOR_APP_TITLES[a])
                          .join(', '),
                      },
                    ),
                  }
                },
              },
              requires: ['nextcloud'] as const,
            }
          : null,
      )
      .addHealthCheck('post-update', () =>
        isPending(pending, completed, 'postUpdate')
          ? {
              ready: {
                display: i18n('Post-Update Maintenance'),
                fn: taskHealth(
                  'postUpdate',
                  i18n(
                    'Adding missing database indices and migrating file types...',
                  ),
                ),
              },
              requires: ['nextcloud'] as const,
            }
          : null,
      )
      .addHealthCheck('recognize-models', () =>
        isPending(pending, completed, 'downloadModels')
          ? {
              ready: {
                display: i18n('Recognize Model Download'),
                fn: taskHealth(
                  'downloadModels',
                  i18n('Downloading machine learning models...'),
                ),
              },
              requires: ['nextcloud'] as const,
            }
          : null,
      )
      .addHealthCheck('memories-indexing', () =>
        isPending(pending, completed, 'indexMemories')
          ? {
              ready: {
                display: i18n('Memories Indexing'),
                fn: taskHealth(
                  'indexMemories',
                  i18n('Indexing photos for the Memories app...'),
                ),
              },
              requires: ['nextcloud'] as const,
            }
          : null,
      )
      .addHealthCheck('memories-map-setup', () =>
        isPending(pending, completed, 'indexPlaces')
          ? {
              ready: {
                display: i18n('Memories Map Setup'),
                fn: taskHealth(
                  'indexPlaces',
                  i18n('Setting up map data for the Memories app...'),
                ),
              },
              requires: ['nextcloud'] as const,
            }
          : null,
      )
      .addHealthCheck('scan-files', () =>
        isPending(pending, completed, 'scanFiles')
          ? {
              ready: {
                display: i18n('File Scan'),
                fn: taskHealth('scanFiles', i18n('Scanning files...')),
              },
              requires: ['nextcloud'] as const,
            }
          : null,
      )
      .addHealthCheck('repair', () =>
        isPending(pending, completed, 'repair')
          ? {
              ready: {
                display: i18n('Repair'),
                fn: taskHealth('repair', i18n('Repairing Nextcloud...')),
              },
              requires: ['nextcloud'] as const,
            }
          : null,
      )
  )
})

/**
 * Spawn `php occ <args>` as www-data, mirror its combined stdout/stderr to the
 * StartOS service logs in real time, and resolve with the exit code, the
 * terminating signal, and the last LOG_TAIL_LINES lines of output (for a
 * failure notification's details body). Resolves null on abort (service stop
 * or chain rebuild): the child is SIGKILLed and the caller writes no
 * completion marker, so the work resumes on next start (occ commands are
 * idempotent on resume).
 *
 * Shared by runOcc (long-running tasks) and the finish-upgrade oneshot.
 */
async function spawnOcc(
  subc: Awaited<ReturnType<typeof getNextcloudSub>>,
  abort: AbortSignal,
  args: string[],
  progress?: TaskProgress,
): Promise<{
  code: number | null
  signal: NodeJS.Signals | null
  tail: string
} | null> {
  const child = await subc.spawn(['php', 'occ', ...args], {
    user: 'www-data',
    stdio: 'pipe',
  })
  if (abort.aborted) {
    child.kill('SIGKILL')
    return null
  }
  abort.addEventListener('abort', () => child.kill('SIGKILL'), { once: true })

  // Mirror output to the service logs, and retain just the tail — the last
  // LOG_TAIL_LINES lines plus the in-progress trailing line — for a failed
  // run's notification details. Both streams feed one buffer; if a stderr
  // write splits a stdout line the snippet is slightly garbled, which is
  // harmless for triage and rare (occ writes whole lines).
  let tail = ''
  const capture = (
    stream: NodeJS.ReadableStream | null,
    mirror: NodeJS.WritableStream,
  ) => {
    if (progress && stream) {
      createInterface({ input: stream, crlfDelay: Infinity }).on(
        'line',
        (line) => {
          // `maintenance:repair` announces each step as " - <name>".
          const step = /^ - (.+)$/.exec(line)?.[1]
          if (step) progress.step = step.trim()
        },
      )
    }
    stream?.on('data', (chunk: Buffer) => {
      mirror.write(chunk)
      if (progress) progress.lastOutput = Date.now()
      tail = (tail + chunk.toString())
        .split('\n')
        .slice(-(LOG_TAIL_LINES + 1))
        .join('\n')
    })
  }
  capture(child.stdout, process.stdout)
  capture(child.stderr, process.stderr)

  const exit = await new Promise<{
    code: number | null
    signal: NodeJS.Signals | null
  }>((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
  if (abort.aborted) return null
  return { ...exit, tail }
}

/**
 * Run the long-running `php occ` commands for action `id` as www-data, streaming
 * output to StartOS service logs. On exit — success or failure — posts a
 * completion notification to the StartOS notifications panel (see TASK_NOTICE):
 * the task's health check vanishes on the next chain rebuild, so this is the
 * user's only durable signal that the work finished. Returns Date.now() and
 * the caller writes it to `actions.completed[id]` in store.json so the next
 * chain build sees the task as done. On abort (service stop or chain rebuild),
 * spawnOcc SIGKILLs the child and returns null; we then return null too — no
 * completed timestamp is written and no notification is posted, so the work
 * resumes on next start. The Recognize/Memories commands are idempotent on
 * resume.
 *
 * On non-zero exit we still record a completed timestamp so the chain doesn't
 * loop indefinitely; the error-level notification carries the tail of the
 * task's output in its details body and prompts the user to re-invoke the
 * action (which writes a newer pending timestamp) to retry.
 */
async function runOcc(
  subc: Awaited<ReturnType<typeof getNextcloudSub>>,
  abort: AbortSignal,
  effects: T.Effects,
  id: ActionId,
): Promise<number | null> {
  let result: Awaited<ReturnType<typeof spawnOcc>> = null
  for (const args of OCC_ARGS[id]) {
    const progress: TaskProgress = {
      command: args[0],
      step: null,
      lastOutput: Date.now(),
    }
    taskProgress.set(id, progress)
    result = await spawnOcc(subc, abort, args, progress)
    // `maintenance:repair` restores the flag it found, which a killed earlier run left on.
    if (result && args[0] === 'maintenance:repair')
      await subc
        .exec(['php', 'occ', 'maintenance:mode', '--off'], { user: 'www-data' })
        .catch(() => null)
    if (result?.code !== 0) break
  }
  taskProgress.delete(id)
  if (result == null) return null

  const failed = result.code !== 0
  const notice = failed ? TASK_NOTICE[id].failed : TASK_NOTICE[id].ok
  if (notice)
    await sdk.notification.create(effects, {
      level: failed ? 'error' : 'success',
      title: notice.title,
      message: notice.message,
      data: failed ? logDetails(notice.title, result, result.tail) : null,
    })

  const ts = Date.now()
  await storeJson.merge(effects, {
    actions: { completed: { [id]: ts } },
  })
  return ts
}

/**
 * Markdown `data` body for a failed-task notification: a heading, the exit code
 * (or terminating signal — a SIGKILL we see here, having already returned on
 * abort, is almost always the kernel OOM killer), and the last LOG_TAIL_LINES
 * lines of the task's combined stdout/stderr in a code fence (or a short "no
 * output" line). The full output stays in the service logs — this is just
 * enough to triage from the notifications panel.
 */
function logDetails(
  title: string,
  exit: { code: number | null; signal: NodeJS.Signals | null },
  logBuf: string,
): string {
  const tail = logBuf
    .split('\n')
    .filter((l) => l.trim() !== '')
    .slice(-LOG_TAIL_LINES)
    .join('\n')
  const cause =
    exit.code != null
      ? [`${i18n('Exit code:')} ${exit.code}`]
      : exit.signal === 'SIGKILL'
        ? [
            `${i18n('Terminated by signal:')} SIGKILL`,
            '',
            i18n('SIGKILL usually means the task ran out of memory.'),
          ]
        : [`${i18n('Terminated by signal:')} ${exit.signal}`]
  return [
    `## ${title}`,
    '',
    ...cause,
    '',
    tail
      ? i18n('Last lines from the service log:')
      : i18n('The command produced no output before exiting.'),
    ...(tail ? ['', '```', tail, '```'] : []),
  ].join('\n')
}

type TalkTurnEntry = { schemes: string; server: string; protocols: string }
type TalkOutcome = 'applied' | 'talk-disabled' | 'blocked' | 'failed'
type TalkSignaling = { server: string; secret: string }
type Talk = {
  secret: string
  turn: TalkTurnEntry[]
  stun: string[]
  signaling: (TalkSignaling & { host: string; ip: boolean }) | null
}
// `signaling` is absent rather than null without one, so a relay-only
// signature matches what a release before the HPB recorded.
type TalkApplied = {
  v: number
  turn: TalkTurnEntry[]
  stun: string[]
  secret: string
  signaling?: TalkSignaling
  // Retains ownership across an interrupted reconcile.
  pendingSignaling?: string[]
}

const EMPTY_TALK: TalkApplied = {
  v: 1,
  turn: [],
  stun: [],
  secret: '',
}

const secretHash = (secret: string) =>
  createHash('sha256').update(secret).digest('hex').slice(0, 16)

/**
 * Point Nextcloud Talk's STUN, TURN and signaling settings at the Coturn or
 * High-Performance Backend package, or remove what we previously pointed them
 * at.
 *
 * Only entries this package added are ever touched. The last-applied set is
 * kept in `store.json.talkConfigured`, including pending signaling URLs, and
 * deleted before the new set is added. Talk's default `stun.nextcloud.com:443`
 * and anything the admin added by hand survive untouched. The signature carries
 * hashes of the shared secrets rather than the secrets themselves.
 *
 * Unowned signaling entries block HPB setup; Talk shares one signaling secret.
 * An applied relay requires Talk to be enabled on this start.
 *
 * Talk is installed by the user from the Nextcloud app store, and `occ` exposes
 * its `talk:*` namespace only while the app is enabled — which a major
 * Nextcloud upgrade revokes from any app without a compatible release. Either
 * way that is left as a retry rather than an error: the signature is not
 * written, so the next chain build applies the config once Talk is back.
 */
async function reconcileTalk(
  subc: Awaited<ReturnType<typeof getNextcloudSub>>,
  abort: AbortSignal,
  effects: T.Effects,
  desired: Talk | null,
): Promise<TalkOutcome | null> {
  const configured = (await storeJson.read().once())?.talkConfigured ?? ''
  const applied: TalkApplied = {
    v: 1,
    turn: desired?.turn ?? [],
    stun: desired?.stun ?? [],
    secret: desired ? secretHash(desired.secret) : '',
    ...(desired?.signaling && {
      signaling: {
        server: desired.signaling.server,
        secret: secretHash(desired.signaling.secret),
      },
    }),
  }
  const desiredSig = JSON.stringify(applied)
  const unchanged = desiredSig === (configured || JSON.stringify(EMPTY_TALK))
  // A never-written signature means nothing was ever applied, so a fresh
  // install with Talk calls left direct short-circuits with zero occ calls.
  if (!desired && unchanged) return 'applied'

  const previous = parseTalkApplied(configured)
  if (
    previous.turn.length === 0 &&
    previous.stun.length === 0 &&
    !previous.signaling &&
    !previous.pendingSignaling?.length &&
    !desired
  ) {
    // Nothing applied and nothing wanted — record it and skip the app check, so
    // choosing a relay and straight back to direct doesn't sit retrying forever
    // on a Nextcloud that never had Talk.
    await storeJson.merge(effects, { talkConfigured: desiredSig })
    return 'applied'
  }

  const enabled = await readEnabledApps(subc).catch((e) => {
    console.warn(`talk: ${e}`)
    return null
  })
  if (!enabled) return 'failed'
  if (!(TALK_APP in enabled)) {
    console.warn(
      'talk: the Talk (spreed) app is not enabled in Nextcloud; leaving its STUN, TURN and signaling settings alone until it is',
    )
    return 'talk-disabled'
  }
  if (unchanged) return 'applied'

  const occ = (args: string[]) =>
    subc.exec(['php', 'occ', ...args], { user: 'www-data' })

  const ownedSignaling = new Set(
    [previous.signaling?.server, ...(previous.pendingSignaling ?? [])].filter(
      (s): s is string => !!s,
    ),
  )
  if (desired?.signaling) {
    try {
      const current = await occ([
        'config:app:get',
        TALK_APP,
        'signaling_servers',
        '--default-value',
        '{}',
      ])
      if (current.exitCode !== 0) {
        throw new Error(`config:app:get exited ${current.exitCode}`)
      }
      const raw = current.stdout.toString().trim()
      const signaling = (
        raw ? JSON.parse(raw.slice(raw.indexOf('{'))) : {}
      ) as {
        servers?: { server: string }[]
      }
      if (signaling.servers?.some((s) => !ownedSignaling.has(s.server))) {
        console.error(
          'talk: an admin-configured signaling server prevents HPB setup. Remove it in Nextcloud’s Talk administration settings and restart Nextcloud, or select Direct only to manage signaling manually. Leaving Talk unchanged.',
        )
        return 'blocked'
      }
    } catch (e) {
      console.error(
        'talk: could not inspect signaling settings; leaving Talk unchanged',
        e,
      )
      return 'failed'
    }
    ownedSignaling.add(desired.signaling.server)
    await storeJson.merge(effects, {
      talkConfigured: JSON.stringify({
        ...previous,
        pendingSignaling: [...ownedSignaling],
      }),
    })
  }

  // Delete what we last applied AND what we are about to add. The first clears
  // a stale endpoint; the second is what makes a retry after a partial failure
  // idempotent instead of leaving a duplicate entry behind. TURN/STUN deletions
  // are best effort — an entry the admin already removed is already absent.
  // Signaling deletion must succeed before a replacement is added.
  for (const e of [...previous.turn, ...(desired?.turn ?? [])]) {
    if (abort.aborted) return null
    await occ(['talk:turn:delete', e.schemes, e.server, e.protocols])
  }
  for (const s of [...previous.stun, ...(desired?.stun ?? [])]) {
    if (abort.aborted) return null
    await occ(['talk:stun:delete', s])
  }
  for (const server of ownedSignaling) {
    if (abort.aborted) return null
    const removed = await occ(['talk:signaling:delete', server])
    if (removed.exitCode !== 0) {
      console.error(`talk: could not remove signaling server ${server}`)
      return 'failed'
    }
  }

  let allOk = true
  const add = async (args: string[], what: string) => {
    const r = await occ(args)
    if (r.exitCode !== 0) {
      allOk = false
      console.error(
        `talk: could not add ${what}: ${r.stdout.toString()} ${r.stderr.toString()}`,
      )
    }
  }

  if (desired) {
    for (const e of desired.turn) {
      if (abort.aborted) return null
      await add(
        [
          'talk:turn:add',
          e.schemes,
          e.server,
          e.protocols,
          '--secret',
          desired.secret,
        ],
        `TURN server ${e.schemes}:${e.server}`,
      )
    }
    for (const s of desired.stun) {
      if (abort.aborted) return null
      await add(['talk:stun:add', s], `STUN server ${s}`)
    }
    // Without --verify: Nextcloud reaches its own address over the bridge,
    // where the certificate may chain to this server's root CA.
    if (desired.signaling) {
      if (abort.aborted) return null
      await add(
        [
          'talk:signaling:add',
          desired.signaling.server,
          desired.signaling.secret,
        ],
        `signaling server ${desired.signaling.server}`,
      )
    }
  }

  if (abort.aborted) return null
  // Record only on full success, so a failure retries on the next chain build.
  if (allOk) {
    console.info(
      desired
        ? `talk: Talk is relaying calls through ${desired.turn.map((e) => `${e.schemes}:${e.server}`).join(', ') || 'no TURN server yet'}${desired.signaling ? `, signaling through ${desired.signaling.server}` : ''}`
        : "talk: removed this package's Talk STUN, TURN and signaling entries",
    )
    await storeJson.merge(effects, { talkConfigured: desiredSig })
    return 'applied'
  }
  return 'failed'
}

/** Completed settings and signaling URLs reserved by an unfinished reconcile. */
function parseTalkApplied(configured: string): TalkApplied {
  try {
    const { turn, stun, secret, signaling, pendingSignaling } = JSON.parse(
      configured,
    ) as TalkApplied
    return {
      v: 1,
      turn: turn ?? [],
      stun: stun ?? [],
      secret: secret ?? '',
      ...(signaling && { signaling }),
      ...(pendingSignaling?.length && { pendingSignaling }),
    }
  } catch {
    return EMPTY_TALK
  }
}

type OccMount = ExternalMountRow & {
  mount_id: number | string
  mount_point: string
  applicable_users?: string[]
  applicable_groups?: string[]
  options?: Record<string, unknown>
}

const normMountPoint = (s: string) => s.replace(/^\/+/, '')

/**
 * Bring Nextcloud's `files_external` entries in line with the selected sources
 * and each source's chosen applicable users. For each selected source it
 * ensures a `files_external` mount exists and that its applicable-users set
 * matches that source's selection (empty = all users); for each KNOWN-but-
 * unselected source it deletes any matching mount. A source whose volume is a
 * list of drives gets one mount per drive found there instead, under the same
 * users, and loses the mount of a drive that has gone. Every granted shared
 * volume gets a mount too, through reconcileSharedVolumes. State is
 * tracked by an opaque signature of (sources + per-source users + drives found
 * + shared volumes): if it already
 * matches, nothing runs; otherwise the full reconcile runs and — only if every
 * step succeeded — the new signature is recorded, so a failure retries on the
 * next chain build. Failures are logged rather than thrown, so one bad source
 * never takes down the whole service.
 */
async function reconcileExternalStorage(
  subc: Awaited<ReturnType<typeof getNextcloudSub>>,
  abort: AbortSignal,
  effects: T.Effects,
  desired: ExternalStorageSource[],
  usersBySource: Record<string, string[]>,
  volumes: SharedVolumeEntry[],
  configured: string,
): Promise<void> {
  const enabled = [...desired].sort()
  // The applicable-user signature for a source (sorted, de-duped; [] = all).
  const usersFor = (id: ExternalStorageSource): string[] =>
    [...new Set(usersBySource[id] ?? [])].sort()
  // The drives at the top of each selected multi-drive source's volume. Read
  // on every build, ahead of the signature check, because a drive appears and
  // disappears with no change to the selection: one `find`, no PHP. Null when
  // the volume could not be read, which must never be taken for "no drives" —
  // that would delete every drive's mount, and with it the folder name and the
  // sharing option an admin may have set on it.
  const drives: Partial<Record<ExternalStorageSource, string[] | null>> = {}
  for (const id of enabled) {
    const meta = externalStorageMeta[id]
    if (!meta.drives) continue
    const res = await subc.exec(
      // Only what www-data can open: a drive another service has just made
      // under its own uid would otherwise surface as a broken folder.
      // prettier-ignore
      [
        'find', meta.mountpoint,
        '-mindepth', '1', '-maxdepth', '1',
        '-type', 'd', '-readable', '-executable',
        '-printf', '%f\\0',
      ],
      { user: 'www-data' },
    )
    if (res.exitCode === 0) {
      drives[id] = drivesOf(meta, res.stdout.toString().split('\0'))
    } else {
      drives[id] = null
      console.error(
        `external-storage: could not read the drives of ${id}: ${res.stderr.toString()}`,
      )
    }
  }
  const foundDrives = Object.fromEntries(
    enabled.flatMap((id) => (drives[id] ? [[id, drives[id]]] : [])),
  )
  // `v` bumps whenever the applied semantics change, so an existing install
  // re-reconciles once on upgrade even if the selection itself is unchanged
  // (v2: fixed applicable-users handling — see applyApplicable).
  const desiredSig = JSON.stringify({
    v: 2,
    sources: enabled,
    users: Object.fromEntries(enabled.map((id) => [id, usersFor(id)])),
    // Present only with a multi-drive source selected, so every other install
    // keeps the signature it already recorded.
    ...(Object.keys(foundDrives).length ? { drives: foundDrives } : {}),
    ...(volumes.length ? { volumes } : {}),
  })
  // Treat a never-written signature ('') as "nothing selected" so a fresh
  // install with no selection short-circuits with zero occ calls (and never
  // touches a /FileBrowser mount a user may have created by hand).
  const emptySig = JSON.stringify({ v: 2, sources: [], users: {} })
  if (desiredSig === (configured || emptySig)) return

  const occ = (args: string[]) =>
    subc.exec(['php', 'occ', ...args], { user: 'www-data' })

  // Null when the listing failed. Never an empty list: "no mounts" would make
  // the caller create a twin of every entry and skip every removal.
  const listMounts = async (): Promise<OccMount[] | null> => {
    const res = await occ(['files_external:list', '--output=json'])
    try {
      if (res.exitCode === 0) {
        return JSON.parse(res.stdout.toString()) as OccMount[]
      }
    } catch {}
    console.error(
      `external-storage: could not list mounts: ${res.stderr.toString()}`,
    )
    return null
  }
  // A shared volume named like a source's folder is never taken for it.
  const matchingMounts = (mounts: OccMount[], ncMountPoint: string) =>
    mounts.filter(
      (x) =>
        !isSharedVolumeMount(x) &&
        normMountPoint(String(x.mount_point ?? '')) ===
          normMountPoint(ncMountPoint),
    )

  // A system mount with no applicable users or groups is available to all.
  // Add wanted users before removing stale entries, so a failed grant never
  // clears the restrictions that were already in place.
  const applyApplicable = async (
    mountId: string,
    currentUsers: string[],
    currentGroups: string[],
    desiredUsers: string[],
  ): Promise<boolean> => {
    const applicable = (...args: string[]) =>
      occ(['files_external:applicable', mountId, ...args])
    const update = async (args: string[], description: string) => {
      const result = await applicable(...args)
      if (result.exitCode !== 0) {
        console.error(
          `external-storage: could not ${description} on mount ${mountId}: ${result.stderr.toString()}`,
        )
        return false
      }
      return true
    }

    const missing = desiredUsers.filter((user) => !currentUsers.includes(user))
    for (const user of missing) {
      if (!(await update(['--add-user', user], `grant user "${user}"`))) {
        return false
      }
    }

    let ok = true
    for (const user of currentUsers.filter(
      (current) => !desiredUsers.includes(current),
    )) {
      if (!(await update(['--remove-user', user], `remove user "${user}"`))) {
        ok = false
      }
    }
    for (const group of currentGroups) {
      if (
        !(await update(['--remove-group', group], `remove group "${group}"`))
      ) {
        ok = false
      }
    }
    return ok
  }

  let allOk = true

  if (desired.length > 0 || volumes.length > 0) {
    // files_external ships disabled on a fresh install; enabling an
    // already-enabled app is a no-op.
    const en = await occ(['app:enable', 'files_external'])
    if (en.exitCode !== 0) {
      allOk = false
      console.error(
        `external-storage: could not enable files_external app: ${en.stderr.toString()}`,
      )
    }
  }

  // Make sure a mount exists — `find` picks it out of the current list — with
  // the wanted applicable users, the rescan option and any `options` given.
  // False when a step failed.
  const ensureMount = async (
    find: (mounts: OccMount[]) => OccMount | undefined,
    ncMountPoint: string,
    dataDir: string,
    wanted: string[],
    options: Record<string, number | boolean> = {},
  ): Promise<boolean> => {
    const listed = await listMounts()
    if (!listed) return false
    const mount = find(listed)
    const to = wanted.length ? wanted.join(', ') : 'all users'
    // Rescan on access so out-of-band writes by the source service appear in
    // Nextcloud without a manual file scan.
    const mountOptions = { filesystem_check_changes: 1, ...options }
    if (!mount) {
      // Imported rather than created, so the mount is born with its users and
      // its options: `files_external:create` makes it available to everyone
      // until a second command narrows it.
      const create = await subc.exec(
        ['php', 'occ', 'files_external:import', '-'],
        {
          user: 'www-data',
          input: JSON.stringify([
            {
              mount_point: ncMountPoint,
              storage: LOCAL_STORAGE,
              authentication_type: 'null::null',
              configuration: { datadir: dataDir },
              options: mountOptions,
              applicable_users: wanted,
              applicable_groups: [],
            },
          ]),
        },
      )
      if (create.exitCode !== 0) {
        console.error(
          `external-storage: failed to create ${ncMountPoint}: ${create.stdout.toString()} ${create.stderr.toString()}`,
        )
        return false
      }
      console.info(`external-storage: ${ncMountPoint} available to ${to}`)
      return true
    }
    const mountId = String(mount.mount_id)
    const currentUsers = [...(mount.applicable_users ?? [])].sort()
    const currentGroups = [...(mount.applicable_groups ?? [])].sort()
    let ok = true
    if (
      JSON.stringify(currentUsers) !== JSON.stringify(wanted) ||
      currentGroups.length > 0
    ) {
      if (
        !(await applyApplicable(mountId, currentUsers, currentGroups, wanted))
      ) {
        ok = false
      } else {
        console.info(
          `external-storage: ${ncMountPoint} (mount ${mountId}) available to ${to}`,
        )
      }
    }
    for (const [key, value] of Object.entries(mountOptions)) {
      if (String(mount.options?.[key] ?? '') === String(value)) continue
      const option = await occ([
        'files_external:option',
        mountId,
        key,
        String(value),
      ])
      if (option.exitCode !== 0) {
        ok = false
        console.error(
          `external-storage: could not set ${key} on mount ${mountId}: ${option.stderr.toString()}`,
        )
      }
    }
    return ok
  }

  // Removes the mount only; the files it pointed at are never touched.
  const deleteMount = async (m: OccMount): Promise<boolean> => {
    const del = await occ([
      'files_external:delete',
      String(m.mount_id),
      '--yes',
    ])
    if (del.exitCode !== 0) {
      console.error(
        `external-storage: failed to delete ${m.mount_point} (id ${m.mount_id}): ${del.stderr.toString()}`,
      )
    }
    return del.exitCode === 0
  }

  // Walk every KNOWN source so removals are handled without remembering the
  // previous selection: selected → ensure + set applicable; unselected → delete.
  for (const id of EXTERNAL_STORAGE_SOURCES) {
    if (abort.aborted) return
    const meta = externalStorageMeta[id]
    const { ncMountPoint, dataDir } = meta
    const selected = desired.includes(id)
    try {
      if (!meta.drives) {
        // One tree, one mount, known by its folder name.
        if (selected) {
          const ok = await ensureMount(
            (mounts) => matchingMounts(mounts, ncMountPoint)[0],
            ncMountPoint,
            dataDir,
            usersFor(id),
          )
          if (!ok) allOk = false
        } else {
          const listed = await listMounts()
          if (!listed) allOk = false
          for (const m of matchingMounts(listed ?? [], ncMountPoint)) {
            if (!(await deleteMount(m))) allOk = false
          }
        }
        continue
      }

      // One mount per drive found, under the source's own users; none once the
      // source is cleared. Only a drive that exists gets one — `dataDir` too,
      // or a source that has never started would surface as a broken folder.
      // An unreadable volume leaves every mount as it is and the signature
      // unrecorded, so the next build tries again.
      const found = selected ? drives[id] : []
      if (found == null) {
        allOk = false
        continue
      }
      for (const drive of found) {
        if (abort.aborted) return
        const dir = driveDataDir(meta, drive)
        const ok = await ensureMount(
          (mounts) => mounts.find((m) => driveOf(meta, m) === drive),
          driveMountPoint(meta, drive),
          dir,
          usersFor(id),
        )
        if (!ok) allOk = false
      }
      const listed = await listMounts()
      if (!listed) allOk = false
      for (const m of listed ?? []) {
        const drive = driveOf(meta, m)
        if (drive === null || found.includes(drive)) continue
        if (!(await deleteMount(m))) allOk = false
      }
    } catch (e) {
      allOk = false
      console.error(`external-storage: error reconciling ${id}: ${String(e)}`)
    }
  }

  if (abort.aborted) return
  if (
    !(await reconcileSharedVolumes(
      subc,
      abort,
      effects,
      volumes,
      listMounts,
      ensureMount,
      deleteMount,
    ))
  )
    allOk = false

  if (abort.aborted) return
  // Record the new signature only if every step succeeded, so a failure retries
  // next build. Written non-reactively (setupMain reads
  // externalStorages / externalStorageUsers, not this field, reactively) so the
  // write never rebuilds the chain. Plain string → merge replaces it wholesale.
  if (allOk) {
    await storeJson.merge(effects, { externalStoragesConfigured: desiredSig })
  }
}

/**
 * Renames local storages in Nextcloud's `storages` table, given `[from, to]`
 * data directories on stdin as JSON. Nextcloud keys a local storage's file
 * index, and with it every share, tag and comment on its files, by
 * `local::<datadir>/`, so moving an entry's datadir without this starts an
 * empty index. A pair whose `from` storage does not exist is skipped; a
 * stale storage already at `to` is dropped. All or nothing.
 */
const MOVE_STORAGES_PHP = `
require_once '/var/www/html/lib/base.php';
$moves = json_decode(stream_get_contents(STDIN), true, 512, JSON_THROW_ON_ERROR);
$db = \\OCP\\Server::get(\\OCP\\IDBConnection::class);
$storageId = fn (string $dir): string =>
  \\OC\\Files\\Cache\\Storage::adjustStorageId('local::' . rtrim($dir, '/') . '/');
$numericId = function (string $id) use ($db) {
  $q = $db->getQueryBuilder();
  $q->select('numeric_id')->from('storages')
    ->where($q->expr()->eq('id', $q->createNamedParameter($id)));
  return $q->executeQuery()->fetchOne();
};
$rename = function (string $from, string $to) use ($db): void {
  $q = $db->getQueryBuilder();
  $q->update('storages')->set('id', $q->createNamedParameter($to))
    ->where($q->expr()->eq('id', $q->createNamedParameter($from)))
    ->executeStatement();
};
$db->beginTransaction();
try {
  $parked = [];
  foreach ($moves as $i => [$from, $to]) {
    if ($numericId($storageId($from)) === false) continue;
    $rename($storageId($from), "startos-move::$i");
    $parked["startos-move::$i"] = $storageId($to);
  }
  foreach ($parked as $tmp => $to) {
    $stale = $numericId($to);
    if ($stale !== false) {
      \\OC\\Files\\Cache\\Storage::removeFileCacheEntries((int)$stale);
      foreach (['mounts' => 'storage_id', 'storages' => 'numeric_id'] as $table => $column) {
        $q = $db->getQueryBuilder();
        $q->delete($table)
          ->where($q->expr()->eq($column, $q->createNamedParameter((int)$stale, \\OCP\\DB\\QueryBuilder\\IQueryBuilder::PARAM_INT)))
          ->executeStatement();
      }
    }
    $rename($tmp, $to);
  }
  $db->commit();
} catch (\\Throwable $e) {
  $db->rollBack();
  fwrite(STDERR, $e->getMessage() . PHP_EOL);
  exit(1);
}
`

/**
 * Bring the `files_external` entries of shared volumes in line with the
 * grants: one entry per granted volume at `/mnt/volumes/<name>`, read-only as
 * granted, available to the volume's chosen users. A revoked volume's entry is
 * deleted; an offline volume keeps its entry. A renamed volume's entry is
 * moved, with its file index, rather than replaced. `sharedVolumeEntries`
 * records which name each volume's entry points at, and is written after every
 * step so an interrupted run resumes. False when a step failed.
 */
async function reconcileSharedVolumes(
  subc: Awaited<ReturnType<typeof getNextcloudSub>>,
  abort: AbortSignal,
  effects: T.Effects,
  volumes: SharedVolumeEntry[],
  listMounts: () => Promise<OccMount[] | null>,
  ensureMount: (
    find: (mounts: OccMount[]) => OccMount | undefined,
    ncMountPoint: string,
    dataDir: string,
    wanted: string[],
    options: Record<string, number | boolean>,
  ) => Promise<boolean>,
  deleteMount: (m: OccMount) => Promise<boolean>,
): Promise<boolean> {
  const occ = (args: string[]) =>
    subc.exec(['php', 'occ', ...args], { user: 'www-data' })
  const entries: Record<string, string> = {
    ...((await storeJson.read((s) => s.sharedVolumeEntries).once()) ?? {}),
  }
  const record = () =>
    storeJson.update(effects, (s) =>
      s ? { ...s, sharedVolumeEntries: { ...entries } } : null,
    )
  const atPath = (mounts: OccMount[], name: string) =>
    mounts.filter(
      (m) =>
        m.storage === LOCAL_STORAGE &&
        mountDataDir(m) === sharedVolumePath(name),
    )
  let ok = true

  // Names still held by the entry of a volume that could not be released. A
  // volume taking one of these names waits for the next run.
  const held = new Set<string>()
  const granted = new Set(volumes.map((v) => v.id))
  for (const [id, name] of Object.entries(entries)) {
    if (granted.has(id)) continue
    if (abort.aborted) return false
    const listed = await listMounts()
    let removed = listed !== null
    for (const m of atPath(listed ?? [], name)) {
      if (!(await deleteMount(m))) removed = false
    }
    if (removed) {
      delete entries[id]
      await record()
      console.info(`external-storage: removed revoked shared volume ${name}`)
    } else {
      ok = false
      held.add(name)
    }
  }

  const ready = volumes.filter((v) => {
    if (!held.has(v.name)) return true
    ok = false
    return false
  })
  const moves = ready.filter((v) => entries[v.id] && entries[v.id] !== v.name)
  if (moves.length) {
    // Entries are picked out before any datadir changes, so two volumes that
    // swapped names are never mistaken for each other.
    const listed = await listMounts()
    if (!listed) return false
    const moving = moves.map((v) => ({
      volume: v,
      from: entries[v.id],
      mounts: atPath(listed, entries[v.id]),
    }))
    const res = await subc.exec(['php', '-r', MOVE_STORAGES_PHP], {
      user: 'www-data',
      input: JSON.stringify(
        moving.map(({ volume, from }) => [
          sharedVolumePath(from),
          sharedVolumePath(volume.name),
        ]),
      ),
    })
    if (res.exitCode !== 0) {
      console.error(
        `external-storage: could not move the file index of renamed shared volumes: ${res.stderr.toString()}`,
      )
      return false
    }
    for (const { volume, from, mounts } of moving) {
      if (abort.aborted) return false
      let moved = true
      for (const m of mounts) {
        const id = String(m.mount_id)
        const steps = [
          ['datadir', sharedVolumePath(volume.name)],
          // A folder an admin renamed in Nextcloud keeps its name.
          ...(normMountPoint(String(m.mount_point ?? '')) === from
            ? [['mount_point', `/${volume.name}`]]
            : []),
        ]
        for (const [key, value] of steps) {
          const r = await occ(['files_external:config', id, key, value])
          if (r.exitCode !== 0) {
            moved = false
            console.error(
              `external-storage: could not set ${key} of mount ${id} for renamed shared volume ${volume.name}: ${r.stderr.toString()}`,
            )
          }
        }
      }
      if (moved) {
        entries[volume.id] = volume.name
        await record()
        console.info(
          `external-storage: shared volume ${from} renamed to ${volume.name}`,
        )
      } else {
        ok = false
      }
    }
  }

  for (const v of ready) {
    if (abort.aborted) return false
    if (entries[v.id] && entries[v.id] !== v.name) continue
    const ensured = await ensureMount(
      (mounts) => atPath(mounts, v.name)[0],
      `/${v.name}`,
      sharedVolumePath(v.name),
      v.users,
      { readonly: v.readonly },
    )
    if (!ensured) {
      ok = false
      continue
    }
    if (entries[v.id] !== v.name) {
      entries[v.id] = v.name
      await record()
    }
  }
  return ok
}

/**
 * Point the chosen office connector at its document server, or clear what we
 * previously pointed it at.
 *
 * Both connectors take three addresses: one the browser uses, one Nextcloud
 * uses, and one the document server uses to reach back. Only the first is a
 * real address — the other two are bridge addresses, which is what keeps
 * certificates out of the path entirely. The browser-facing one is relative, so
 * the editor follows whichever address the user already reached Nextcloud on.
 *
 * Runs only once the chosen document server reports healthy, and acts only on
 * a change of selection. Past that gate a failing step throws, so the SDK
 * re-invokes it — through the gate again first — until it succeeds.
 */
async function reconcileOffice(
  subc: Awaited<ReturnType<typeof getNextcloudSub>>,
  abort: AbortSignal,
  effects: T.Effects,
  desired: {
    suite: OfficeSuite | null
    backend: string | null
    ownBridge: string | null
    configured: string
  },
): Promise<void> {
  const { suite, backend, ownBridge, configured } = desired

  // The port is bound well before the server answers, so wait on its health
  // check rather than its address.
  if (suite) {
    const { packageId, healthCheckId } = officeSuiteMeta[suite]
    try {
      await sdk
        .getStatus(effects, { packageId })
        .waitFor((s) => s?.health[healthCheckId]?.result === 'success', abort)
    } catch {
      return
    }
    if (abort.aborted) return
  }

  // Read after the gate: ONLYOFFICE writes this during its init, so a
  // snapshot taken at chain build can predate it.
  const secret =
    suite === 'onlyoffice'
      ? await readDependencySecret(effects, {
          dependencyId: officeSuiteMeta.onlyoffice.packageId,
          volumeId: 'public',
          subpath: null,
          mountpoint: officeMountpoint,
          path: officeSecretPath,
        })
      : null

  const desiredSig = JSON.stringify({
    v: 1,
    suite,
    backend,
    ownBridge,
    // A hash, so a rotated secret re-applies without a second copy of it
    // landing on this volume.
    secret: secret
      ? createHash('sha256').update(secret).digest('hex').slice(0, 16)
      : '',
  })
  if (desiredSig === configured) return

  const previous = appliedOfficeSuite(configured)

  const occ = (args: string[]) =>
    subc.exec(['php', 'occ', ...args], { user: 'www-data' })
  const occError = (what: string, res: Awaited<ReturnType<typeof occ>>) =>
    new Error(
      `office-suite: ${what} (exit ${res.exitCode ?? res.exitSignal}): ${res.stdout.toString()} ${res.stderr.toString()}`,
    )

  // Left enabled, the old connector demotes the Microsoft formats out of the
  // new one.
  if (previous && previous !== suite) {
    const { connectorApp, settingKeys } = officeSuiteMeta[previous]
    for (const key of settingKeys) {
      if (abort.aborted) return
      await occ(['config:app:delete', connectorApp, key])
    }
    if (abort.aborted) return
    await occ(['app:disable', connectorApp])
  }

  if (!suite) {
    await storeJson.merge(effects, { officeConfigured: desiredSig })
    return
  }

  const { title, connectorApp: app, packageId } = officeSuiteMeta[suite]
  console.info(`office-suite: ${title} is ready`)

  if (!backend) {
    console.warn(
      `office-suite: ${packageId} is not reachable yet; leaving the connector alone until it is`,
    )
    return
  }

  const enabled = await readEnabledApps(subc).catch((e) => {
    console.warn(`office-suite: ${e}`)
    return {}
  })
  if (!(app in enabled)) {
    // Neither command overrides Nextcloud's compatibility check, so an app a
    // major upgrade disabled stays disabled.
    const res = (await hasNextcloudApp(app))
      ? await occ(['app:enable', app])
      : await occ(['app:install', app])
    if (res.exitCode !== 0) throw occError(`could not enable ${app}`, res)
    console.info(`office-suite: enabled the ${app} app`)
  }

  // Collabora's two URLs are set through `activate-config` rather than
  // `config:app:set`, because that command clears `wopi_callback_url` whenever
  // it is run without `--callback-url` — and it has to be run, since it is what
  // refreshes the cached discovery document.
  if (suite === 'collabora') {
    const res = await occ([
      'richdocuments:activate-config',
      // Our own Apache, in-container: the discovery fetch has to pass through
      // the filter that strips Collabora's absolute host out of it.
      '--wopi-url=http://127.0.0.1',
      ...(ownBridge ? [`--callback-url=http://${ownBridge}`] : []),
    ])
    if (abort.aborted) return
    if (res.exitCode !== 0)
      throw occError('richdocuments:activate-config failed', res)
    await storeJson.merge(effects, { officeConfigured: desiredSig })
    return
  }

  // An empty secret authenticates nothing, so record nothing.
  if (!secret)
    throw new Error(
      `office-suite: ${packageId} is ready but has published no JWT secret`,
    )

  const settings: Record<OnlyofficeSettingKey, string> = {
    // Relative, so the browser resolves it against the address it is on.
    DocumentServerUrl: `${DS_VPATH}/`,
    DocumentServerInternalUrl: `http://${backend}/`,
    StorageUrl: ownBridge ? `http://${ownBridge}/` : '',
    jwt_secret: secret,
    jwt_header: OO_JWT_HEADER,
  }

  for (const [key, value] of Object.entries(settings)) {
    if (abort.aborted) return
    const res = await occ(['config:app:set', app, key, `--value=${value}`])
    if (res.exitCode !== 0) throw occError(`could not set ${key}`, res)
  }

  await storeJson.merge(effects, { officeConfigured: desiredSig })
}
