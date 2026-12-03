import { FileHelper, z } from '@start9labs/start-sdk'
import { sdk } from '../sdk'

export const ACTION_IDS = [
  'postUpdate',
  'downloadModels',
  'indexMemories',
  'indexPlaces',
  'scanFiles',
  'repair',
] as const
export type ActionId = (typeof ACTION_IDS)[number]

const actionTimestamps = z.looseObject({
  postUpdate: z.number().optional(),
  downloadModels: z.number().optional(),
  indexMemories: z.number().optional(),
  indexPlaces: z.number().optional(),
  scanFiles: z.number().optional(),
  repair: z.number().optional(),
})

const shape = z.looseObject({
  adminPassword: z.string().optional().catch(undefined),
  actions: z
    .looseObject({
      pending: actionTimestamps.catch({}).default({}),
      completed: actionTimestamps.catch({}).default({}),
    })
    .catch({ pending: {}, completed: {} })
    .default({ pending: {}, completed: {} }),
  // External Storage sources the user has chosen to surface in Nextcloud Files
  // (see startos/externalStorage.ts). DESIRED state: written by the
  // `external-storage` action, read reactively in setupMain and dependencies.ts.
  // Keep the enum in sync with EXTERNAL_STORAGE_SOURCES.
  externalStorages: z
    .array(z.enum(['nextexplorer', 'filebrowser']))
    .catch([])
    .default([]),
  // Per-source applicable users: source id -> Nextcloud user list. An empty or
  // absent list for a selected source means "all users".
  // Written by the `external-storage` action, read reactively in setupMain so a
  // change reconfigures just that source's mount applicability.
  externalStorageUsers: z
    .record(z.string(), z.array(z.string()))
    .catch({})
    .default({}),
  // Shared volume id -> the Nextcloud users its folder is available to. Empty or
  // absent means all users. DESIRED state: written by the `external-storage`
  // action, read reactively in setupMain.
  sharedVolumeUsers: z
    .record(z.string(), z.array(z.string()))
    .catch({})
    .default({}),
  // Shared volume id -> the volume name its files_external entry points at
  // (`/mnt/volumes/<name>`). ACTUAL state: written by the reconcile oneshot as
  // each entry is created, moved or deleted, and read with `.once()`.
  sharedVolumeEntries: z.record(z.string(), z.string()).catch({}).default({}),
  // ACTUAL state: an opaque signature of the last successfully-applied config
  // (selected sources + applicable users + discovered drives + shared volumes). The reconcile
  // oneshot compares it to the desired signature and only does occ work when
  // they differ, then writes the new signature. Read NON-reactively (`.once()`)
  // in setupMain — like
  // `actions.completed`, so the oneshot's write never triggers a chain rebuild.
  // A plain string so FileHelper.merge replaces it wholesale.
  externalStoragesConfigured: z.string().catch('').default(''),
  // How Talk calls connect: peer to peer, relayed through the Coturn package,
  // or through the High-Performance Backend package. DESIRED state: written by
  // the Configure action, read reactively in setupMain and dependencies.ts.
  talkCalls: z
    .enum(['direct', 'coturn', 'hpb'])
    .catch('direct')
    .default('direct'),
  // ACTUAL state: the Talk STUN, TURN and signaling entries this package last
  // applied, as an opaque signature. Pending signaling URLs retain ownership
  // across interruptions. This records what to delete on the next change, so
  // nothing the user added by hand is ever touched. Same
  // desired-vs-actual split (and the same non-reactive read) as
  // `externalStoragesConfigured` above.
  talkConfigured: z.string().catch('').default(''),
  // Which document server serves the office editors, if any. DESIRED state:
  // written by the Office Suite action, read reactively in
  // setupMain and dependencies.ts.
  officeSuite: z.enum(['collabora', 'onlyoffice']).optional().catch(undefined),
  // ACTUAL state: an opaque signature of the office settings this package last
  // applied, and the record of what to clear on the next change. Same
  // desired-vs-actual split, and the same non-reactive read, as the two above.
  officeConfigured: z.string().catch('').default(''),
  // Set when a migration retires a 0.3.5 binding; cleared once reattachUiOnions succeeds.
  reattachUiOnions: z.boolean().catch(false).default(false),
})

export type Store = z.infer<typeof shape>
export type ActionTimestamps = z.infer<typeof actionTimestamps>

/**
 * True iff `id` has a `pending` timestamp newer than its `completed` timestamp
 * (or no `completed` timestamp at all). Used by actions to short-circuit a
 * second invocation while a task is queued or running, and by setupMain to
 * decide which tasks to run on each chain build.
 */
export function isPending(
  pending: ActionTimestamps,
  completed: ActionTimestamps,
  id: ActionId,
): boolean {
  const p = pending[id]
  const c = completed[id]
  return p != null && (c == null || c < p)
}

export const storeJson = FileHelper.json(
  { base: sdk.volumes.main, subpath: './store.json' },
  shape,
)
