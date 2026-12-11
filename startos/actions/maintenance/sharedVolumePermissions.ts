import { T } from '@start9labs/start-sdk'
import {
  ExternalMountRow,
  sharedVolumeId,
  sharedVolumePath,
} from '../../externalStorage'
import { i18n } from '../../i18n'
import { sdk } from '../../sdk'
import { mountSharedVolume, nextcloudMount } from '../../utils'

const { InputSpec, Value } = sdk

const writable = (volumes: T.GrantedSharedVolume[]) =>
  volumes.filter((v) => !v.readonly)

export const inputSpec = InputSpec.of({
  volume: Value.dynamicSelect(async ({ effects }) => ({
    name: i18n('Shared Volume'),
    default: null,
    values: Object.fromEntries(
      writable(await sdk.getSharedVolumes(effects).once()).map((v) => [
        v.id,
        v.name,
      ]),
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
      'Makes every file and folder in a shared volume readable and writable by all services, then rescans it. Run this when Nextcloud lists files in a shared volume but cannot open or download them, which happens when another service saved them with private permissions.',
    ),
    warning: i18n(
      'Every service granted this volume can read, change and delete everything in it afterwards. Existing private permissions are not restored.',
    ),
    // The rescan needs Nextcloud's database.
    allowedStatuses: 'only-running',
    group: 'Maintenance',
    visibility: writable(await sdk.getSharedVolumes(effects).const()).length
      ? 'enabled'
      : {
          disabled: i18n(
            'Grant Nextcloud read/write access to a shared volume first',
          ),
        },
  }),

  // form input specification
  inputSpec,

  // optionally pre-fill form
  async ({ effects }) => {},

  // the execution function
  async ({ effects, input }) => {
    const volume = writable(await sdk.getSharedVolumes(effects).once()).find(
      (v) => v.id === input.volume,
    )
    if (!volume) {
      throw new Error(
        i18n('Nextcloud no longer has write access to this shared volume'),
      )
    }
    const mountpoint = sharedVolumePath(volume.name)

    await sdk.SubContainer.withTemp(
      effects,
      { imageId: 'nextcloud' },
      nextcloudMount,
      'shared-volume-permissions',
      async (sub) => {
        if (!(await mountSharedVolume(sub, volume))) {
          throw new Error(
            i18n('${name} is not available', { name: volume.name }),
          )
        }
        await sub.execFail(['chmod', '-R', 'a+rwX', mountpoint], {
          user: 'root',
        })

        // Folders Nextcloud could not read were indexed empty, and a mode
        // change leaves their mtime alone, so only a scan finds their files.
        const list = await sub.execFail(
          ['php', 'occ', 'files_external:list', '--output=json'],
          { user: 'www-data' },
        )
        const mount = (
          JSON.parse(list.stdout.toString()) as (ExternalMountRow & {
            mount_id: number | string
          })[]
        ).find((m) => sharedVolumeId(m) === volume.id)
        if (mount) {
          await sub.execFail(
            ['php', 'occ', 'files_external:scan', String(mount.mount_id)],
            { user: 'www-data' },
          )
        }
      },
    )

    return {
      version: '1',
      title: i18n('Success'),
      message: i18n(
        'Everything in ${name} is now readable and writable by all services.',
        { name: volume.name },
      ),
      result: null,
    }
  },
)
