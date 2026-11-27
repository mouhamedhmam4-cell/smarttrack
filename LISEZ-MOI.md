# SmartTrack – Universal Device Locator

Application web : chaque personne crée son compte, enregistre ses appareils et les voit sur une carte.

## Comment ça marche
1. Le titulaire ajoute un appareil → il reçoit un code (valable 15 min).
2. Sur l'appareil à suivre, on ouvre la même application → « Partager cet appareil » → on saisit le code et on **accepte le partage** (consentement obligatoire).
3. L'appareil envoie sa position tant que la page de partage reste ouverte. Un bandeau reste visible et on peut arrêter à tout moment.
4. Le titulaire voit la position, l'historique, peut faire sonner l'appareil (30 s) ou activer le « mode perdu » (message + numéro affichés sur l'appareil).

## Formules (appliquées côté serveur)
| Formule | Prix/30 j | Appareils | Historique |
|---|---|---|---|
| FREE | 0 | 1 | 1 jour |
| STARTER | 500 F | 2 | 3 jours + alertes |
| STANDARD | 1 000 F | 4 | 15 jours + alertes |
| PREMIUM | 1 500 F | 7 | 30 jours + alertes |
| BUSINESS | 5 000 F | 20 | 30 jours + alertes |

Pas encore développés (affichés « bientôt ») : alertes avancées, gestion multi-utilisateurs, rapports d'activité.
Abonnement de 30 jours sans renouvellement automatique ; à l'expiration → FREE, appareils en trop désactivés (non supprimés).

## Limites à connaître
- Un navigateur n'envoie la position que **page ouverte** et réseau actif. Pour un suivi en arrière-plan il faudra une vraie application Android/iOS (étape ultérieure).
- Aucun suivi caché : le consentement et le bandeau sont volontaires et à ne pas retirer.
- Alertes visibles dans l'application seulement (pas d'e-mail pour l'instant).
- Sans clé Wave, les paiements sont **simulés** (mode démonstration).

## Variables d'environnement (Render)
| Nom | Rôle |
|---|---|
| ADMIN_PASSWORD | active la page `#/admin` (statistiques) |
| SECRET | longue phrase secrète (signature des connexions) |
| CONTACT_EMAIL | e-mail affiché sur la page Contact |
| PUBLIC_URL | adresse du site (ex. https://smarttrack.onrender.com) |
| TRUST_PROXY | `1` sur Render |
| WAVE_API_KEY, WAVE_WEBHOOK_SECRET | paiements Wave réels (Wave Business) |
| DATA_DIR | dossier des données (`/data` avec un disque Render) |

Render gratuit efface les données à chaque veille : pour de vrais clients, prends l'offre payante avec un disque monté sur `/data`.

## Lancer en local / tests
`node server.js` (Node 22.13+) puis http://localhost:3000 — `node test.js` lance 72 vérifications.
