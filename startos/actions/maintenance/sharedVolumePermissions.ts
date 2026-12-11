import { T } from '@start9labs/start-sdk'
import { i18n } from '../../i18n'
import { sdk } from '../../sdk'
import { queueTask } from '../queuedTask'

const { InputSpec, Value } = sdk

/** StartOS does not let services change network share modes. */
const canFixSharedVolumePermissions = ({
  readonly,
  kind,
}: T.GrantedSharedVolume) => !readonly && (kind === 'local' || kind === 'disk')

export async function requireVolumeForPermissionRepair(
  effects: T.Effects,
  id: string,
) {
  const grant = (await sdk.getSharedVolumes(effects).once()).find(
    (v) => v.id === id && canFixSharedVolumePermissions(v),
  )
  if (!grant) {
    throw new Error(
      i18n(
        'Nextcloud needs read/write access to the selected local or attached-drive shared volume',
      ),
    )
  }
  return grant
}

export const inputSpec = InputSpec.of({
  volume: Value.dynamicSelect(async ({ effects }) => ({
    name: i18n('Shared Volume'),
    default: null,
    values: Object.fromEntries(
      (await sdk.getSharedVolumes(effects).once())
        .filter(canFixSharedVolumePermissions)
        .map(({ id, name }) => [id, name]),
    ),
  })),
})

export const sharedVolumePermissions = sdk.Action.withInput(
  // id
  'shared-volume-permissions',

  // metadata
  async ({ effects }) => ({
    name: i18n('Fix Shared Volume Permissions'),
    description: i18n(
      'Widens file permissions on a local or attached-drive shared volume, then rescans it. Use this when Nextcloud lists files another service saved with private permissions but cannot open them.',
    ),
    warning: i18n(
      'This restarts Nextcloud and permanently widens file permissions for other services with access to the volume. StartOS grants do not change.',
    ),
    // The rescan needs Nextcloud's database.
    allowedStatuses: 'only-running',
    group: 'Maintenance',
    visibility: (await sdk.getSharedVolumes(effects).const()).some(
      canFixSharedVolumePermissions,
    )
      ? 'enabled'
      : {
          disabled: i18n(
            'Grant Nextcloud read/write access to a local or attached-drive shared volume first',
          ),
        },
  }),

  // form input specification
  inputSpec,

  // optionally pre-fill form
  async ({ effects }) => {},

  // the execution function
  async ({ effects, input }) => {
    const grant = await requireVolumeForPermissionRepair(effects, input.volume)
    return queueTask(effects, 'sharedVolumePermissions', {
      queuedAt: Date.now(),
      volumeId: grant.id,
    })
  },
)
