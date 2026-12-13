# 04 — Gérer les sessions et la récupération d’accès

**What to build:** donner à l’alumni le contrôle de ses appareils connectés et
de la récupération de son accès, tout en imposant une réauthentification pour
les opérations sensibles.

**Blocked by:** 03 — Activer et connecter un alumni.

**Status:** done

- [x] Une session active glisse jusqu’à quinze mois après la dernière activité
      et n’écrit sa nouvelle échéance qu’une fois par fenêtre de vingt-quatre
      heures.
- [x] L’alumni peut consulter ses sessions avec un libellé d’appareil et leur
      dernière activité, sans exposer le jeton.
- [x] L’alumni peut révoquer la session courante, une autre session ou toutes
      ses sessions.
- [x] Une session expirée, révoquée, suspendue ou liée à un compte supprimé est
      rejetée à la prochaine requête.
- [x] La récupération du mot de passe exige une nouvelle preuve de contrôle de
      l’adresse et ne révèle pas l’existence d’un compte.
- [x] Le changement d’adresse, la suppression du compte et l’accès
      administrateur exigent une authentification Firebase récente.
- [x] Les mutations authentifiées vérifient l’origine et une protection CSRF
      explicite.
- [x] Les tests HTTP couvrent expiration exacte, glissement, révocation,
      suspension, récupération et réauthentification trop ancienne.

## Réalisation

Les sessions D1 possèdent désormais un jeton CSRF distinct, un libellé
d’appareil et l’instant de la dernière authentification Firebase. Le contrat
`/api/auth/sessions` permet la consultation et la révocation courante,
individuelle ou globale ; la résolution vérifie à chaque requête l’expiration,
la révocation et l’état actif du compte.

La récupération réutilise une preuve email à six chiffres, neutre pour les
adresses inconnues. Après validation, l’API Admin Firebase change le mot de
passe et toutes les sessions existantes sont révoquées. Le contrat
`/api/auth/reauthenticate` fournit la preuve récente exigée par les futures
mutations sensibles.
