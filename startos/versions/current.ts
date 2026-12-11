import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '35.0.4:0',
  releaseNotes: {
    en_US:
      'Updated Nextcloud to 35.0.4, a maintenance release with bug fixes, and Valkey to 9.2.2. Full notes: https://nextcloud.com/changelog/#35-0-4',
    es_ES:
      'Nextcloud actualizado a 35.0.4, una versión de mantenimiento con correcciones de errores, y Valkey a 9.2.2. Notas completas: https://nextcloud.com/changelog/#35-0-4',
    de_DE:
      'Nextcloud auf 35.0.4 aktualisiert, eine Wartungsversion mit Fehlerbehebungen, sowie Valkey auf 9.2.2. Vollständige Hinweise: https://nextcloud.com/changelog/#35-0-4',
    pl_PL:
      'Zaktualizowano Nextcloud do 35.0.4, wydania serwisowego z poprawkami błędów, oraz Valkey do 9.2.2. Pełne informacje: https://nextcloud.com/changelog/#35-0-4',
    fr_FR:
      'Nextcloud mis à jour vers 35.0.4, une version de maintenance avec des corrections de bogues, et Valkey vers 9.2.2. Notes complètes : https://nextcloud.com/changelog/#35-0-4',
  },
  migrations: {
    up: async () => {},
    down: IMPOSSIBLE,
  },
})
