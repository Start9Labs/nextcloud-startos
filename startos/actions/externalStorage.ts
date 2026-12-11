import { T } from '@start9labs/start-sdk'
import {
  EXTERNAL_STORAGE_SOURCES,
  ExternalStorageSource,
  SubfolderMount,
  externalStorageMeta,
  normalizeStorageUsers,
  normalizeSubfolderPath,
  subfolderMountPoint,
} from '../externalStorage'
import { storeJson } from '../fileModels/store.json'
import { i18n } from '../i18n'
import { sdk } from '../sdk'
import { nextcloudMount, userIdOptions } from '../utils'

const { InputSpec, List, Value, Variants } = sdk

// The user list is read live, so the action is only-running.
async function listUserIds(effects: T.Effects): Promise<string[]> {
  const res = await sdk.SubContainer.withTemp(
    effects,
    { imageId: 'nextcloud' },
    nextcloudMount,
    'list-users-external-storage',
    async (subc) =>
      subc.execFail(
        ['php', 'occ', 'user:list', '--limit=1000', '--output=json'],
        { user: 'www-data' },
      ),
  )
  const users = JSON.parse(res.stdout.toString()) as Record<string, string>
  return Object.keys(users)
}

const allUsers = {
  name: i18n('Available to all users'),
  spec: InputSpec.of({}),
}
const specificUsers = {
  name: i18n('Available to specific users'),
  spec: InputSpec.of({
    users: Value.dynamicMultiselect(async ({ effects }) => ({
      name: i18n('Users'),
      description: null,
      default: [],
      minLength: 1,
      values: userIdOptions(await listUserIds(effects)),
    })),
  }),
}

// One self-contained control per source: a dropdown that both enables the
// source and — only under "specific users" — reveals its user picker, so no
// user picker is ever shown for a source you aren't scoping. `name` is the
// already-i18n'd source label. Off = not surfaced; All = everyone; Specific =
// exactly the picked users (≥1).
const sourceUnion = (name: string) =>
  Value.union({
    name,
    description: i18n(
      "- Not mounted: this service's files do not appear in Nextcloud.\n- Available to all users: every Nextcloud user sees them in Files.\n- Available to specific users: only the users you pick see them.",
    ),
    default: 'off',
    variants: Variants.of({
      off: { name: i18n('Not mounted'), spec: InputSpec.of({}) },
      all: allUsers,
      specific: specificUsers,
    }),
  })

// A granted shared volume is always mounted; only its users are chosen.
const volumeUnion = (name: string) =>
  Value.union({
    name,
    description: i18n(
      '- Available to all users: every Nextcloud user sees this shared volume in Files.\n- Available to specific users: only the users you pick see it.',
    ),
    default: 'all',
    variants: Variants.of({ all: allUsers, specific: specificUsers }),
  })

const volumeKey = (id: string) => `volume:${id}`
const subfoldersKey = (id: ExternalStorageSource) => `${id}:subfolders`

const subfolderList = (id: ExternalStorageSource) => {
  const source = i18n(externalStorageMeta[id].label)
  return Value.list(
    List.obj(
      {
        name: i18n('${source} Subfolders', { source }),
        description: i18n(
          'Give a subfolder of ${source} a folder of its own in Nextcloud Files, with its own users. Applies only while ${source} is mounted above; its own folder still shows everything to the users chosen there.',
          { source },
        ),
      },
      {
        displayAs: '{{name}}',
        spec: InputSpec.of({
          path: Value.text({
            name: i18n('Subfolder'),
            description: externalStorageMeta[id].drives
              ? i18n(
                  'The path inside ${source}, starting with its location, such as Paperless/Staff A. A missing folder is created.',
                  { source },
                )
              : i18n(
                  'The path inside ${source}, such as Paperless/Staff A. A missing folder is created.',
                  { source },
                ),
            required: true,
            default: null,
          }),
          name: Value.text({
            name: i18n('Folder Name'),
            description: i18n('The name of the folder in Nextcloud Files.'),
            required: true,
            default: null,
          }),
          access: Value.union({
            name: i18n('Available To'),
            default: 'specific',
            variants: Variants.of({ all: allUsers, specific: specificUsers }),
          }),
        }),
      },
    ),
  )
}

type AccessSelection =
  | { selection: 'all'; value: {} }
  | { selection: 'specific'; value: { users: string[] } }
type UnionVal = AccessSelection | { selection: 'off'; value: {} }
type SubfolderInput = { path: string; name: string; access: AccessSelection }

const accessSelection = (users: string[]): AccessSelection =>
  users.length === 0
    ? { selection: 'all', value: {} }
    : { selection: 'specific', value: { users } }

function accessUsers(access: AccessSelection): string[] {
  if (access.selection === 'all') return []
  const users = normalizeStorageUsers(access.value.users)
  if (!users.length) throw new Error(i18n('Select at least one user.'))
  return users
}

function parseSubfolders(
  id: ExternalStorageSource,
  items: SubfolderInput[],
): SubfolderMount[] {
  const meta = externalStorageMeta[id]
  const paths = new Set<string>()
  return items.map((sub) => {
    const path = normalizeSubfolderPath(meta, sub.path)
    if (!path) {
      const params = { path: sub.path, source: i18n(meta.label) }
      throw new Error(
        meta.drives
          ? i18n(
              '"${path}" is not a folder inside a ${source} location',
              params,
            )
          : i18n('"${path}" is not a folder inside ${source}', params),
      )
    }
    if (paths.has(path)) {
      throw new Error(i18n('"${path}" is listed twice', { path: sub.path }))
    }
    paths.add(path)

    const mountPoint = subfolderMountPoint(sub.name)
    if (!mountPoint) {
      throw new Error(
        i18n('"${name}" cannot be used as a folder name', { name: sub.name }),
      )
    }
    return { path, mountPoint, users: accessUsers(sub.access) }
  })
}

function requireDistinctFolders(subfolders: SubfolderMount[]) {
  const folders = new Set<string>()
  for (const { mountPoint } of subfolders) {
    if (folders.has(mountPoint)) {
      throw new Error(
        i18n('Two subfolders use the folder name "${name}"', {
          name: mountPoint.slice(1),
        }),
      )
    }
    folders.add(mountPoint)
  }
}

// The registered sources whose backing service is currently installed — only
// these are offered in the form, so uninstalled services never clutter it.
async function installedSources(
  effects: T.Effects,
): Promise<ExternalStorageSource[]> {
  const installed = await effects.getInstalledPackages()
  return EXTERNAL_STORAGE_SOURCES.filter((id) =>
    installed.includes(externalStorageMeta[id].packageId),
  )
}

export const externalStorage = sdk.Action.withInput(
  // id
  'external-storage',

  // metadata
  async ({ effects }) => ({
    name: i18n('External Storage'),
    description: i18n(
      "Show other StartOS services' files and the shared volumes Nextcloud has access to as folders in Nextcloud Files, via the built-in External Storage app.",
    ),
    warning: null,
    // Only-running: the user pickers read the live Nextcloud user list via occ.
    allowedStatuses: 'only-running',
    group: null,
    visibility: 'enabled',
  }),

  // form: one dropdown per INSTALLED source and per granted shared volume
  async ({ effects }) => {
    const ids = await installedSources(effects)
    const volumes = await sdk.getSharedVolumes(effects).once()
    return InputSpec.of({
      ...Object.fromEntries(
        ids.flatMap((id) => [
          [id, sourceUnion(i18n(externalStorageMeta[id].label))],
          [subfoldersKey(id), subfolderList(id)],
        ]),
      ),
      ...Object.fromEntries(
        volumes.map((v) => [
          volumeKey(v.id),
          volumeUnion(v.readonly ? `${v.name} (${i18n('read-only')})` : v.name),
        ]),
      ),
    })
  },

  // pre-fill each shown source's dropdown from the current state
  async ({ effects }) => {
    const ids = await installedSources(effects)
    const sources =
      (await storeJson.read((s) => s.externalStorages).const(effects)) ?? []
    const users =
      (await storeJson.read((s) => s.externalStorageUsers).const(effects)) ?? {}
    const volumes = await sdk.getSharedVolumes(effects).once()
    const volumeUsers =
      (await storeJson.read((s) => s.sharedVolumeUsers).const(effects)) ?? {}
    const subfolders =
      (await storeJson
        .read((s) => s.externalStorageSubfolders)
        .const(effects)) ?? {}
    return {
      ...Object.fromEntries(
        ids.flatMap((id) => [
          [
            id,
            sources.includes(id)
              ? accessSelection(users[id] ?? [])
              : { selection: 'off', value: {} },
          ],
          [
            subfoldersKey(id),
            (subfolders[id] ?? []).map(
              (sub): SubfolderInput => ({
                path: sub.path,
                name: sub.mountPoint.slice(1),
                access: accessSelection(sub.users),
              }),
            ),
          ],
        ]),
      ),
      ...Object.fromEntries(
        volumes.map((v) => [
          volumeKey(v.id),
          accessSelection(volumeUsers[v.id] ?? []),
        ]),
      ),
    }
  },

  // persistence
  async ({ effects, input }) => {
    const dropdowns = input as Record<string, UnionVal | undefined>
    const lists = input as Record<string, SubfolderInput[] | undefined>
    const installed = await installedSources(effects)
    const subfolderChanges: Partial<
      Record<ExternalStorageSource, SubfolderMount[]>
    > = {}
    for (const id of installed) {
      const items = lists[subfoldersKey(id)]
      if (items) subfolderChanges[id] = parseSubfolders(id, items)
    }
    const volumeUserChanges: Record<string, string[]> = {}
    for (const { id } of await sdk.getSharedVolumes(effects).once()) {
      const access = dropdowns[volumeKey(id)]
      if (access && access.selection !== 'off') {
        volumeUserChanges[id] = accessUsers(access)
      }
    }

    // Omitted fields cannot change volume access or disable an installed source.
    await storeJson.update(effects, (s) => {
      if (!s) return null
      const externalStorages: ExternalStorageSource[] = []
      const externalStorageUsers = { ...s.externalStorageUsers }
      for (const id of installed) {
        const u = dropdowns[id]
        if (!u) {
          if (s.externalStorages.includes(id)) externalStorages.push(id)
          continue
        }
        if (u.selection === 'off') {
          externalStorageUsers[id] = []
          continue
        }
        externalStorages.push(id)
        externalStorageUsers[id] = accessUsers(u)
      }
      const externalStorageSubfolders = {
        ...s.externalStorageSubfolders,
        ...subfolderChanges,
      }
      requireDistinctFolders(Object.values(externalStorageSubfolders).flat())
      return {
        ...s,
        externalStorages,
        externalStorageUsers,
        externalStorageSubfolders,
        sharedVolumeUsers: { ...s.sharedVolumeUsers, ...volumeUserChanges },
      }
    })
  },
)
