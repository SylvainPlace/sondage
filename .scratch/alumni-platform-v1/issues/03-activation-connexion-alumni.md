# 03 — Activer et connecter un alumni

**What to build:** permettre à une adresse autorisée d’activer son compte par
code email, de choisir un mot de passe Firebase puis de se connecter à l’espace
privé avec une session applicative sécurisée.

**Blocked by:** 01 — Stabiliser le socle D1 et la frontière de test API ; 02 —
Prototyper et valider l’expérience V1.

**Status:** done

- [x] La page publique présente le service sans afficher de statistique et
      propose l’activation ou la connexion.
- [x] Une demande d’activation exige une validation Turnstile côté serveur et
      retourne la même réponse pour une adresse connue ou inconnue.
- [x] Une adresse éligible reçoit un code à six chiffres valable dix minutes,
      utilisable une seule fois et soumis à un nombre maximal de tentatives.
- [x] La validation du code permet de choisir un mot de passe et associe
      l’identité Firebase au compte D1 sans stocker de hash de mot de passe.
- [x] Une connexion Firebase réussie pour un compte D1 actif crée une session
      opaque et un cookie `__Host-`, `HttpOnly`, `Secure` et `SameSite=Lax`.
- [x] Une identité Firebase sans compte D1 actif n’obtient jamais de session.
- [x] Les erreurs partielles entre Firebase, D1 et Resend sont récupérables sans
      laisser un compte activé de manière incohérente.
- [x] Les scénarios HTTP couvrent adresse inconnue, code expiré, code consommé,
      tentatives dépassées, identifiants invalides et succès.

## Réalisation

La page publique suit la direction « Sanctuaire du Nil » et conduit l’alumni
dans un parcours progressif : validation Turnstile, code email, choix du mot de
passe Firebase, puis session applicative opaque. Les frontières Cloudflare
Turnstile, Resend et Firebase Identity Toolkit sont isolées derrière des
adaptateurs testés ; seuls l’UID Firebase et les données de compte sont
conservés dans D1.

La migration `0003_activation_grants.sql` ajoute un jeton d’activation court et
à usage unique entre la vérification du code et la création Firebase. Les échecs
Resend invalident le challenge avant un nouvel essai ; les échecs Firebase ne
consomment ni le grant ni l’état éligible du compte.

Validation : `npm run check` (53 tests), `next build`, build OpenNext
Cloudflare, migrations D1 locales et validation du widget Turnstile (secret +
domaines).
