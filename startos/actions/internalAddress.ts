import { i18n } from '../i18n'
import { sdk } from '../sdk'
import { uiPort } from '../utils'

export const internalAddress = sdk.Action.withoutInput(
  // id
  'internal-address',

  // metadata
  async ({ effects }) => ({
    name: i18n('Show Internal Address'),
    description: i18n(
      'Show the address other services on this server, such as n8n, can use to reach Nextcloud',
    ),
    warning: null,
    allowedStatuses: 'any',
    group: null,
    visibility: 'enabled',
  }),

  // the execution function
  async ({ effects }) => {
    // The assigned port differs per server, so it is only ever read live.
    const address = await sdk.host
      .getBridgeAddress(effects, {
        hostId: 'main',
        internalPort: uiPort,
        ssl: false,
      })
      .once()
    if (!address) {
      throw new Error(i18n('StartOS has not assigned an internal address yet.'))
    }

    return {
      version: '1',
      title: i18n('Internal Address'),
      message: i18n(
        'These addresses work only from other services on this server, not from your browser. Sign in with your Nextcloud username and an app password, which you create in Nextcloud under Personal settings → Security.',
      ),
      result: {
        type: 'group',
        value: [
          {
            type: 'single',
            name: i18n('WebDAV Address'),
            description: i18n(
              'For file access, such as the NextCloud credential in n8n.',
            ),
            value: `http://${address}/remote.php/webdav`,
            masked: false,
            copyable: true,
            qr: false,
            launchable: false,
          },
          {
            type: 'single',
            name: i18n('Server Address'),
            description: i18n(
              'For services that ask for the address of the Nextcloud server.',
            ),
            value: `http://${address}`,
            masked: false,
            copyable: true,
            qr: false,
            launchable: false,
          },
        ],
      },
    }
  },
)
