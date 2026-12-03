import { setupManifest } from '@start9labs/start-sdk'
import { long, short } from './i18n'

export const manifest = setupManifest({
  id: 'nextcloud',
  title: 'Nextcloud',
  license: 'gpl',
  packageRepo: 'https://github.com/Start9Labs/nextcloud-startos',
  upstreamRepo: 'https://github.com/nextcloud/docker',
  marketingUrl: 'https://nextcloud.com/',
  donationUrl: null,
  description: { short, long },
  volumes: ['nextcloud', 'main', 'db'],
  sharedVolumes: true,
  images: {
    postgres: {
      source: {
        dockerTag: 'postgres:17.12-alpine',
      },
      arch: ['x86_64', 'aarch64'],
    },
    nextcloud: {
      source: {
        dockerBuild: {
          dockerfile: './nextcloud.Dockerfile',
        },
      },
      arch: ['x86_64', 'aarch64'],
    },
    valkey: {
      source: {
        dockerTag: 'valkey/valkey:9.2.0-alpine',
      },
      arch: ['x86_64', 'aarch64'],
    },
  },
})
