# Architecture PhytoCheck

## Application existante

L’application utilise Expo SDK 54, React Native, TypeScript, Expo Router et NativeWind. Les écrans sous `app/` partagent les providers AppProvider, DataProvider et IAPProvider. Le style et les parcours existants sont conservés ; ce correctif ne change aucun écran.

Les données E-PHY embarquées et leur cache alimentent les recherches et les règles réglementaires. Le stock et les droits locaux utilisent AsyncStorage. `lib/entitlements.ts` centralise les droits Gratuit/Premium. Le backend Express/tRPC et Drizzle/PostgreSQL enregistrent les appareils et leurs compteurs. Metro utilise le port 8081 ; l’API utilise le port 3000. Les services de développement sont gérés par Webdev.

## Flux IAP

`lib/iap-context.tsx` reste l’adaptateur d’expo-iap : connexion native, écouteurs, catalogue, demande d’achat, restauration et interface React. IAPBridge transmet le statut au contexte applicatif, qui conserve un statut en attente si le deviceId n’est pas encore disponible puis le synchronise avec `device.sync`.

`lib/iap-purchase-events.ts` contient une coordination indépendante de React et des stores. Elle mémorise l’intention d’achat explicite (produit et instant), les identifiants déjà finalisés et les traitements en cours. Les doublons partagent la même promesse ; les transactions finalisées ne sont pas retraitées. Un échec reste retentable. La confirmation n’est déclenchée qu’après finalisation d’un nouvel achat associé à l’intention. Les notifications de démarrage, anciennes ou de renouvellement sont silencieuses.

Une garde d’alerte exclusive empêche l’empilement des messages IAP. Les références du provider maintiennent le callback Premium à jour sans réinstaller les écouteurs à chaque rendu. L’initialisation native est protégée contre un démontage pendant son exécution.

Ces protections sont limitées à la durée de vie du provider. La déduplication entre lancements et appareils reste du ressort des transactions finalisées par le store ; aucun jeton d’achat n’est ajouté au stockage persistant ou aux journaux par cette correction. Elle ne remplace pas une validation de reçus côté serveur.

## Validation

Les tests du coordinateur utilisent des transactions synthétiques et des adaptateurs natifs/réseau isolés pour tester les effets observables (activation, finalisation, confirmation). Les tests existants du service IAP sont conservés. Aucun test ne réalise d’achat ni d’écriture dans la base partagée. TypeScript est vérifié sur le projet entier ; StoreKit et Google Play exigent une vérification sur appareil réel.
