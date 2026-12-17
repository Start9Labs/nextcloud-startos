import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '35.0.4:4',
  releaseNotes: {
    en_US:
      'Other services on your server, such as n8n, can now connect to Nextcloud at its internal startos.internal address.',
    es_ES:
      'Otros servicios de tu servidor, como n8n, ahora pueden conectarse a Nextcloud en su dirección interna startos.internal.',
    de_DE:
      'Andere Dienste auf Ihrem Server, etwa n8n, können sich jetzt über die interne Adresse startos.internal mit Nextcloud verbinden.',
    pl_PL:
      'Inne usługi na Twoim serwerze, takie jak n8n, mogą teraz łączyć się z Nextcloud pod jego wewnętrznym adresem startos.internal.',
    fr_FR:
      'Les autres services de votre serveur, comme n8n, peuvent désormais se connecter à Nextcloud à son adresse interne startos.internal.',
  },
  migrations: {
    up: async () => {},
    down: IMPOSSIBLE,
  },
})
