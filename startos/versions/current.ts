import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '35.0.4:3',
  releaseNotes: {
    en_US:
      'The External Storage action can now give a subfolder of NextExplorer or FileBrowser Quantum a folder of its own in Nextcloud Files, available only to the users you pick.',
    es_ES:
      'La acción Almacenamiento externo ahora puede dar a una subcarpeta de NextExplorer o FileBrowser Quantum una carpeta propia en Nextcloud Archivos, disponible solo para los usuarios que elijas.',
    de_DE:
      'Die Aktion Externer Speicher kann jetzt einem Unterordner von NextExplorer oder FileBrowser Quantum einen eigenen Ordner in Nextcloud Dateien geben, der nur für die von Ihnen gewählten Benutzer verfügbar ist.',
    pl_PL:
      'Akcja Magazyn zewnętrzny może teraz nadać podfolderowi NextExplorer lub FileBrowser Quantum osobny folder w Nextcloud Pliki, dostępny tylko dla wybranych użytkowników.',
    fr_FR:
      "L'action Stockage externe peut désormais donner à un sous-dossier de NextExplorer ou de FileBrowser Quantum un dossier à part dans Nextcloud Fichiers, disponible uniquement pour les utilisateurs choisis.",
  },
  migrations: {
    up: async () => {},
    down: IMPOSSIBLE,
  },
})
