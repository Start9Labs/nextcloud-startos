import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '35.0.4:3',
  releaseNotes: {
    en_US:
      'The External Storage action can now give a subfolder of NextExplorer or FileBrowser Quantum a folder of its own in Nextcloud Files, available only to the users you pick. Backups leave out thumbnails, so they are smaller and faster. After a restore, Nextcloud regenerates thumbnails as you browse.',
    es_ES:
      'La acción Almacenamiento externo ahora puede dar a una subcarpeta de NextExplorer o FileBrowser Quantum una carpeta propia en Nextcloud Archivos, disponible solo para los usuarios que elijas. Las copias de seguridad omiten las miniaturas, por lo que son más pequeñas y rápidas. Tras una restauración, Nextcloud regenera las miniaturas a medida que navega.',
    de_DE:
      'Die Aktion Externer Speicher kann jetzt einem Unterordner von NextExplorer oder FileBrowser Quantum einen eigenen Ordner in Nextcloud Dateien geben, der nur für die von Ihnen gewählten Benutzer verfügbar ist. Sicherungen lassen Vorschaubilder aus und sind dadurch kleiner und schneller. Nach einer Wiederherstellung erzeugt Nextcloud die Vorschaubilder beim Durchsuchen neu.',
    pl_PL:
      'Akcja Magazyn zewnętrzny może teraz nadać podfolderowi NextExplorer lub FileBrowser Quantum osobny folder w Nextcloud Pliki, dostępny tylko dla wybranych użytkowników. Kopie zapasowe pomijają miniatury, dzięki czemu są mniejsze i szybsze. Po przywróceniu Nextcloud odtwarza miniatury podczas przeglądania.',
    fr_FR:
      "L'action Stockage externe peut désormais donner à un sous-dossier de NextExplorer ou de FileBrowser Quantum un dossier à part dans Nextcloud Fichiers, disponible uniquement pour les utilisateurs choisis. Les sauvegardes omettent les aperçus, ce qui les rend plus petites et plus rapides. Après une restauration, Nextcloud régénère les aperçus au fil de la navigation.",
  },
  migrations: {
    up: async () => {},
    down: IMPOSSIBLE,
  },
})
