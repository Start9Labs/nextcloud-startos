import { sdk } from './sdk'
import { SubContainer, T, utils } from '@start9labs/start-sdk'
import { manifest } from './manifest'
import { i18n } from './i18n'
import {
  OccMount,
  SHARED_VOLUME_DATA_DIR,
  sharedVolumeDataDir,
  sharedVolumePath,
} from './externalStorage'
import { execFile } from 'node:child_process'
import { mkdir, rm, symlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

export const uiPort = 80 as const
export const NEXTCLOUD_PATH = '/var/www/html' as const
export const POSTGRES_PATH = '/var/lib/postgresql' as const

export const NEXTCLOUD_VOLUME_HOST = '/media/startos/volumes/nextcloud' as const

/**
 * True if a Nextcloud app's files are present on the volume. Checks both
 * `custom_apps/` (user-installed) and `apps/` (built-in).
 *
 * Presence only, and it needs no database, so it works with the service
 * stopped. An app that is present but disabled passes; where the app's `occ`
 * namespace itself has to exist, use `readEnabledApps`.
 */
export async function hasNextcloudApp(name: string): Promise<boolean> {
  const { stat } = await import('node:fs/promises')
  for (const dir of ['custom_apps', 'apps']) {
    const ok = await stat(`${NEXTCLOUD_VOLUME_HOST}/${dir}/${name}`).then(
      () => true,
      () => false,
    )
    if (ok) return true
  }
  return false
}

/**
 * Throws `errorMessage` if a Nextcloud app's files are not present on the
 * volume. Used by actions that require a prerequisite Nextcloud app — calling
 * this at the top of the action's `run` produces a coherent error in the UI
 * when the app is missing.
 */
export async function requireNextcloudApp(
  name: string,
  errorMessage: string,
): Promise<void> {
  if (!(await hasNextcloudApp(name))) throw new Error(errorMessage)
}

/**
 * The apps Nextcloud currently has enabled, keyed by app id. `occ` registers an
 * app's command namespace only while that app is enabled, and a major upgrade
 * disables any app without a compatible release while leaving its files in
 * place — so a directory on disk says nothing about whether `occ <app>:*` will
 * resolve.
 *
 * Reads the database, so only call this where Postgres is up.
 */
export async function readEnabledApps(
  sub: SubContainer<typeof manifest>,
): Promise<Record<string, string>> {
  const res = await sub.exec(
    ['php', 'occ', 'app:list', '--enabled', '--output=json'],
    { user: 'www-data' },
  )
  const stdout = res.stdout.toString()
  const fail = () =>
    new Error(
      `could not read Nextcloud's enabled app list; occ exited ${res.exitCode}: ${stdout} ${res.stderr.toString()}`,
    )
  if (res.exitCode !== 0) throw fail()
  try {
    // A PHP startup or deprecation notice lands on stdout ahead of occ's JSON.
    const { enabled } = JSON.parse(stdout.slice(stdout.indexOf('{'))) as {
      enabled?: Record<string, string>
    }
    return enabled ?? {}
  } catch {
    throw fail()
  }
}

// StartOS resolves selections by label.
export const userIdOptions = (ids: readonly string[]) =>
  Object.fromEntries(ids.map((id) => [id, id]))

// Nextcloud Talk's app id, which is also its directory name. Talk is installed
// by the user from the Nextcloud app store.
export const TALK_APP = 'spreed'

// The external Coturn package Talk relays calls through.
export const coturnId = 'coturn'
export const coturnVersionRange = '>=4.18.0:6'
export const coturnHostId = 'turn'
export const coturnInterfaceId = 'turn'
// Coturn publishes its shared secret at `turn-secret` on its `public` volume.
export const coturnMountpoint = '/mnt/coturn'
export const coturnSecretPath = `${coturnMountpoint}/turn-secret`

// The High-Performance Backend package: signaling server, Janus and its own
// TURN relay, which is the only way into Janus.
export const hpbId = 'nextcloud-talk-hpb'
export const hpbVersionRange = '>=2.2.0:0'
export const hpbTurnHostId = 'turn'
export const hpbTurnInterfaceId = 'turn'
export const hpbSignalingHostId = 'signaling'
export const hpbSignalingPort = 8081
// The HPB publishes both secrets on its `public` volume.
export const hpbMountpoint = '/mnt/talk-hpb'
export const hpbTurnSecretPath = `${hpbMountpoint}/turn-secret`
export const hpbSignalingSecretPath = `${hpbMountpoint}/signaling-secret`
// Where Apache proxies browsers and Talk itself to the signaling server.
export const TALK_SIGNALING_PATH = '/standalone-signaling/'

export type TalkCalls = 'direct' | 'coturn' | 'hpb'

/**
 * Read a secret another package publishes on one of its volumes, through a
 * throwaway container that mounts it read-only, so a missing dependency can
 * never take Nextcloud's own daemons down. Null if unreadable.
 */
export async function readDependencySecret(
  effects: T.Effects,
  opts: {
    dependencyId: string
    volumeId: string
    subpath: string | null
    mountpoint: string
    path: string
  },
): Promise<string | null> {
  const reader = sdk.SubContainer.of(
    effects,
    { imageId: 'valkey' },
    sdk.Mounts.of().mountDependency({
      dependencyId: opts.dependencyId,
      volumeId: opts.volumeId,
      subpath: opts.subpath,
      mountpoint: opts.mountpoint,
      readonly: true,
    }),
    `${opts.dependencyId}-secret-read`,
  )
  try {
    const { stdout } = await reader.execFail(['cat', opts.path])
    return stdout.toString().trim() || null
  } catch {
    return null
  } finally {
    await reader.destroy().catch(() => {})
  }
}

export const nextcloudMount = sdk.Mounts.of().mountVolume({
  volume: sdk.volumes.nextcloud,
  mountpoint: NEXTCLOUD_PATH,
  readonly: false,
  subpath: null,
})

export const POSTGRES_DB = 'nextcloud'
export const POSTGRES_USER = 'nextcloud'
export const PGDATA = `${POSTGRES_PATH}/data`

export function getPostgresEnv() {
  return {
    POSTGRES_DB,
    POSTGRES_USER,
    PGDATA,
  }
}

export function getNextcloudEnv(postgresEnv: Record<string, string>) {
  return {
    ...postgresEnv,
    PHP_MEMORY_LIMIT: '1024M',
    PHP_UPLOAD_LIMIT: '20480M',
    POSTGRES_HOST: 'localhost',
    // keeps mod_remoteip off: REMOTE_ADDR must stay the proxy's bridge IP,
    // which is what config.php's trusted_proxies matches
    APACHE_DISABLE_REWRITE_IP: '1',
  }
}

export const locales = {
  en_US: 'English (US)',
  en_GB: 'English (GB)',
  zh: 'Chinese',
  es: 'Spanish',
  es_419: 'Spanish (LA)',
  hi: 'Hindi',
  pt: 'Portuguese',
  ru: 'Russian',
  ja: 'Japanese',
  de: 'German',
  fr: 'French',
  pl: 'Polish',
} as const

// `trashbin_retention_obligation` values. The first component is the minimum
// retention and the second the maximum; `auto` in either position means "as
// space is needed". Nextcloud's grammar also allows `D1, D2`, which guarantees
// a floor — not offered here, since a floor can hold files past the maximum a
// user picked to reclaim space.
export const trashRetention = {
  auto: i18n('Default (at least 30 days, then as space is needed)'),
  'auto, 7': i18n('Delete after 7 days'),
  'auto, 30': i18n('Delete after 30 days'),
  'auto, 90': i18n('Delete after 90 days'),
  'auto, 180': i18n('Delete after 180 days'),
  'auto, 365': i18n('Delete after 365 days'),
  disabled: i18n('Never delete automatically'),
} as const

export const phoneRegions = {
  US: 'United States',
  GB: 'United Kingdom',
  CN: 'China',
  ES: 'Spain',
  MX: 'Mexico',
  IN: 'India',
  BR: 'Brazil',
  RU: 'Russia',
  JP: 'Japan',
  DE: 'Germany',
  FR: 'France',
  PL: 'Poland',
} as const

export function getValkeySub(effects: T.Effects) {
  return sdk.SubContainer.of(
    effects,
    { imageId: 'valkey' },
    sdk.Mounts.of(),
    'valkey',
  )
}

export async function listExternalMounts(
  sub: SubContainer<typeof manifest>,
  abort: AbortSignal,
): Promise<OccMount[]> {
  const { stdout } = await sub.execFail(
    ['php', 'occ', 'files_external:list', '--output=json'],
    { user: 'www-data', abort },
  )
  return JSON.parse(stdout.toString()) as OccMount[]
}

export function getNextcloudSub(effects: T.Effects) {
  return sdk.SubContainer.of(
    effects,
    { imageId: 'nextcloud' },
    nextcloudMount,
    'nextcloud-sub',
  )
}

export function getPostgresSub(effects: T.Effects) {
  return sdk.SubContainer.of(
    effects,
    { imageId: 'postgres' },
    sdk.Mounts.of().mountVolume({
      volume: sdk.volumes.db,
      mountpoint: POSTGRES_PATH,
      readonly: false,
      subpath: null,
    }),
    'postgres-sub',
  )
}

export function getPostgresDaemons(
  effects: T.Effects,
  postgresSub: Awaited<ReturnType<typeof getPostgresSub>>,
  postgresEnv: Record<string, string>,
) {
  return sdk.Daemons.of(effects)
    .addOneshot('pg-recover', {
      subcontainer: postgresSub,
      exec: {
        // An unclean stop strands postmaster.pid, and Postgres aborts if the
        // PID it names is alive — which, in a fresh PID namespace, is usually
        // an unrelated process. As root, so ownership can never block the
        // removal and wedge the chain on this oneshot.
        command: ['rm', '-f', `${PGDATA}/postmaster.pid`],
        user: 'root',
      },
      requires: [],
    })
    .addDaemon('postgres', {
      subcontainer: postgresSub,
      exec: {
        command: sdk.useEntrypoint(['-c', 'listen_addresses=127.0.0.1']),
        env: postgresEnv,
      },
      ready: {
        display: null,
        fn: async () => {
          const { exitCode } = await postgresSub.exec([
            `pg_isready`,
            '-U',
            POSTGRES_USER,
            '-h',
            'localhost',
          ])

          if (exitCode !== 0) {
            return {
              result: 'starting',
              message: null,
            }
          }
          return {
            result: 'success',
            message: null,
          }
        },
      },
      requires: ['pg-recover'],
    })
}

export function getBaseDaemons(
  effects: T.Effects,
  postgresSub: Awaited<ReturnType<typeof getPostgresSub>>,
  nextcloudSub: Awaited<ReturnType<typeof getNextcloudSub>>,
  valkeySub: Awaited<ReturnType<typeof getValkeySub>>,
  postgresEnv: Record<string, string>,
) {
  return getPostgresDaemons(effects, postgresSub, postgresEnv)
    .addOneshot('chown', {
      subcontainer: nextcloudSub,
      exec: {
        command: [
          'find',
          NEXTCLOUD_PATH,
          '(',
          '!',
          '-user',
          'www-data',
          '-o',
          '!',
          '-group',
          'www-data',
          ')',
          '-exec',
          'chown',
          '-h',
          'www-data:www-data',
          '{}',
          '+',
        ],
      },
      requires: [],
    })
    .addDaemon('valkey', {
      subcontainer: valkeySub,
      exec: {
        command: [
          'valkey-server',
          '--bind',
          '127.0.0.1',
          '-::1',
          '--protected-mode',
          'yes',
        ],
      },
      ready: {
        display: null,
        fn: async () => {
          const res = await valkeySub.exec(['valkey-cli', 'ping'])
          return res.stdout.toString().trim() === 'PONG'
            ? { message: '', result: 'success' }
            : { message: res.stdout.toString().trim(), result: 'failure' }
        },
      },
      requires: [],
    })
}

export function getRandomPassword() {
  return utils.getDefaultString({
    charset: 'a-z,A-Z,0-9',
    len: 24,
  })
}

/** Binds a directory without canonicalizing its source in userspace. */
export async function pinSubfolderMount(source: string, target: string) {
  await mkdir(dirname(target), { recursive: true })
  // The unmounted target must be inaccessible to www-data.
  await mkdir(target, { mode: 0o000, recursive: true })
  await exec('start-container', [
    'bind-mount',
    '--source',
    source,
    '--target',
    target,
  ])
}

/** Requires kernel path lookups beneath the writable mount to reject symlinks. */
export async function protectSubfolderView(mountpoint: string) {
  await exec('mount', [
    '--internal-only',
    '-o',
    'remount,bind,rw,nodev,nosuid,noexec,nosymfollow=recursive',
    '--target',
    mountpoint,
  ])
  const { stdout } = await exec('findmnt', [
    '--uniq',
    '--submounts',
    '--noheadings',
    '--raw',
    '--output',
    'VFS-OPTIONS',
    '--mountpoint',
    mountpoint,
  ])
  const options = stdout
    .trim()
    .split('\n')
    .map((line) => line.split(','))
  if (
    !options[0]?.includes('rw') ||
    options.some((line) => !line.includes('nosymfollow'))
  ) {
    throw new Error(`Expected a writable nosymfollow mount at ${mountpoint}`)
  }
}

/**
 * Mounts a granted shared volume and links the id-based path its
 * `files_external` entry points at. False when the volume is offline.
 */
export async function mountSharedVolume(
  sub: SubContainer<typeof manifest>,
  { id, name, readonly }: T.GrantedSharedVolume,
): Promise<boolean> {
  const mountpoint = sharedVolumePath(name)
  const outcome = await sub.tryMountSharedVolume({ id, mountpoint, readonly })
  const mounted = outcome.kind === 'mounted'
  const rootfs = await sub.rootfs
  const link = `${rootfs}${sharedVolumeDataDir(id)}`
  await mkdir(`${rootfs}${SHARED_VOLUME_DATA_DIR}`, { recursive: true })
  await rm(link, { force: true })
  if (mounted) await symlink(mountpoint, link)
  return mounted
}
