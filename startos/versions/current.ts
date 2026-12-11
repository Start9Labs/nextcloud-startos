import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '35.0.4:3',
  releaseNotes: {
    en_US:
      "Backups leave out Nextcloud's preview cache, which it regenerates on demand, so they are smaller and faster; the next backup also removes the copy older backups kept. After a restore, Nextcloud clears the database entries of the missing previews on its first start.",
    es_ES:
      'Las copias de seguridad omiten la caché de miniaturas de Nextcloud, que se regenera bajo demanda, por lo que son más pequeñas y rápidas; la próxima copia también elimina la que guardaban las copias anteriores. Tras una restauración, Nextcloud borra en su primer inicio las entradas de base de datos de las miniaturas que faltan.',
    de_DE:
      'Sicherungen lassen den Vorschau-Cache von Nextcloud aus, den es bei Bedarf neu erzeugt; sie werden dadurch kleiner und schneller, und die nächste Sicherung entfernt die Kopie, die ältere Sicherungen enthielten. Nach einer Wiederherstellung entfernt Nextcloud beim ersten Start die Datenbankeinträge der fehlenden Vorschaubilder.',
    pl_PL:
      'Kopie zapasowe pomijają pamięć podręczną miniatur Nextcloud, którą Nextcloud odtwarza na żądanie, więc są mniejsze i szybsze; następna kopia usuwa też kopię przechowywaną przez starsze kopie. Po przywróceniu Nextcloud przy pierwszym uruchomieniu usuwa wpisy bazy danych brakujących miniatur.',
    fr_FR:
      'Les sauvegardes omettent le cache d’aperçus de Nextcloud, qu’il régénère à la demande ; elles sont donc plus petites et plus rapides, et la prochaine sauvegarde supprime la copie que gardaient les anciennes. Après une restauration, Nextcloud supprime au premier démarrage les entrées de base de données des aperçus manquants.',
  },
  migrations: {
    up: async () => {},
    down: IMPOSSIBLE,
  },
})
