import { manifest as filebrowserManifest } from 'filebrowser-quantum-startos/startos/manifest'
import { manifest as nextexplorerManifest } from 'nextexplorer-startos/startos/manifest'
import { T } from '@start9labs/start-sdk'
import { requireVolumeForPermissionRepair } from './actions/maintenance/sharedVolumePermissions'
import {
  EXTERNAL_STORAGE_SOURCES,
  ExternalStorageSource,
  LOCAL_STORAGE,
  OccMount,
  SharedVolumeEntry,
  SUBFOLDER_OWNER,
  SubfolderMount,
  driveDataDir,
  driveMountPoint,
  driveOf,
  drivesOf,
  externalStorageMeta,
  mountDataDir,
  normalizeStorageUsers,
  ownedSubfolderDir,
  sharedVolumeDataDir,
  sharedVolumeFolder,
  sharedVolumeId,
  sharedVolumePath,
  subfolderDataDir,
  subfolderDrive,
  subfolderMountRoot,
  subfolderSourceMount,
} from './externalStorage'
import { configPhp } from './fileModels/config.php'
import {
  ACTION_IDS,
  ActionId,
  OccTaskId,
  PendingActions,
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
  listExternalMounts,
  pinSubfolderMount,
  protectSubfolderView,
  TALK_SIGNALING_PATH,
  readDependencySecret,
  readEnabledApps,
  nextcloudMount,
  TALK_APP,
  uiPort,
  mountSharedVolume,
} from './utils'

// Nextcloud leaves both out of `occ upgrade` and nags in admin settings until they run.
const DEFERRED_UPGRADE_STEPS = [
  ['db:add-missing-indices', '--no-interaction'],
  ['maintenance:repair', '--include-expensive', '--no-interaction'],
]

// Run in order; the first failure ends the task.
const OCC_ARGS: Record<OccTaskId, string[][]> = {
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
type TaskExit = {
  code: number | null
  signal: NodeJS.Signals | null
  tail: string
}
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
  sharedVolumePermissions: {
    ok: {
      title: i18n('Fix Shared Volume Permissions'),
      message: i18n(
        'Shared volume permissions were updated and the volume was rescanned.',
      ),
    },
    failed: {
      title: i18n('Shared Volume Permission Repair Failed'),
      message: i18n(
        'The permissions change or rescan did not finish. Check the details before retrying; some file permissions may already have changed.',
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

  // Maps to plain strings: subscribing to whole hostname-info objects restarted
  // the service in a loop on unrelated address-metadata churn.
  const { trustedDomains, ownBridge } = await sdk.host
    .getOwn(effects, 'main', (host) => {
      const addresses = host?.bindings[uiPort]?.interfaces.ui?.addressInfo
      const trustedDomains = new Set(
        addresses
          ?.filter({ exclude: { kind: ['link-local', 'bridge'] } })
          .hostnames.map((h) =>
            h.metadata.kind === 'ipv6' ? `[${h.hostname}]` : h.hostname,
          ),
      )

      // Other services on this server send this name as the Host. Same filter as
      // `getBridgeAddress`, which the Show Internal Address action reads.
      addresses?.bridge
        .filter({ kind: 'domain' })
        .hostnames.forEach((h) => trustedDomains.add(h.hostname))

      // Legacy Collabora WOPI allowlists accept only the numeric bridge endpoint.
      const callback = officeSuite
        ? addresses?.bridge.filter({
            kind: 'ipv4',
            predicate: (h) => !h.ssl,
          }).hostnames[0]
        : undefined

      // Every advertised office callback host must be in trusted_domains.
      let ownBridge: string | null = null
      if (callback?.port != null) {
        trustedDomains.add(callback.hostname)
        ownBridge = `${callback.hostname}:${callback.port}`
      }
      return { trustedDomains: [...trustedDomains].sort(), ownBridge }
    })
    .const()
  await configPhp.merge(effects, { trusted_domains: trustedDomains })

  // Subscribe to `actions.pending` ONLY. The mapped value is the pending
  // timestamps object; runOcc's writes to `actions.completed` produce the same
  // mapped value, so the watcher's eq check dedups them and no chain rebuild
  // fires on task completion. Action invocations (which write `actions.pending`)
  // do change the mapped value and DO trigger a rebuild — that's how a newly
  // queued task gets picked up immediately.
  const pending =
    (await storeJson.read((s) => s.actions.pending).const(effects)) ?? {}
  // Completion does not rebuild the chain.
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
  const subfolders =
    (await storeJson.read((s) => s.externalStorageSubfolders).const(effects)) ??
    {}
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
      users: normalizeStorageUsers(volumeUsers[id]),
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

  const mounts = sources.reduce(
    (mounts, id) =>
      mountExternalSource(mounts, id, externalStorageMeta[id].mountpoint),
    nextcloudMount,
  )
  const nextcloudSub = sdk.SubContainer.of(
    effects,
    { imageId: 'nextcloud' },
    mounts,
    'nextcloud-sub',
  )
  const nextcloudRoot = await nextcloudSub.rootfs
  const externalStoragePlan = await prepareExternalStorage(
    nextcloudSub,
    sources,
    subfolders,
  )
  const mountedVolumes: { id: string; name: string; mounted: boolean }[] = []
  for (const grant of grants) {
    mountedVolumes.push({
      id: grant.id,
      name: grant.name,
      mounted: await mountSharedVolume(nextcloudSub, grant),
    })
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
    `${nextcloudRoot}/etc/apache2/conf-enabled/startos-office.conf`,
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
    `${nextcloudRoot}/etc/apache2/conf-enabled/startos-talk.conf`,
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
    const hostsPath = `${nextcloudRoot}/etc/hosts`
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
        subcontainer: nextcloudSub,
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
                  logDetails(i18n('Update Could Not Be Completed'), result),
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
            for (const id of ACTION_IDS) {
              if (abort.aborted) break
              if (id === 'sharedVolumePermissions' || pending[id] == null)
                continue
              await runQueuedTask(effects, abort, pending, id, (progress) =>
                runOcc(subc, abort, OCC_ARGS[id], progress),
              )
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
              externalStoragePlan,
              volumes,
              configured,
            )
            return null
          },
        },
        requires: ['nextcloud', 'finish-upgrade', 'long-running-tasks'],
      })
      .addOneshot('shared-volume-permission-repair', {
        subcontainer: nextcloudSub,
        exec: {
          fn: async (subc, abort) => {
            const request = pending.sharedVolumePermissions
            if (!request) return null
            const mounted = mountedVolumes.find(
              (v) => v.id === request.volumeId && v.mounted,
            )
            await runQueuedTask(
              effects,
              abort,
              pending,
              'sharedVolumePermissions',
              (progress) =>
                runSharedVolumePermissionRepair(
                  subc,
                  effects,
                  abort,
                  request.volumeId,
                  mounted?.name,
                  progress,
                ),
            )
            return null
          },
        },
        requires: ['external-storage'],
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
      .addHealthCheck('shared-volume-permissions', () =>
        isPending(pending, completed, 'sharedVolumePermissions')
          ? {
              ready: {
                display: i18n('Fix Shared Volume Permissions'),
                fn: taskHealth(
                  'sharedVolumePermissions',
                  i18n(
                    'Updating permissions and rescanning the shared volume...',
                  ),
                ),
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
 * Shared by long-running tasks and the finish-upgrade oneshot.
 */
async function spawnOcc(
  subc: Awaited<ReturnType<typeof getNextcloudSub>>,
  abort: AbortSignal,
  args: string[],
  progress?: TaskProgress,
): Promise<TaskExit | null> {
  if (abort.aborted) return null
  if (progress) {
    progress.command = args[0]
    progress.step = null
    progress.lastOutput = Date.now()
  }
  const child = await subc.spawn(['php', 'occ', ...args], {
    user: 'www-data',
    stdio: 'pipe',
  })
  const kill = () => {
    child.kill('SIGKILL')
    child.stdout?.destroy()
    child.stderr?.destroy()
  }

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

  const exit = await new Promise<Omit<TaskExit, 'tail'>>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
    abort.addEventListener('abort', kill, { once: true })
    if (abort.aborted) kill()
  }).finally(() => abort.removeEventListener('abort', kill))
  if (abort.aborted) return null
  return { ...exit, tail }
}

async function runOcc(
  subc: Awaited<ReturnType<typeof getNextcloudSub>>,
  abort: AbortSignal,
  commands: string[][],
  progress: TaskProgress,
): Promise<TaskExit | null> {
  let result: TaskExit | null = null
  for (const args of commands) {
    result = await spawnOcc(subc, abort, args, progress)
    // `maintenance:repair` restores the flag it found, which a killed earlier run left on.
    if (result && !abort.aborted && args[0] === 'maintenance:repair')
      await subc
        .exec(['php', 'occ', 'maintenance:mode', '--off'], {
          user: 'www-data',
          abort,
        })
        .catch(() => null)
    if (result?.code !== 0) break
  }
  return result
}

async function runSharedVolumePermissionRepair(
  subc: Awaited<ReturnType<typeof getNextcloudSub>>,
  effects: T.Effects,
  abort: AbortSignal,
  id: string,
  mountedName: string | undefined,
  progress: TaskProgress,
): Promise<TaskExit | null> {
  const mount =
    mountedName === undefined
      ? undefined
      : (await listExternalMounts(subc, abort)).find(
          (m) => sharedVolumeId(m) === id,
        )
  const volume = await requireVolumeForPermissionRepair(effects, id)
  if (mountedName === undefined) {
    throw new Error(i18n('${name} is not available', { name: volume.name }))
  }
  if (!mount) {
    throw new Error(
      i18n('Nextcloud has no External Storage entry for ${name}', {
        name: volume.name,
      }),
    )
  }
  if (abort.aborted) return null
  await subc.execFail(['chmod', '-R', 'a+rwX', sharedVolumePath(mountedName)], {
    user: 'root',
    timeout: null,
    abort,
  })
  // Permission changes leave folder mtimes unchanged.
  const result = await spawnOcc(
    subc,
    abort,
    ['files_external:scan', String(mount.mount_id)],
    progress,
  )
  // Nextcloud exits successfully when another scanner holds the lock.
  if (
    result?.code === 0 &&
    result.tail.includes('Another process is already scanning ')
  ) {
    throw new Error(
      i18n('Another process is already scanning the selected shared volume.'),
    )
  }
  return result
}

/** A cancelled task remains pending; a finished failure needs a new request. */
async function runQueuedTask(
  effects: T.Effects,
  abort: AbortSignal,
  pending: PendingActions,
  id: ActionId,
  run: (progress: TaskProgress) => Promise<TaskExit | null>,
): Promise<void> {
  const completed = (await storeJson.read().once())?.actions.completed ?? {}
  if (abort.aborted || !isPending(pending, completed, id)) return
  const progress: TaskProgress = {
    command: '',
    step: null,
    lastOutput: Date.now(),
  }
  taskProgress.set(id, progress)
  let result: TaskExit | null = null
  let error: string | null = null
  try {
    result = await run(progress)
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  } finally {
    taskProgress.delete(id)
  }
  if (abort.aborted || (!result && error === null)) return

  await storeJson.merge(effects, {
    actions: { completed: { [id]: Date.now() } },
  })
  const failed = !result || result.code !== 0
  const notice = failed ? TASK_NOTICE[id].failed : TASK_NOTICE[id].ok
  if (notice)
    await sdk.notification.create(effects, {
      level: failed ? 'error' : 'success',
      title: notice.title,
      message: notice.message,
      data:
        error ?? (failed && result ? logDetails(notice.title, result) : null),
    })
}

/**
 * Markdown `data` body for a failed-task notification: a heading, the exit code
 * (or terminating signal — a SIGKILL we see here, having already returned on
 * abort, is almost always the kernel OOM killer), and the last LOG_TAIL_LINES
 * lines of the task's combined stdout/stderr in a code fence (or a short "no
 * output" line). The full output stays in the service logs — this is just
 * enough to triage from the notifications panel.
 */
function logDetails(title: string, exit: TaskExit): string {
  const tail = exit.tail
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

// Only files owned by UID 1000 map to www-data across these mounts.
function mountExternalSource(
  mounts: typeof nextcloudMount,
  id: ExternalStorageSource,
  mountpoint: string,
) {
  return mounts.mountDependency<
    typeof nextexplorerManifest | typeof filebrowserManifest
  >({
    dependencyId: id,
    volumeId: 'data',
    subpath: null,
    mountpoint,
    readonly: false,
    idmap: [{ fromId: 1000, toId: 33 }],
  })
}

type PlannedSubfolder = SubfolderMount & { dataDir: string }

async function pinSubfolders(
  subc: Awaited<ReturnType<typeof getNextcloudSub>>,
  id: ExternalStorageSource,
  targets: PlannedSubfolder[],
): Promise<string[]> {
  const source = subfolderSourceMount(id)
  try {
    await subc.mount(mountExternalSource(sdk.Mounts.of(), id, source))
    await protectSubfolderView(await subc.subpath(source))
  } catch (e) {
    console.error(
      `external-storage: subfolder view for ${id} unavailable: ${String(e)}`,
    )
    return []
  }

  const pinned: string[] = []
  for (const { path, dataDir } of targets) {
    try {
      await subc.execFail(['mkdir', '-p', '--', path], {
        user: 'www-data',
        cwd: source,
      })
      await pinSubfolderMount(
        await subc.subpath(`${source}/${path}`),
        await subc.subpath(dataDir),
      )
      pinned.push(dataDir)
    } catch (e) {
      console.error(
        `external-storage: could not pin ${id}/${path}: ${String(e)}`,
      )
    }
  }
  return pinned
}

async function prepareExternalStorage(
  subc: Awaited<ReturnType<typeof getNextcloudSub>>,
  sources: ExternalStorageSource[],
  subfoldersBySource: Record<string, SubfolderMount[]>,
) {
  // Null means unreadable, not empty; reconciliation must retain those mounts.
  const drives: Partial<Record<ExternalStorageSource, string[] | null>> = {}
  const desiredSubfolders: Partial<
    Record<ExternalStorageSource, PlannedSubfolder[]>
  > = {}
  const pinnedSubfolders = new Set<string>()
  for (const id of [...sources].sort()) {
    const meta = externalStorageMeta[id]
    if (meta.drives) {
      try {
        const { stdout } = await subc.execFail(
          // prettier-ignore
          [
            'find', meta.mountpoint,
            '-mindepth', '1', '-maxdepth', '1',
            '-type', 'd', '-readable', '-executable',
            '-printf', '%f\\0',
          ],
          { user: 'www-data' },
        )
        drives[id] = drivesOf(meta, stdout.toString().split('\0'))
      } catch (e) {
        drives[id] = null
        console.error(
          `external-storage: could not read the drives of ${id}: ${String(e)}`,
        )
        continue
      }
    }
    const found = drives[id]
    const targets = (subfoldersBySource[id] ?? [])
      .filter(({ path }) => {
        const drive = subfolderDrive(meta, path)
        return drive === null || found?.includes(drive)
      })
      .map((sub) => ({
        ...sub,
        dataDir: subfolderDataDir(id, sub.path),
        users: normalizeStorageUsers(sub.users),
      }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    if (!targets.length) continue
    desiredSubfolders[id] = targets
    for (const dataDir of await pinSubfolders(subc, id, targets)) {
      pinnedSubfolders.add(dataDir)
    }
  }
  return { drives, desiredSubfolders, pinnedSubfolders }
}

/** A partial reconciliation must retry even if the desired configuration reverts. */
async function reconcileExternalStorage(
  subc: Awaited<ReturnType<typeof getNextcloudSub>>,
  abort: AbortSignal,
  effects: T.Effects,
  desired: ExternalStorageSource[],
  usersBySource: Record<string, string[]>,
  plan: Awaited<ReturnType<typeof prepareExternalStorage>>,
  volumes: SharedVolumeEntry[],
  configured: string,
): Promise<void> {
  const enabled = [...desired].sort()
  const usersFor = (id: ExternalStorageSource) =>
    normalizeStorageUsers(usersBySource[id])
  const { drives, desiredSubfolders, pinnedSubfolders } = plan
  const foundDrives = Object.fromEntries(
    enabled.flatMap((id) => (drives[id] ? [[id, drives[id]]] : [])),
  )
  const hasSubfolders = Object.keys(desiredSubfolders).length > 0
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
    ...(hasSubfolders ? { subfolders: desiredSubfolders } : {}),
    ...(volumes.length ? { volumes } : {}),
  })
  // Treat a never-written signature ('') as "nothing selected" so a fresh
  // install with no selection short-circuits with zero occ calls (and never
  // touches a /FileBrowser mount a user may have created by hand).
  const emptySig = JSON.stringify({ v: 2, sources: [], users: {} })
  const signatureChanged = desiredSig !== (configured || emptySig)
  if ((!signatureChanged && !hasSubfolders) || abort.aborted) return
  if (signatureChanged) {
    await storeJson.merge(effects, { externalStoragesConfigured: 'pending' })
  }

  const occ = (args: string[]) =>
    subc.exec(['php', 'occ', ...args], { user: 'www-data' })

  // Null when the listing failed. Never an empty list: "no mounts" would make
  // the caller create a twin of every entry and skip every removal.
  const listMounts = async (): Promise<OccMount[] | null> => {
    try {
      return await listExternalMounts(subc, abort)
    } catch (e) {
      console.error(`external-storage: could not list mounts: ${String(e)}`)
      return null
    }
  }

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

  const ensureMount = async (
    mount: OccMount | undefined,
    ncMountPoint: string,
    dataDir: string,
    wanted: string[],
    options: Record<string, string | number | boolean> = {},
  ): Promise<boolean> => {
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
              mount_id: null,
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

  const renameMount = async (mount: OccMount, folder: string) => {
    const res = await occ([
      'files_external:config',
      String(mount.mount_id),
      'mount_point',
      folder,
    ])
    if (res.exitCode !== 0) {
      console.error(
        `external-storage: could not rename ${mount.mount_point}: ${res.stderr.toString()}`,
      )
    }
    return res.exitCode === 0
  }

  const reconcileSubfolders = async (
    id: ExternalStorageSource,
    listed: OccMount[],
  ): Promise<boolean> => {
    const wanted = desiredSubfolders[id] ?? []
    const wantedDirs = new Set(wanted.map(({ dataDir }) => dataDir))
    const prefix = `${subfolderMountRoot(id)}/`
    const retained = new Map<string, OccMount>()
    const occupiedDirs = new Set<string>()
    const occupiedFolders = new Set<string>()
    let ok = true
    for (const mount of listed) {
      if (abort.aborted) return false
      const ownedDir = ownedSubfolderDir(mount)
      const actualDir = mountDataDir(mount)
      if (ownedDir === null) {
        occupiedFolders.add(mount.mount_point)
        if (actualDir !== null) occupiedDirs.add(actualDir)
        continue
      }
      if (!ownedDir.startsWith(prefix)) continue
      if (
        wantedDirs.has(ownedDir) &&
        actualDir === ownedDir &&
        !retained.has(ownedDir)
      ) {
        retained.set(ownedDir, mount)
      } else if (!(await deleteMount(mount))) {
        ok = false
      }
    }

    for (const { dataDir, mountPoint, users } of wanted) {
      if (abort.aborted) return false
      if (!pinnedSubfolders.has(dataDir)) {
        ok = false
        continue
      }
      const mount = retained.get(dataDir)
      if (
        !mount &&
        (occupiedDirs.has(dataDir) || occupiedFolders.has(mountPoint))
      ) {
        console.error(
          `external-storage: ${mountPoint} or ${dataDir} is already used by another mount`,
        )
        ok = false
        continue
      }
      if (
        !(await ensureMount(
          mount,
          mount?.mount_point ?? mountPoint,
          dataDir,
          users,
          mount ? {} : { [SUBFOLDER_OWNER]: dataDir },
        ))
      ) {
        ok = false
        continue
      }
      if (!mount || mount.mount_point === mountPoint) continue
      if (occupiedFolders.has(mountPoint)) {
        console.error(
          `external-storage: ${mountPoint} is already used by another mount`,
        )
        ok = false
      } else if (!(await renameMount(mount, mountPoint))) {
        ok = false
      }
    }
    return ok
  }

  // Walk every KNOWN source so removals are handled without remembering the
  // previous selection: selected → ensure + set applicable; unselected → delete.
  for (const id of EXTERNAL_STORAGE_SOURCES) {
    if (abort.aborted) return
    const meta = externalStorageMeta[id]
    const { ncMountPoint, dataDir } = meta
    const selected = desired.includes(id)
    if (!signatureChanged && !desiredSubfolders[id]) continue
    try {
      const found = selected && meta.drives ? drives[id] : []
      if (found == null) {
        allOk = false
        continue
      }
      const mounts = await listMounts()
      if (!mounts) {
        allOk = false
        continue
      }
      if (!(await reconcileSubfolders(id, mounts))) allOk = false
      if (!signatureChanged) continue
      const listed = mounts.filter((mount) => ownedSubfolderDir(mount) === null)
      if (!meta.drives) {
        const matched = listed.filter((m) => mountDataDir(m) === dataDir)
        if (selected) {
          const ok = await ensureMount(
            matched[0],
            ncMountPoint,
            dataDir,
            usersFor(id),
          )
          if (!ok) allOk = false
        } else {
          for (const m of matched) {
            if (!(await deleteMount(m))) allOk = false
          }
        }
        continue
      }

      for (const drive of found) {
        if (abort.aborted) return
        const ok = await ensureMount(
          listed.find((m) => driveOf(meta, m) === drive),
          driveMountPoint(meta, drive),
          driveDataDir(meta, drive),
          usersFor(id),
        )
        if (!ok) allOk = false
      }
      for (const m of listed) {
        const drive = driveOf(meta, m)
        if (drive === null || found.includes(drive)) continue
        if (!(await deleteMount(m))) allOk = false
      }
    } catch (e) {
      allOk = false
      console.error(`external-storage: error reconciling ${id}: ${String(e)}`)
    }
  }

  if (abort.aborted || !signatureChanged) return
  if (
    !(await reconcileSharedVolumes(
      abort,
      effects,
      volumes,
      listMounts,
      ensureMount,
      deleteMount,
      renameMount,
    ))
  )
    allOk = false

  if (abort.aborted) return
  // A failed reconcile leaves the signature pending.
  if (allOk) {
    await storeJson.merge(effects, { externalStoragesConfigured: desiredSig })
  }
}

async function reconcileSharedVolumes(
  abort: AbortSignal,
  effects: T.Effects,
  volumes: SharedVolumeEntry[],
  listMounts: () => Promise<OccMount[] | null>,
  ensureMount: (
    mount: OccMount | undefined,
    ncMountPoint: string,
    dataDir: string,
    wanted: string[],
    options: Record<string, number | boolean>,
  ) => Promise<boolean>,
  deleteMount: (mount: OccMount) => Promise<boolean>,
  renameMount: (mount: OccMount, folder: string) => Promise<boolean>,
): Promise<boolean> {
  const listed = await listMounts()
  if (!listed) return false
  const folders = {
    ...((await storeJson.read((s) => s.sharedVolumeFolders).once()) ?? {}),
  }
  const record = () =>
    storeJson.update(effects, (s) =>
      s ? { ...s, sharedVolumeFolders: { ...folders } } : null,
    )
  let ok = true
  const retained = new Set(volumes.map((v) => v.id))
  for (const mount of listed) {
    if (abort.aborted) return false
    const id = sharedVolumeId(mount)
    if (id === null || retained.has(id)) continue
    if (!(await deleteMount(mount))) {
      retained.add(id)
      ok = false
    }
  }
  const forgotten = Object.keys(folders).filter((id) => !retained.has(id))
  if (forgotten.length) {
    for (const id of forgotten) delete folders[id]
    await record()
  }

  for (const v of volumes) {
    if (abort.aborted) return false
    const mounts = await listMounts()
    if (!mounts) return false
    const mount = mounts.find((m) => sharedVolumeId(m) === v.id)
    const managed = !mount || folders[v.id]?.includes(mount.mount_point)
    const folder =
      mount && !managed
        ? mount.mount_point
        : sharedVolumeFolder(
            v.name,
            new Set(
              mounts.filter((m) => m !== mount).map((m) => m.mount_point),
            ),
          )
    if (mount?.mount_point !== folder) {
      folders[v.id] = mount ? [mount.mount_point, folder] : [folder]
      await record()
      if (abort.aborted) return false
      if (mount && !(await renameMount(mount, folder))) {
        ok = false
        continue
      }
    }
    const ensured = await ensureMount(
      mount,
      folder,
      sharedVolumeDataDir(v.id),
      v.users,
      { readonly: v.readonly },
    )
    if (!ensured) {
      ok = false
      continue
    }
    if (managed && (folders[v.id]?.length ?? 0) > 1) {
      folders[v.id] = [folder]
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
