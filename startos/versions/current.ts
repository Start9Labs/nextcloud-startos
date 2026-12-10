import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '35.0.3:6',
  releaseNotes: {
    en_US:
      "Nextcloud can use StartOS shared volumes. Each volume you give Nextcloud access to appears as a folder in Nextcloud Files, for all users or the users you choose in External Storage. With read/write access, Nextcloud users can change, move and delete the volume's files. A shared volume is not part of Nextcloud's backup; back it up on its own. Backups no longer include Nextcloud's log file.",
    es_ES:
      'Nextcloud puede usar los volúmenes compartidos de StartOS. Cada volumen al que dé acceso a Nextcloud aparece como una carpeta en Archivos de Nextcloud, para todos los usuarios o para los que elija en Almacenamiento externo. Con acceso de lectura y escritura, los usuarios de Nextcloud pueden cambiar, mover y eliminar los archivos del volumen. Un volumen compartido no forma parte de la copia de seguridad de Nextcloud; haga una copia de él por separado. Las copias de seguridad ya no incluyen el archivo de registro de Nextcloud.',
    de_DE:
      'Nextcloud kann geteilte StartOS-Volumes verwenden. Jedes Volume, auf das Sie Nextcloud Zugriff geben, erscheint als Ordner in Nextcloud Dateien, für alle Benutzer oder für die Benutzer, die Sie unter Externer Speicher auswählen. Mit Lese- und Schreibzugriff können Nextcloud-Benutzer die Dateien des Volumes ändern, verschieben und löschen. Ein geteiltes Volume ist nicht Teil des Nextcloud-Backups; sichern Sie es separat. Backups enthalten die Protokolldatei von Nextcloud nicht mehr.',
    pl_PL:
      'Nextcloud może korzystać z woluminów współdzielonych StartOS. Każdy wolumin, do którego dasz Nextcloud dostęp, pojawia się jako folder w aplikacji Pliki w Nextcloud, dla wszystkich użytkowników lub dla tych, których wybierzesz w Magazynie zewnętrznym. Przy dostępie do odczytu i zapisu użytkownicy Nextcloud mogą zmieniać, przenosić i usuwać pliki woluminu. Wolumin współdzielony nie jest objęty kopią zapasową Nextcloud; wykonaj jego kopię osobno. Kopie zapasowe nie obejmują już pliku dziennika Nextcloud.',
    fr_FR:
      'Nextcloud peut utiliser les volumes partagés de StartOS. Chaque volume auquel vous donnez accès à Nextcloud apparaît comme un dossier dans Fichiers de Nextcloud, pour tous les utilisateurs ou pour ceux que vous choisissez dans Stockage externe. Avec un accès en lecture-écriture, les utilisateurs de Nextcloud peuvent modifier, déplacer et supprimer les fichiers du volume. Un volume partagé ne fait pas partie de la sauvegarde de Nextcloud ; sauvegardez-le séparément. Les sauvegardes n’incluent plus le fichier journal de Nextcloud.',
  },
  migrations: {
    up: async () => {},
    down: IMPOSSIBLE,
  },
})
