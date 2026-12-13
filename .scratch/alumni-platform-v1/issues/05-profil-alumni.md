# 05 — Compléter le profil alumni

**What to build:** permettre à un alumni authentifié de créer et maintenir les
informations stables de son profil ainsi que ses préférences de contact et de
rappel.

**Blocked by:** 03 — Activer et connecter un alumni.

**Status:** done

- [x] L’alumni peut saisir et corriger son année de diplôme.
- [x] La spécialité et les diplômes complémentaires sont facultatifs.
- [x] Les disponibilités pour recrutement et mentorat sont facultatives et
      désactivées par défaut.
- [x] Les rappels d’actualisation peuvent être activés ou désactivés depuis le
      profil.
- [x] Les consentements préparant l’annuaire sont désactivés par défaut et ne
      rendent encore aucun profil consultable.
- [x] Un alumni ne peut lire ou modifier que son propre profil.
- [x] Le formulaire reste utilisable sur mobile et signale clairement les champs
      obligatoires, facultatifs et les erreurs.
- [x] Les contrats HTTP et le parcours d’interface sont couverts par des tests
      d’autorisation et de validation.

## Réalisation

Le contrat `GET/PUT /api/profile` résout toujours le compte depuis la session
opaque et refuse tout identifiant de compte envoyé par le navigateur. Il
normalise les champs facultatifs, valide l’année de diplôme et les types des
préférences, puis enregistre le profil par upsert dans D1 sous protection CSRF.

La page `/profil` applique la direction « Sanctuaire du Nil » avec une mise en
page responsive, des états de chargement et d’erreur, des libellés explicites
pour les champs obligatoires ou facultatifs et un rappel visible de l’absence
d’annuaire public. La connexion et la fin d’activation y conduisent directement.

Validation : cinq scénarios HTTP sur D1 locale, passe visuelle mobile,
`npm run check` (68 tests) et build OpenNext Cloudflare.
