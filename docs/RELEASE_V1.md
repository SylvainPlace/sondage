# Bascule V1

## Préproduction du bureau

La branche `rework` utilise le Worker `sondage-beta` et la D1 `alumni_beta`.
La préproduction conserve les comptes du bureau et l’historique anonymisé.
Les membres du bureau suivent le même parcours d’activation que les autres alumni.
Ajouter les adresses dans /admin/comptes, puis programmer les invitations dans
/admin/emails. Resend délivre les messages à chaque adresse autorisée.
Seul l’administrateur provisoire utilise encore le secret BETA_ACCOUNTS.
Conserver SESSION_TOKEN_PEPPER et AUTH_TOKEN_PEPPER propres à la bêta.
Firebase utilise un alias dérivé du compte de préproduction pour isoler les
mots de passe. PREPROD_ACCOUNT désigne le compte de recette initial.
Le changement d’adresse et le traitement définitif des suppressions sont
bloqués pour protéger les comptes du projet Firebase partagé.
Le cron s’exécute toutes les cinq minutes. Laisser les campagnes en pause
en dehors de la recette. Le Worker requiert aussi les secrets Firebase Admin,
la clé Web Firebase, les secrets Resend, `AUTH_TOKEN_PEPPER`.
Le plafond journalier de la bêta est de 100 messages par jour UTC, dont 20 places réservées aux codes. Les demandes d’activation et de récupération partagent les mêmes limites glissantes (20 demandes par IP en une heure, 5 codes par adresse en une heure, 60 secondes entre deux codes).

Pour mettre à jour cette bêta depuis une copie propre sans fichiers `.env`,
sélectionner le compte Cloudflare dans `CLOUDFLARE_ACCOUNT_ID` puis exécuter
chaque étape après avoir vérifié la réussite de la précédente.

```powershell
pwsh -File scripts/build-beta.ps1
npx wrangler d1 migrations apply DB --remote --env staging --config .wrangler-staging.local.json
npx wrangler deploy --env staging --config .wrangler-staging.local.json --keep-vars
```

Le script résout l’identifiant de la base depuis Cloudflare. Le fichier généré
reste hors Git. Refaire un build distinct pour la production.
Tester les changements d’adresse et suppressions définitives dans une base
jetable avec des identités dédiées. Ne jamais réutiliser les comptes du bureau.

## Recette complète

Ce document est la procédure opératoire du ticket 19. La production reste
inchangée tant que toutes les cases de la recette ne sont pas approuvées.

## Préconditions

- un Worker de préproduction et une base D1 distincte sont configurés dans
  Cloudflare ; leurs identifiants réels ne sont pas stockés dans ce dépôt ;
- les secrets Firebase, Resend et les deux peppers sont ajoutés avec
  `wrangler secret put --env staging` ;
- Google Sheets et l'ancienne application sont placés en lecture seule pendant
  la période de retour arrière convenue ;
- le répertoire local `backups/` reste hors Git.

## Validation de la candidate

1. Exécuter `npm run check`, `npm run build:cloudflare` et
   `npm run cf:types`.
2. Appliquer les migrations en préproduction avec
   `npx wrangler d1 migrations apply DB --remote --env staging`.
3. Déployer la candidate avec `npm run deploy:cloudflare -- --env staging`.
4. Vérifier dans les journaux Cloudflare une invocation HTTP et une invocation
   planifiée. Les logs applicatifs restent structurés et ne contiennent ni
   email, ni jeton, ni contenu de contribution.
5. Exécuter la recette navigateur ci-dessous.

## Recette navigateur

- activation : demande neutre, code, choix du mot de passe ;
- connexion : succès, erreur volontairement neutre, déconnexion et reconnexion ;
- contribution : création d'une activité, d'un relevé, puis confirmation ;
- cockpit : situation actuelle, fraîcheur et historique cohérents ;
- explorateur : filtres, seuil de confidentialité et absence de données brutes ;
- confidentialité : demande puis annulation d'une suppression ;
- administration : comptes, import, emails, taxonomies, idées et suppressions ;
- sécurité : une rafale sur une route d'authentification retourne `429` avec
  `Retry-After`; une mutation sans origine/jeton CSRF retourne `403`.

## Sauvegarde et restauration

Juste avant la première migration de production :

```powershell
New-Item -ItemType Directory -Force backups | Out-Null
npx wrangler d1 export alumni_db --remote --output backups/alumni_db-pre-v1.sql
npx wrangler d1 time-travel info alumni_db
```

Vérifier que l'export n'est pas vide, puis tester sa restauration dans une base
D1 temporaire dédiée — jamais dans la production :

```powershell
npx wrangler d1 execute <BASE_D1_DE_RESTAURATION> --remote --file backups/alumni_db-pre-v1.sql
```

Noter le nom de la base temporaire, la date, le nombre de lignes contrôlées et
le bookmark Time Travel dans le rapport de reprise. Une restauration de
production est destructive et exige une décision explicite :

```powershell
npx wrangler d1 time-travel restore alumni_db --bookmark <BOOKMARK_APPROUVE>
```

## Rapport de reprise et double lecture

L'import historique accepte une référence (`rowCount`, distribution des
tranches salariales et moyenne représentative) et refuse le lot si elle ne
correspond pas. Conserver le rapport JSON retourné par l'administration, puis
faire approuver : hash SHA-256 de la source, lignes importées/ignorées/invalides,
distribution et moyenne.

Pendant la recette de double lecture, comparer séparément cinq cohortes
représentatives entre l'archive Google Sheets et D1. Ne jamais fusionner les
résultats. Documenter chaque écart et son explication. Une fois approuvée, toute
lecture applicative vient uniquement de D1 ; l'archive reste en lecture seule
jusqu'à la fin de la fenêtre de retour arrière.

## Décision de bascule

Le responsable de recette renseigne la date, les validateurs, le rapport de
reprise, l'export, le test de restauration et la durée de retour arrière. Sans
ces éléments, la bascule reste bloquée. Après approbation, appliquer les
migrations de production puis déployer. Conserver l'ancienne source en lecture
seule et surveiller erreurs, latence, `429`, tâches planifiées et agrégats.
