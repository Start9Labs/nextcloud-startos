import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '35.0.4:4',
  releaseNotes: {
    en_US:
      'Other services on your server, such as n8n, can now connect to Nextcloud at its internal startos.internal address. The new Show Internal Address action shows the address to copy.',
    es_ES:
      'Otros servicios de tu servidor, como n8n, ahora pueden conectarse a Nextcloud en su dirección interna startos.internal. La nueva acción Mostrar dirección interna muestra la dirección que debes copiar.',
    de_DE:
      'Andere Dienste auf Ihrem Server, etwa n8n, können sich jetzt über die interne Adresse startos.internal mit Nextcloud verbinden. Die neue Aktion Interne Adresse anzeigen zeigt die Adresse zum Kopieren.',
    pl_PL:
      'Inne usługi na Twoim serwerze, takie jak n8n, mogą teraz łączyć się z Nextcloud pod jego wewnętrznym adresem startos.internal. Nowa akcja Pokaż adres wewnętrzny pokazuje adres do skopiowania.',
    fr_FR:
      "Les autres services de votre serveur, comme n8n, peuvent désormais se connecter à Nextcloud à son adresse interne startos.internal. La nouvelle action Afficher l'adresse interne montre l'adresse à copier.",
  },
  migrations: {
    up: async () => {},
    down: IMPOSSIBLE,
  },
})
