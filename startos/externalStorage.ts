import { createHash } from 'node:crypto'
import { I18nKey } from './i18n/dictionaries/default'

/**
 * Registry of services whose storage can be surfaced inside Nextcloud's Files
 * app via Nextcloud's built-in External Storage app (`files_external`).
 *
 * The `external-storage` action lists only the sources whose backing service is
 * actually installed (via `effects.getInstalledPackages()`), so uninstalled
 * services never clutter the form. Each selected source's volume is mounted into
 * Nextcloud's container (see main.ts) and a `files_external` entry is created
 * for it.
 *
 * Adding a new source is a few mechanical edits, all keyed off this registry:
 *   1. add its id to EXTERNAL_STORAGE_SOURCES + an entry in externalStorageMeta
 *      (its `packageId`, display `label`, mountpoint, Files folder, version)
 *   2. add it to the `z.enum([...])` in fileModels/store.json.ts
 *   3. add a typed `mountDependency` block in main.ts (the one part that needs
 *      the source package's manifest type) + a dependency in dependencies.ts,
 *      and its `label` to the i18n dictionaries
 * The action then surfaces it automatically — but only when it's installed.
 *
 * Good candidates expose real, browsable files on their OWN volume (a
 * downloads/media/documents directory) — e.g. qBittorrent (`main`/`downloads`).
 * AVOID app-managed content-addressed stores that intermingle a database with
 * hash-named blobs (e.g. Docuseal): surfacing those exposes the DB and shows
 * unbrowsable files. NextExplorer is the intended shared hub other services
 * route through, so a direct source is only worth adding for a service whose
 * files live in its own volume.
 */

export const EXTERNAL_STORAGE_SOURCES = ['nextexplorer', 'filebrowser'] as const
export type ExternalStorageSource = (typeof EXTERNAL_STORAGE_SOURCES)[number]

export type ExternalStorageMeta = {
  /** StartOS package id of the backing service (for the installed-check + dep). */
  packageId: string
  /** i18n key for the source's display name in the action. */
  label: I18nKey
  /** Where the source's volume is mounted inside Nextcloud's container. */
  mountpoint: string
  /** The directory under `mountpoint` the `files_external` entry exposes. */
  dataDir: string
  /**
   * The mount point (folder name) of the `files_external` entry as shown in
   * the Nextcloud Files UI. Also used to find the entry again for deletion.
   */
  ncMountPoint: string
  /**
   * Set for a source whose volume root is a list of drives rather than one
   * tree. Every top-level directory then gets a `files_external` entry of its
   * own — the one at `dataDir` under `ncMountPoint`, the others under
   * `ncMountPoint (<drive>)` — except the names listed here, which must never
   * be surfaced. Only drives that exist get one: `dataDir` included.
   */
  drives?: { exclude: readonly string[] }
  /**
   * Version range the source's StartOS package must satisfy. Floor it at the
   * release whose on-disk layout this integration mounts (volume id, file
   * ownership), and cap it below the next incompatible major.
   */
  versionRange: string
}

export const externalStorageMeta: Record<
  ExternalStorageSource,
  ExternalStorageMeta
> = {
  nextexplorer: {
    packageId: 'nextexplorer',
    label: 'NextExplorer',
    mountpoint: '/mnt/nextexplorer',
    // The drive that takes the bare folder name. Never the volume root: it
    // also holds `_users`, one private directory per NextExplorer account,
    // which a mount would expose.
    dataDir: '/mnt/nextexplorer/Files',
    ncMountPoint: '/NextExplorer',
    // NextExplorer shows every top-level directory as a drive, and they are
    // not all `Files`: its File Browser import lands in `FileBrowser`, and a
    // service can be pointed at a drive of its own. Nor is `Files` always
    // there — NextExplorer makes it when it first starts, and the dependency
    // only asks that it be installed. `_users` is the one name NextExplorer
    // itself keeps out of that list.
    drives: { exclude: ['_users'] },
    // 2.2.7:0, the first published release, has this layout (`data` volume at
    // the drive root, `Files` drive, files owned by uid 1000), and 3.x keeps
    // it. Capped below 4 rather than a caret, which would exclude 3.x.
    versionRange: '>=2.2.7:0 && <4.0.0:0',
  },
  filebrowser: {
    packageId: 'filebrowser',
    label: 'FileBrowser Quantum',
    mountpoint: '/mnt/filebrowser',
    dataDir: '/mnt/filebrowser',
    ncMountPoint: '/FileBrowser',
    // Quantum's `data` volume is its user root, owned by uid 1000, as the
    // idmap mount in main.ts expects.
    versionRange: '>=#quantum:2.0.2-stable:3',
  },
}

/** The directory a drive's `files_external` entry points at. */
export const driveDataDir = (meta: ExternalStorageMeta, drive: string) =>
  `${meta.mountpoint}/${drive}`

const driveMountPointPrefix = (meta: ExternalStorageMeta) =>
  `${meta.ncMountPoint} (`

/** The folder a drive appears as in Nextcloud Files. */
export const driveMountPoint = (meta: ExternalStorageMeta, drive: string) =>
  driveDataDir(meta, drive) === meta.dataDir
    ? meta.ncMountPoint
    : `${driveMountPointPrefix(meta)}${drive})`

/**
 * Whether a top-level directory of a source's volume is one of its drives.
 * Mirrors NextExplorer's own drive list: nothing hidden, nothing in `exclude`.
 */
function isDrive(meta: ExternalStorageMeta, name: string): boolean {
  if (!meta.drives) return false
  const exclude: readonly string[] = meta.drives.exclude
  return (
    name !== '' &&
    !name.includes('/') &&
    !name.startsWith('.') &&
    !exclude.includes(name)
  )
}

/**
 * The drives of a source to surface, given the names of the directories at the
 * top of its volume. Sorted, so the result can go straight into the reconcile
 * signature.
 */
export function drivesOf(
  meta: ExternalStorageMeta,
  topLevelDirs: string[],
): string[] {
  return [...new Set(topLevelDirs)].filter((name) => isDrive(meta, name)).sort()
}

/** The fields of a `files_external:list` row used to identify an entry. */
export type ExternalMountRow = {
  storage?: string
  configuration?: { datadir?: string }
  options?: Record<string, unknown>
}

export type OccMount = ExternalMountRow & {
  mount_id: number | string
  mount_point: string
  applicable_users?: string[]
  applicable_groups?: string[]
}

export const LOCAL_STORAGE = '\\OC\\Files\\Storage\\Local'

/** The local data directory without a trailing slash, or null for other backends. */
export const mountDataDir = (m: ExternalMountRow) =>
  m.storage === LOCAL_STORAGE
    ? String(m.configuration?.datadir ?? '').replace(/\/+$/, '')
    : null

/**
 * The drive a `files_external` entry surfaces, or null when it is not one of
 * this source's drives — so an entry someone pointed at an excluded or
 * hidden directory by hand is never taken for ours. An entry is recognized by
 * the directory it points at rather than by its folder name, so one an admin
 * renamed in Nextcloud's settings is still found — kept while the drive
 * exists, removed once it is gone — instead of being duplicated under the
 * default name.
 */
export function driveOf(
  meta: ExternalStorageMeta,
  m: ExternalMountRow,
): string | null {
  const dir = mountDataDir(m)
  const prefix = `${meta.mountpoint}/`
  if (!dir?.startsWith(prefix)) return null
  const name = dir.slice(prefix.length)
  return isDrive(meta, name) ? name : null
}

/** The mount path shared with other StartOS services. */
export const sharedVolumePath = (name: string) => `/mnt/volumes/${name}`

export const SHARED_VOLUME_DATA_DIR = '/mnt/nextcloud-shared-volumes'
const sharedVolumeDataPrefix = `${SHARED_VOLUME_DATA_DIR}/`

/** Nextcloud's storage identity must survive renames, not follow reused names. */
export const sharedVolumeDataDir = (id: string) =>
  `${sharedVolumeDataPrefix}${id}`

/** The volume id owned by a package-managed Local entry. */
export function sharedVolumeId(m: ExternalMountRow): string | null {
  if (ownedSubfolderDir(m) !== null) return null
  const dir = mountDataDir(m)
  if (!dir?.startsWith(sharedVolumeDataPrefix)) return null
  const id = dir.slice(sharedVolumeDataPrefix.length)
  return id && !id.includes('/') ? id : null
}

/** Whether a Files folder is a registered source's own or one of its drives'. */
const isSourceFolder = (folder: string) =>
  Object.values(externalStorageMeta).some(
    (meta) =>
      folder === meta.ncMountPoint ||
      (meta.drives && folder.startsWith(driveMountPointPrefix(meta))),
  )

export function sharedVolumeFolder(
  name: string,
  occupied: ReadonlySet<string>,
): string {
  const label = name.normalize().replace(/[\\\x00-\x1f]/g, '-')
  const preferred = `/${label}`
  const base = isSourceFolder(preferred)
    ? `/Shared Volume - ${label}`
    : preferred
  let folder = base
  for (let n = 2; occupied.has(folder); n++) folder = `${base} (${n})`
  return folder
}

export const normalizeStorageUsers = (users: string[] = []) =>
  [...new Set(users)].sort()

/** A granted shared volume as its `files_external` entry should be. */
export type SharedVolumeEntry = {
  id: string
  name: string
  readonly: boolean
  /** Nextcloud users the folder is available to; empty means all users. */
  users: string[]
}

/** A subfolder of a source surfaced as a Files folder of its own. */
export type SubfolderMount = {
  /** Relative to the source's `mountpoint`; a drive source's starts with the drive. */
  path: string
  /** The canonical absolute folder in Nextcloud Files. */
  mountPoint: string
  /** Nextcloud users the folder is available to; empty means all users. */
  users: string[]
}

/**
 * The canonical form of a subfolder path, or null when it does not name a
 * directory strictly below one of the source's drives (or below the root of a
 * source without drives).
 */
export function normalizeSubfolderPath(
  meta: ExternalStorageMeta,
  path: string,
): string | null {
  const segments = path
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .split(/\/+/)
  if (
    segments.some(
      (seg) =>
        seg === '' || seg === '.' || seg === '..' || /[\x00-\x1f]/.test(seg),
    )
  )
    return null
  if (meta.drives && (segments.length < 2 || !isDrive(meta, segments[0])))
    return null
  return segments.join('/')
}

export const subfolderSourceMount = (id: ExternalStorageSource) =>
  `/mnt/nextcloud-subfolder-sources/${id}`

export const subfolderMountRoot = (id: ExternalStorageSource) =>
  `/mnt/nextcloud-subfolders/${id}`

/** Nextcloud receives a pinned directory, never a path through the source tree. */
export const subfolderDataDir = (id: ExternalStorageSource, path: string) =>
  `${subfolderMountRoot(id)}/${createHash('sha256').update(path).digest('hex')}`

/** The drive a normalized subfolder path lies on, or null for a source without drives. */
export const subfolderDrive = (meta: ExternalStorageMeta, path: string) =>
  meta.drives ? path.split('/')[0] : null

/**
 * The Files folder for a subfolder name, or null for a name that is not one
 * folder or that a source's own folders reserve.
 */
export function subfolderMountPoint(name: string): string | null {
  const label = name.normalize().trim()
  if (
    !label ||
    label === '.' ||
    label === '..' ||
    label.includes('/') ||
    /[\\\x00-\x1f]/.test(label)
  )
    return null
  const folder = `/${label}`
  return isSourceFolder(folder) ? null : folder
}

/** Set only on import. A matching directory does not confer ownership. */
export const SUBFOLDER_OWNER = 'start9_subfolder_dir'

export function ownedSubfolderDir(mount: ExternalMountRow): string | null {
  const dir = mount.options?.[SUBFOLDER_OWNER]
  return typeof dir === 'string' ? dir : null
}
