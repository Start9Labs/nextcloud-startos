import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '35.0.4:1',
  releaseNotes: {
    en_US:
      'Fixes Collabora Online and ONLYOFFICE Docs failing to open or save documents with a Trusted domain error.',
    es_ES:
      'Corrige que Collabora Online y ONLYOFFICE Docs no pudieran abrir ni guardar documentos por un error de dominio de confianza.',
    de_DE:
      'Behebt, dass Collabora Online und ONLYOFFICE Docs Dokumente wegen eines Fehlers zur vertrauenswürdigen Domain nicht öffnen oder speichern konnten.',
    pl_PL:
      'Naprawia błąd zaufanej domeny, przez który Collabora Online i ONLYOFFICE Docs nie mogły otwierać ani zapisywać dokumentów.',
    fr_FR:
      'Corrige l’échec d’ouverture et d’enregistrement des documents dans Collabora Online et ONLYOFFICE Docs dû à une erreur de domaine de confiance.',
  },
  migrations: {
    up: async () => {},
    down: IMPOSSIBLE,
  },
})
