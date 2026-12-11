import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '35.0.4:3',
  releaseNotes: {
    en_US:
      'Backups leave out thumbnails, so they are smaller and faster. After a restore, Nextcloud regenerates thumbnails as you browse.',
    es_ES:
      'Las copias de seguridad omiten las miniaturas, por lo que son más pequeñas y rápidas. Tras una restauración, Nextcloud regenera las miniaturas a medida que navega.',
    de_DE:
      'Sicherungen lassen Vorschaubilder aus und sind dadurch kleiner und schneller. Nach einer Wiederherstellung erzeugt Nextcloud die Vorschaubilder beim Durchsuchen neu.',
    pl_PL:
      'Kopie zapasowe pomijają miniatury, dzięki czemu są mniejsze i szybsze. Po przywróceniu Nextcloud odtwarza miniatury podczas przeglądania.',
    fr_FR:
      'Les sauvegardes omettent les aperçus, ce qui les rend plus petites et plus rapides. Après une restauration, Nextcloud régénère les aperçus au fil de la navigation.',
  },
  migrations: {
    up: async () => {},
    down: IMPOSSIBLE,
  },
})
