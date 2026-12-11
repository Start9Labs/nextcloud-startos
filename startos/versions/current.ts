import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '35.0.4:2',
  releaseNotes: {
    en_US:
      'New Fix Shared Volume Permissions action for local or attached-drive shared volumes whose files Nextcloud lists but cannot open. It widens file permissions and rescans the volume after a restart.',
    es_ES:
      'Nueva acción Corregir permisos del volumen compartido para volúmenes locales o de unidades conectadas cuyos archivos Nextcloud muestra pero no puede abrir. Amplía los permisos de archivos y vuelve a escanear el volumen tras reiniciar.',
    de_DE:
      'Neue Aktion Berechtigungen des geteilten Volumes korrigieren für Volumes auf dem Server oder einem angeschlossenen Laufwerk, deren Dateien Nextcloud anzeigt, aber nicht öffnen kann. Sie erweitert die Dateiberechtigungen und scannt das Volume nach einem Neustart erneut.',
    pl_PL:
      'Nowa akcja Napraw uprawnienia woluminu współdzielonego dla woluminów lokalnych lub na podłączonych dyskach, których pliki Nextcloud wyświetla, ale nie może ich otworzyć. Rozszerza uprawnienia plików i ponownie skanuje wolumin po restarcie.',
    fr_FR:
      'Nouvelle action Corriger les permissions du volume partagé pour les volumes locaux ou sur un disque connecté dont Nextcloud affiche les fichiers sans pouvoir les ouvrir. Elle élargit les permissions des fichiers et réanalyse le volume après un redémarrage.',
  },
  migrations: {
    up: async () => {},
    down: IMPOSSIBLE,
  },
})
